// Extracted from ./serverAuthFlow.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 46-03 (AUTH-01/AUTH-03): the standalone sign-in flow as seen from the wire.
// Real view channel over an in-memory SDK pair (no child processes — nothing
// can hold mocha open), one auth flow per project runtime, shared by every
// connection that views the chat. Covers the live projection, the per-chat
// card push and the shared dismissal status state; plan 03 task 3 extends the
// same file with the authority, retry and continuity cases.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { createViewChannel } from "../src/server/channel.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import { createProjectRuntimes, type ActivationPorts, type ProjectRuntimes } from "../src/server/projects.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createStandaloneAuthFlow } from "../src/server/standaloneAuth.js";
import { createStandalonePorts, settleUnsupportedBrowserElicitations } from "../src/server/standalonePorts.js";
import { registerAgentRequestHandlers } from "../src/connection/connection.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import type { HostAggregateDeps } from "../src/application/chatService.js";
import { createMockAgent, type MockAgent } from "./mocks/agent.js";
import { openView, type View } from "./support/openView.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import { registerSessionUpdateListener } from "../src/protocol/sessionUpdateListener.js";
import { isAuthIntent } from "../src/util/errors.js";
import type { HostMessage } from "../src/wire/protocol.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { AcpPeer } from "../src/protocol/peer.js";

const AUTH_ENTRY = { name: "auth", agentDefinition: { command: "mock" } } as unknown as CatalogEntry;
const PLAIN_ENTRY = { name: "plain", agentDefinition: { command: "mock" } } as unknown as CatalogEntry;
const LOAD_ENTRY = { name: "loadauth", agentDefinition: { command: "mock" } } as unknown as CatalogEntry;
const ENTRIES = [AUTH_ENTRY, PLAIN_ENTRY, LOAD_ENTRY];

/** Two agent methods: a single method would auto-start (native parity). */
const METHODS = [
  { id: "m1", name: "OAuth" },
  { id: "m2", name: "Device code" },
];

type Fixture = {
  projects: ProjectRuntimes;
  origin: string;
  cookie: string;
  ports: ActivationPorts;
  agent(name: string): MockAgent;
  dispose(): Promise<void>;
};

function settle(ticks = 16): Promise<void> {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i++) p = p.then(() => new Promise<void>(r => setImmediate(r)));
  return p;
}

function mockFor(name: string): MockAgent {
  if (name === "auth") return createMockAgent({ auth: { methods: METHODS, gated: ["session/new"] } });
  if (name === "loadauth") {
    return createMockAgent({
      initialize: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: "mock", version: "0" },
        authMethods: [],
      },
      auth: { methods: METHODS, gated: ["session/load"] },
    });
  }
  return createMockAgent();
}

async function fixture(): Promise<Fixture> {
  const auth = createRuntimeAuthorization();
  const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
  const agents = new Map<string, MockAgent>();
  const projects = createProjectRuntimes(createProjectCatalog({ stateDir: await mkdtemp(join(tmpdir(), "acp-auth-catalog-")), log: () => {} }), {
    catalogFor: () => ENTRIES,
    authFor: () => createStandaloneAuthFlow({ isAuthIntent, log: () => {} }),
  });

  const basePorts = createStandalonePorts({ log: () => {}, clientVersion: "0.0.0-test" });
  const createHostDeps = (agentName: string): HostAggregateDeps => ({
    spawnAgent: (() => ({
      child: {} as ChildProcess,
      mechanism: "posix" as const,
      exited: new Promise<never>(() => {}),
      kill: async () => {},
      forceKill() {},
      onStderrLine: () => {},
      onCrash: () => {},
    } satisfies SpawnedAgent)),
    createConnection: (_child: unknown, hooks: Parameters<typeof registerAgentRequestHandlers>[1]) => {
      const mock = mockFor(agentName);
      agents.set(agentName, mock);
      const settled = settleUnsupportedBrowserElicitations(hooks as never, () => {});
      const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "auth-test" }), settled), settled);
      const conn: ClientConnection = app.connect(mock.app);
      return testV1Connection(conn, basePorts.browserClientProfile());
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent,
    log: () => {},
  });
  const ports: ActivationPorts = {
    catalog: () => ENTRIES,
    createHostDeps: agentName => createHostDeps(agentName),
    log: () => {},
  };

  const server = createServer() as Server;
  const channel = createViewChannel(server, auth, {
    projects,
    ports: { ...basePorts, createHostDeps: (agentName: string) => createHostDeps(agentName) },
    runtimeId: "auth-runtime",
    catalogFor: () => ENTRIES,
    saveAgentDefinition: async () => ({ ok: false, reason: "invalid", scope: "global", entryRevision: null, revision: null, current: null }),
    removeAgentDefinition: async () => ({ ok: false, reason: "invalid", scope: "global", entryRevision: null, revision: null, current: null }),
    snapshotFor: async () => [],
    projectEvents: createProjectEvents(),
    log: () => {},
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    projects, origin, cookie, ports,
    agent(name: string) {
      const found = agents.get(name);
      if (!found) throw new Error(`agent ${name} not connected`);
      return found;
    },
    dispose: async () => {
      channel.dispose();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

type AuthCard = Extract<HostMessage, { t: "auth" }>;

function authCards(view: View, chatId: string): AuthCard[] {
  return view.messages.filter((m): m is AuthCard => m.t === "auth" && m.chatId === chatId);
}

function lastAuthCard(view: View, chatId: string): AuthCard | undefined {
  return authCards(view, chatId).at(-1);
}

async function startChat(fx: Fixture, name = "auth"): Promise<{ projectId: string; chatId: string; entry: CatalogEntry }> {
  const selection = await fx.projects.select(await realpath(await mkdtemp(join(tmpdir(), `acp-auth-${name}-`))));
  if (!selection.ok) throw new Error(`selection failed: ${selection.reason}`);
  const runtime = fx.projects.get(selection.projectId)!;
  const entry = ENTRIES.find(candidate => candidate.name === name)!;
  runtime.consent.grant(entry.name, entry.agentDefinition);
  const { application } = runtime.activate(fx.ports);
  const outcome = await application.service.startConversation(entry, { cwdDir: runtime.canonicalDir });
  if (outcome.status !== "started") throw new Error(`conversation failed: ${outcome.status}`);
  return { projectId: runtime.projectId, chatId: outcome.chatId, entry };
}

let actionSeq = 0;

async function promptChat(fx: Fixture, projectId: string, chatId: string, text: string): Promise<void> {
  const app = fx.projects.get(projectId)!.application()!;
  await app.service.acceptSubmission({
    chatId,
    text,
    actionId: `a-${++actionSeq}`,
    draftRevision: 1,
    identity: { runtimeId: projectId, projectId, tabId: "t-native" },
  });
  await settle(25);
}

async function present(view: View, projectId: string, chatId: string): Promise<void> {
  view.send({ command: "webview/ready", projectId, restoreChatId: chatId });
  await settle(8);
}

describe("standalone auth flow: shared projection and card push (46-03)", () => {

  it("projects dismissal as a shared status state while retaining the flow", async () => {
    const fx = await fixture();
    try {
      const chat = await startChat(fx);
      const view1 = await openView(fx);
      const view2 = await openView(fx);
      await present(view1, chat.projectId, chat.chatId);
      await present(view2, chat.projectId, chat.chatId);
      await promptChat(fx, chat.projectId, chat.chatId, "hello");

      const auth = fx.projects.get(chat.projectId)!.auth()!;
      auth.dismiss(chat.chatId);
      await settle(8);

      for (const view of [view1, view2]) {
        const card = lastAuthCard(view, chat.chatId)!;
        assert.equal(card.state, "dismissed", "every tab shows the shared status row");
        assert.equal(card.retainedEstablishment, false, "retained facts ride the dismissed card");
        assert.deepEqual(card.methods.map(m => m.id), ["m1", "m2"]);
      }
      const description = auth.describe(chat.chatId);
      assert.ok(description, "dismissal never deletes the flow record");
      assert.equal(description.state, "dismissed");
    } finally {
      await fx.dispose();
    }
  });
});
