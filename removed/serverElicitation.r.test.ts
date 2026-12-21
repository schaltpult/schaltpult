// Extracted from ./serverElicitation.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 43-05: the mode-aware standalone settlement wrapper and the single shared
// support flag. Runs the real channel over an in-memory SDK pair (no child
// processes — nothing can hold mocha open) with the support value INJECTED, so
// the enabled contract is proven while the shipped literal stays off. The
// 43-06 flip then changes one frozen literal and no test logic.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { createViewChannel } from "../src/server/channel.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import { createProjectRuntimes, type ActivationPorts, type ProjectRuntimes } from "../src/server/projects.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import {
  BROWSER_ELICITATION_SUPPORT,
  browserClientProfile,
  createStandalonePorts,
  settleUnsupportedBrowserElicitations,
  type BrowserElicitationSupport,
} from "../src/server/standalonePorts.js";
import { registerAgentRequestHandlers } from "../src/connection/connection.js";
import type { HostAggregateDeps } from "../src/application/chatService.js";
import { createMockAgent, type MockAgent } from "./mocks/agent.js";
import { openView, type View } from "./support/openView.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import { settle } from "./support/serverWaits.js";
import { registerSessionUpdateListener } from "../src/protocol/sessionUpdateListener.js";
import { isAuthIntent } from "../src/util/errors.js";
import type { HostMessage, PendingInteractionCard } from "../src/wire/protocol.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { sendPrompt, startChat as startHostChat } from "./support/hostChat.js";
import { mockSpawnedAgent } from "./support/agentFixtures.js";

const ENABLED: BrowserElicitationSupport = { form: true, url: true };

// ---------------------------------------------------------------------------
// Capability advertisement: one flag, both consumers.
// ---------------------------------------------------------------------------

describe("browser elicitation advertisement (43-05)", () => {

  it("the standalone ports pass the injected support to the profile", () => {
    const ports = createStandalonePorts({ log: () => {}, clientVersion: "0.0.0-test", support: ENABLED });
    assert.deepEqual(ports.browserClientProfile().clientCapabilities, { elicitation: { form: {}, url: {} }, subagents: {} });
  });
});

// ---------------------------------------------------------------------------
// Integration: real channel, in-memory SDK pair, no child processes.
// ---------------------------------------------------------------------------

type Fixture = {
  projects: ProjectRuntimes;
  origin: string;
  cookie: string;
  ports: ActivationPorts;
  support: BrowserElicitationSupport;
  agent(): MockAgent;
  counts: { spawn: number; prompts: unknown[] };
  dispose(): Promise<void>;
};

function within<T>(p: Promise<T>, ms = 500): Promise<T | "pending"> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve("pending"), ms);
    p.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

const ENTRY = { name: "elicitation", agentDefinition: { command: "mock" } } as unknown as CatalogEntry;

async function fixture(support: BrowserElicitationSupport = BROWSER_ELICITATION_SUPPORT): Promise<Fixture> {
  const auth = createRuntimeAuthorization();
  const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
  const projects = createProjectRuntimes(createProjectCatalog({ stateDir: await mkdtemp(join(tmpdir(), "acp-elicit-catalog-")), log: () => {} }));
  const counts = { spawn: 0, prompts: [] as unknown[] };
  let current: MockAgent | undefined;

  const basePorts = createStandalonePorts({ log: () => {}, clientVersion: "0.0.0-test", support });
  const createHostDeps = (): HostAggregateDeps => ({
    spawnAgent: (() => {
      counts.spawn++;
      return mockSpawnedAgent();
    }),
    createConnection: (_child: unknown, hooks: Parameters<typeof registerAgentRequestHandlers>[1]) => {
      const agent = createMockAgent({
        prompt: params => {
          counts.prompts.push(params);
          return { stopReason: "end_turn" as const };
        },
      });
      current = agent;
      // Same injected support value as the profile above.
      const settled = settleUnsupportedBrowserElicitations(hooks as never, () => {}, support);
      const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "elicitation-test" }), settled), settled);
      const conn: ClientConnection = app.connect(agent.app);
      return testV1Connection(conn, basePorts.browserClientProfile());
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent,
    log: () => {},
  });
  const ports: ActivationPorts = { catalog: () => [ENTRY], createHostDeps: () => createHostDeps(), log: () => {} };

  const server = createServer() as Server;
  const channel = createViewChannel(server, auth, {
    projects,
    ports: { ...basePorts, createHostDeps: () => createHostDeps() },
    runtimeId: "elicitation-runtime",
    catalogFor: () => [ENTRY],
    saveAgentDefinition: async () => ({ ok: false, reason: "invalid", scope: "global", entryRevision: null, revision: null, current: null }),
    removeAgentDefinition: async () => ({ ok: false, reason: "invalid", scope: "global", entryRevision: null, revision: null, current: null }),
    snapshotFor: async () => [],
    projectEvents: createProjectEvents(),
    log: () => {},
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    projects, origin, cookie, ports, support,
    agent: () => { if (!current) throw new Error("agent not connected"); return current; },
    counts,
    dispose: async () => {
      channel.dispose();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

function interactionsOf(view: View): Extract<HostMessage, { t: "interactions" }> {
  const message = view.messages.filter((m): m is Extract<HostMessage, { t: "interactions" }> => m.t === "interactions").at(-1);
  if (!message) throw new Error("no interactions message");
  return message;
}

type ElicitationCard = Extract<PendingInteractionCard, { kind: "elicitation" }>;

function elicitationCard(view: View, mode?: string): ElicitationCard | undefined {
  return interactionsOf(view).interactions.find(
    (c): c is ElicitationCard => c.kind === "elicitation" && (mode === undefined || c.mode === mode),
  );
}

const startChat = (fx: Fixture): Promise<{ projectId: string; chatId: string }> => startHostChat(fx, ENTRY, "acp-elicit-proj-");

async function present(fx: Fixture, projectId: string): Promise<View> {
  const view = await openView(fx);
  view.send({ command: "webview/ready", projectId });
  await settle(8);
  return view;
}

const FORM_SCHEMA = {
  type: "object",
  properties: {
    note: { type: "string", title: "Note" },
    count: { type: "number", title: "Count" },
  },
  required: ["note"],
};

function formRequest(sessionId: string, schema: unknown = FORM_SCHEMA) {
  return { sessionId, mode: "form", message: "Pick", requestedSchema: schema } as never;
}

async function openChat(fx: Fixture): Promise<{ projectId: string; chatId: string; view: View }> {
  const { projectId, chatId } = await startChat(fx);
  await sendPrompt(fx, projectId, chatId, "hello");
  const view = await present(fx, projectId);
  return { projectId, chatId, view };
}

function answerCommand(projectId: string, chatId: string, view: View, card: ElicitationCard, extra: Record<string, unknown>) {
  return {
    command: "chat/elicitation-answer",
    projectId,
    chatId,
    requestId: card.requestId,
    generation: interactionsOf(view).generation ?? 0,
    interactionId: card.interactionId,
    ...extra,
  };
}

describe("standalone elicitation settlement with the shipped flag ON (43-06 flip)", function () {
  this.timeout(15_000);

  it("keeps a root form elicitation pending and answers it once at the shipped default", async () => {
    const fx = await fixture(); // shipped default
    try {
      const { view, projectId, chatId } = await openChat(fx);
      const gate = fx.agent().elicitationCreate(formRequest("s1"));
      await settle(12);
      const card = elicitationCard(view, "form");
      assert.ok(card, "the shipped default presents a supported root form card");
      assert.equal((await within(gate, 100)), "pending", "a supported root form stays pending");
      view.send(answerCommand(projectId, chatId, view, card!, { action: "accept", content: { note: "shipped" } }));
      await settle(10);
      assert.deepEqual(await within(gate), { action: "accept", content: { note: "shipped" } });
      const audit = (interactionsOf(view).settledElicitations ?? []).filter(e => e.mode === "form");
      assert.equal(audit.length, 1, "one frozen accepted audit");
      assert.equal(audit[0].outcome, "accept");
      view.close();
    } finally { await fx.dispose(); }
  });
});
