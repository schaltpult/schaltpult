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
import { createProjectRuntimes, type ProjectRuntimes } from "../src/server/projects.js";
import type { ActivationPorts } from "../src/server/projectTypes.js";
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
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import type { HostMessage } from "../src/wire/protocol.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog } from "../src/util/log.js";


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
  const projects = createProjectRuntimes(createProjectCatalog({ stateDir: await mkdtemp(join(tmpdir(), "acp-auth-catalog-")), log: noopLog }), {
    catalogFor: () => ENTRIES,
    authFor: () => createStandaloneAuthFlow({ isAuthIntent, log: noopLog }),
  });

  const basePorts = createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" });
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
      const settled = settleUnsupportedBrowserElicitations(hooks as never, noopLog);
      const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "auth-test" }), settled), settled);
      const conn: ClientConnection = app.connect(mock.app);
      return testV1Connection(conn, basePorts.browserClientProfile());
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent,
    isAuthRequired,
    log: noopLog,
  });
  const ports: ActivationPorts = {
    catalog: () => ENTRIES,
    createHostDeps: agentName => createHostDeps(agentName),
    log: noopLog,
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
    log: noopLog,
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
  it("projects the live flow into every tab viewing the chat", async () => {
    const fx = await fixture();
    try {
      const chat = await startChat(fx);
      const view1 = await openView(fx);
      const view2 = await openView(fx);
      await present(view1, chat.projectId, chat.chatId);
      await present(view2, chat.projectId, chat.chatId);

      await promptChat(fx, chat.projectId, chat.chatId, "hello");

      const description = fx.projects.get(chat.projectId)!.auth()!.describe(chat.chatId);
      assert.ok(description, "the runtime owns a live flow for the chat");
      assert.equal(description.state, "waiting-pick");
      assert.deepEqual(description.methodIds, ["m1", "m2"], "agent method ids only");

      for (const view of [view1, view2]) {
        const card = lastAuthCard(view, chat.chatId);
        assert.ok(card, "each tab receives the card");
        assert.equal(card.state, "waiting-pick");
        assert.deepEqual(card.methods.map(m => m.id), ["m1", "m2"]);
      }
    } finally {
      await fx.dispose();
    }
  });

  it("leaves a tab focused on another chat untouched", async () => {
    const fx = await fixture();
    try {
      const authChat = await startChat(fx, "auth");
      const runtime = fx.projects.get(authChat.projectId)!;
      runtime.consent.grant(PLAIN_ENTRY.name, PLAIN_ENTRY.agentDefinition);
      const plainOutcome = await runtime.application()!.service.startConversation(PLAIN_ENTRY, { cwdDir: runtime.canonicalDir });
      if (plainOutcome.status !== "started") throw new Error("plain chat failed");
      const plainChatId = plainOutcome.chatId;

      const authView = await openView(fx);
      const plainView = await openView(fx);
      await present(authView, runtime.projectId, authChat.chatId);
      await present(plainView, runtime.projectId, plainChatId);
      const authCardsBefore = authCards(plainView, authChat.chatId).length;

      await promptChat(fx, runtime.projectId, authChat.chatId, "hello");

      assert.equal(lastAuthCard(authView, authChat.chatId)?.state, "waiting-pick");
      assert.equal(authCardsBefore, 0);
      assert.equal(authCards(plainView, authChat.chatId).length, 0, "no card for the signing-in chat");
      assert.equal(lastAuthCard(plainView, plainChatId)?.state, "none", "the other chat's tab keeps its own projection");
    } finally {
      await fx.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// 46-03 task 3: cross-tab sharing, retry authority and unrelated continuity.
// ---------------------------------------------------------------------------

type OpMessage = Extract<HostMessage, { t: "op" }>;

function opsFor(view: View, chatId: string): OpMessage[] {
  return view.messages.filter((m): m is OpMessage => m.t === "op" && m.chatId === chatId);
}

function frames(mock: MockAgent) {
  return {
    sessionNew: mock.received.sessionNew.length,
    sessionLoad: mock.received.load.length,
    sessionResume: mock.received.resume.length,
    prompt: mock.received.prompt.length,
  };
}

function assertNoNewFrames(mock: MockAgent, before: ReturnType<typeof frames>, label: string): void {
  const after = frames(mock);
  assert.equal(after.sessionNew - before.sessionNew, 0, `${label}: zero session/new`);
  assert.equal(after.sessionLoad - before.sessionLoad, 0, `${label}: zero session/load`);
  assert.equal(after.sessionResume - before.sessionResume, 0, `${label}: zero session/resume`);
  assert.equal(after.prompt - before.prompt, 0, `${label}: zero session/prompt`);
}

describe("standalone auth flow: sharing, retry authority and continuity (46-03)", () => {
  it("shares one flow across two sockets; the first valid pick wins and the loser is inert", async () => {
    const fx = await fixture();
    try {
      const chat = await startChat(fx);
      const view1 = await openView(fx);
      const view2 = await openView(fx);
      await present(view1, chat.projectId, chat.chatId);
      await present(view2, chat.projectId, chat.chatId);
      await promptChat(fx, chat.projectId, chat.chatId, "hello");
      assert.equal(lastAuthCard(view1, chat.chatId)?.state, "waiting-pick");

      // Both tabs answer at once; the flow admits exactly one authenticate.
      view1.send({ command: "chat/auth-pick", projectId: chat.projectId, chatId: chat.chatId, methodId: "m1" });
      view2.send({ command: "chat/auth-pick", projectId: chat.projectId, chatId: chat.chatId, methodId: "m1" });
      await settle(40);

      const mock = fx.agent("auth");
      assert.equal(mock.received.authenticate.length, 1, "exactly one authenticate");
      assert.equal(mock.received.authenticate[0]?.methodId, "m1");
      assert.equal(mock.received.prompt.length, 0, "no prompt replay");

      for (const view of [view1, view2]) {
        const states = authCards(view, chat.chatId).map(c => c.state);
        assert.ok(states.includes("agent-running"), "both tabs saw the shared in-flight state");
        assert.equal(lastAuthCard(view, chat.chatId)?.state, "none", "the retired flow clears both cards");
      }
      assert.equal(fx.projects.get(chat.projectId)!.auth()!.describe(chat.chatId), undefined);
    } finally {
      await fx.dispose();
    }
  });

  it("refuses retry with zero session frames when no establishment is retained", async () => {
    const fx = await fixture();
    try {
      const chat = await startChat(fx);
      const view = await openView(fx);
      await present(view, chat.projectId, chat.chatId);
      await promptChat(fx, chat.projectId, chat.chatId, "hello");
      const mock = fx.agent("auth");
      const before = frames(mock);

      view.send({ command: "chat/auth-retry", projectId: chat.projectId, chatId: chat.chatId });
      await settle(20);

      assertNoNewFrames(mock, before, "retry without retention");
      assert.equal(lastAuthCard(view, chat.chatId)?.state, "waiting-pick", "the flow is untouched");
    } finally {
      await fx.dispose();
    }
  });

  it("refuses a foreign-project retry target before dispatch", async () => {
    const fx = await fixture();
    try {
      const chat = await startChat(fx);
      const foreign = await fx.projects.select(await realpath(await mkdtemp(join(tmpdir(), "acp-auth-foreign-"))));
      if (!foreign.ok) throw new Error("foreign selection failed");
      const view = await openView(fx);
      await present(view, chat.projectId, chat.chatId);
      await promptChat(fx, chat.projectId, chat.chatId, "hello");
      const mock = fx.agent("auth");
      const before = frames(mock);

      view.send({ command: "chat/auth-retry", projectId: foreign.projectId, chatId: chat.chatId });
      await settle(12);

      assertNoNewFrames(mock, before, "foreign retry");
      assert.equal(lastAuthCard(view, chat.chatId)?.state, "waiting-pick");
    } finally {
      await fx.dispose();
    }
  });

  it("retries once when a load-gated auth-required retains the establishment", async () => {
    const fx = await fixture();
    try {
      const selection = await fx.projects.select(await realpath(await mkdtemp(join(tmpdir(), "acp-auth-load-"))));
      if (!selection.ok) throw new Error("selection failed");
      const runtime = fx.projects.get(selection.projectId)!;
      runtime.consent.grant(LOAD_ENTRY.name, LOAD_ENTRY.agentDefinition);
      const { application } = runtime.activate(fx.ports);
      const opened = await application.service.openSession({
        agentName: LOAD_ENTRY.name,
        cwd: runtime.canonicalDir,
        sessionId: "s1",
        via: "load",
      });
      assert.equal(opened.status, "kept");
      if (opened.status !== "kept") throw new Error("load-open was not kept");
      const chatId = opened.chatId;
      await settle(10);

      const view = await openView(fx);
      await present(view, runtime.projectId, chatId);
      const card = lastAuthCard(view, chatId)!;
      assert.equal(card.state, "waiting-pick");
      assert.equal(card.retainedEstablishment, true, "the load-gated establishment is retained");

      const mock = fx.agent("loadauth");
      const before = frames(mock);
      mock.clearAuthGate(); // the user signed in outside the browser
      view.send({ command: "chat/auth-retry", projectId: runtime.projectId, chatId });
      await settle(40);

      assert.equal(frames(mock).sessionLoad - before.sessionLoad, 1, "exactly one establishment retry");
      assert.equal(frames(mock).prompt - before.prompt, 0, "never a prompt replay");
      assert.equal(runtime.auth()!.describe(chatId), undefined, "a successful retry retires the flow");
      assert.equal(lastAuthCard(view, chatId)?.state, "none");
    } finally {
      await fx.dispose();
    }
  });

  it("re-projects dismissal/open in every tab and keeps the chat running", async () => {
    const fx = await fixture();
    try {
      const chat = await startChat(fx);
      const view1 = await openView(fx);
      const view2 = await openView(fx);
      await present(view1, chat.projectId, chat.chatId);
      await present(view2, chat.projectId, chat.chatId);
      await promptChat(fx, chat.projectId, chat.chatId, "hello");

      view1.send({ command: "chat/auth-dismiss", projectId: chat.projectId, chatId: chat.chatId });
      await settle(10);
      for (const view of [view1, view2]) {
        const card = lastAuthCard(view, chat.chatId)!;
        assert.equal(card.state, "dismissed");
        assert.equal(card.retainedEstablishment, false);
      }
      assert.ok(fx.projects.get(chat.projectId)!.application()!.registry.get(chat.chatId), "dismissal never closes the chat");

      view2.send({ command: "chat/auth-open", projectId: chat.projectId, chatId: chat.chatId });
      await settle(10);
      for (const view of [view1, view2]) assert.equal(lastAuthCard(view, chat.chatId)?.state, "waiting-pick");
    } finally {
      await fx.dispose();
    }
  });

  it("keeps an unrelated chat streaming while the owning chat is in sign-in", async () => {
    const fx = await fixture();
    try {
      const authChat = await startChat(fx, "auth");
      const runtime = fx.projects.get(authChat.projectId)!;
      runtime.consent.grant(PLAIN_ENTRY.name, PLAIN_ENTRY.agentDefinition);
      const plainOutcome = await runtime.application()!.service.startConversation(PLAIN_ENTRY, { cwdDir: runtime.canonicalDir });
      if (plainOutcome.status !== "started") throw new Error("plain chat failed");
      const plainChatId = plainOutcome.chatId;

      const authView = await openView(fx);
      const plainView = await openView(fx);
      await present(authView, runtime.projectId, authChat.chatId);
      await present(plainView, runtime.projectId, plainChatId);

      await promptChat(fx, runtime.projectId, authChat.chatId, "hello");
      assert.equal(lastAuthCard(authView, authChat.chatId)?.state, "waiting-pick");

      const opsBefore = opsFor(plainView, plainChatId).length;
      await promptChat(fx, runtime.projectId, plainChatId, "unrelated turn");
      assert.ok(opsFor(plainView, plainChatId).length > opsBefore, "the unrelated chat still streams its own ops");
      assert.equal(lastAuthCard(authView, authChat.chatId)?.state, "waiting-pick", "sign-in state is unchanged");
    } finally {
      await fx.dispose();
    }
  });

  it("re-projects the current card on webview/ready and retires it when the chat closes", async () => {
    const fx = await fixture();
    try {
      const chat = await startChat(fx);
      const view1 = await openView(fx);
      await present(view1, chat.projectId, chat.chatId);
      await promptChat(fx, chat.projectId, chat.chatId, "hello");
      assert.equal(lastAuthCard(view1, chat.chatId)?.state, "waiting-pick");

      // A later tab (or reload) re-projects the SAME live card.
      const view2 = await openView(fx);
      await present(view2, chat.projectId, chat.chatId);
      assert.equal(lastAuthCard(view2, chat.chatId)?.state, "waiting-pick");

      const runtime = fx.projects.get(chat.projectId)!;
      await runtime.application()!.registry.close(chat.chatId);
      await settle(30);

      assert.equal(runtime.auth()!.describe(chat.chatId), undefined, "closing the chat retires the flow");
      const afterClose = authCards(view2, chat.chatId).length;
      await settle(30);
      assert.equal(authCards(view2, chat.chatId).length, afterClose, "a late settlement produces no further card");
    } finally {
      await fx.dispose();
    }
  });

  it("retires the flow in the membership-diff tick, before the chat teardown completes", async () => {
    const fx = await fixture();
    try {
      const chat = await startChat(fx);
      await promptChat(fx, chat.projectId, chat.chatId, "hello");
      const runtime = fx.projects.get(chat.projectId)!;
      assert.equal(runtime.auth()!.describe(chat.chatId)?.state, "waiting-pick");

      // close() deletes the entry and emits onChatsChange synchronously, before awaiting
      // the chat's teardown — not awaiting it isolates the membership-diff retirement.
      const closing = runtime.application()!.registry.close(chat.chatId);
      assert.equal(runtime.auth()!.describe(chat.chatId), undefined, "membership removal retires the flow synchronously");
      await closing;
    } finally {
      await fx.dispose();
    }
  });

  it("releases the owned flow when the runtime is disposed", async () => {
    const fx = await fixture();
    try {
      const chat = await startChat(fx);
      const view = await openView(fx);
      await present(view, chat.projectId, chat.chatId);
      await promptChat(fx, chat.projectId, chat.chatId, "hello");
      const runtime = fx.projects.get(chat.projectId)!;
      const flow = runtime.auth()!;
      assert.equal(flow.describe(chat.chatId)?.state, "waiting-pick");

      runtime.dispose();

      assert.equal(runtime.auth(), undefined, "dispose releases the runtime-owned flow");
      assert.equal(flow.describe(chat.chatId), undefined, "the retired flow projects nothing");
      await settle(30);
      assert.equal(lastAuthCard(view, chat.chatId)?.state, "none", "dispose pushes an explicit retired projection");
      const afterDispose = authCards(view, chat.chatId).length;
      await settle(30);
      assert.equal(authCards(view, chat.chatId).length, afterDispose, "no further card after retirement");
    } finally {
      await fx.dispose();
    }
  });
});
