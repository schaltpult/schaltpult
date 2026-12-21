// 48-18 (TAB-03/TAB-05): the deterministic app Duplicate on a real channel —
// one-use, source-bound tickets, copy-then-diverge, and nothing submitted.
// Runs an in-memory SDK pair: no child processes, nothing can hold mocha open.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { createViewChannel } from "../src/server/channel.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import { createProjectRuntimes } from "../src/server/projects.js";
import type { ActivationPorts, ProjectRuntime } from "../src/server/projectTypes.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import { registerAgentRequestHandlers } from "../src/connection/connection.js";
import type { HostAggregateDeps } from "../src/application/chatService.js";
import { createMockAgent } from "./mocks/agent.js";
import { openView, type View } from "./support/openView.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import { settle } from "./support/serverWaits.js";
import { registerSessionUpdateListener } from "../src/protocol/sessionUpdateListener.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { mockSpawnedAgent } from "./support/agentFixtures.js";
import { noopLog } from "../src/util/log.js";


const ENTRY = { name: "clone", agentDefinition: { command: "mock" } } as unknown as CatalogEntry;
const CLIENT_PROFILE = {
  clientInfo: { name: "acp-clone-test", version: "0.0.0-test" },
  clientCapabilities: { elicitation: { form: {}, url: {} } },
};

type Message = Record<string, any>;

type Fixture = {
  projects: ReturnType<typeof createProjectRuntimes>;
  origin: string;
  cookie: string;
  ports: ActivationPorts;
  counts: { spawn: number; prompts: unknown[] };
  dispose(): Promise<void>;
};

async function fixture(options: { cloneTicketTtlMs?: number } = {}): Promise<Fixture> {
  const auth = createRuntimeAuthorization();
  const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
  const projects = createProjectRuntimes(createProjectCatalog({ stateDir: await mkdtemp(join(tmpdir(), "acp-clone-catalog-")), log: noopLog }));
  const counts = { spawn: 0, prompts: [] as unknown[] };

  const basePorts = createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" });
  const createHostDeps = (): HostAggregateDeps => ({
    spawnAgent: (() => {
      counts.spawn++;
      return mockSpawnedAgent();
    }),
    createConnection: (_child: unknown, hooks: Parameters<typeof registerAgentRequestHandlers>[1]) => {
      const agent = createMockAgent({
        prompt: async params => {
          counts.prompts.push(params);
          const text = params.prompt
            .filter((b): b is { type: "text"; text: string } => b.type === "text")
            .map(b => b.text)
            .join(" ");
          if (text.includes("form")) {
            void agent.elicitationCreate({
              sessionId: params.sessionId,
              mode: "form",
              message: "Pick",
              requestedSchema: {
                type: "object",
                properties: { note: { type: "string", title: "Note" } },
                required: ["note"],
              },
            } as never).catch(() => {});
          }
          return { stopReason: "end_turn" as const };
        },
      });
      const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "clone-test" }), hooks), hooks);
      const conn: ClientConnection = app.connect(agent.app);
      return testV1Connection(conn, CLIENT_PROFILE);
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent,
    isAuthRequired,
    log: noopLog,
  });
  const ports: ActivationPorts = { catalog: () => [ENTRY], createHostDeps: () => createHostDeps(), log: noopLog };

  const server = createServer() as Server;
  const channel = createViewChannel(server, auth, {
    projects,
    ports: { ...basePorts, createHostDeps: () => createHostDeps() },
    runtimeId: "clone-runtime",
    catalogFor: () => [ENTRY],
    saveAgentDefinition: async () => ({ ok: false, reason: "invalid", scope: "global", entryRevision: null, revision: null, current: null }),
    removeAgentDefinition: async () => ({ ok: false, reason: "invalid", scope: "global", entryRevision: null, revision: null, current: null }),
    snapshotFor: async () => [],
    projectEvents: createProjectEvents(),
    ...(options.cloneTicketTtlMs === undefined ? {} : { cloneTicketTtlMs: options.cloneTicketTtlMs }),
    log: noopLog,
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    projects, origin, cookie, ports, counts,
    dispose: async () => {
      channel.dispose();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

function last(view: View, t: string): Message | undefined {
  return view.messages.filter(m => m.t === t).at(-1);
}
function all(view: View, t: string): Message[] {
  return view.messages.filter(m => m.t === t);
}
function showChats(view: View): Message[] {
  return view.messages.filter(m => m.t === "view" && m.view === "show-chat");
}
function lastShowChat(view: View): Message | undefined {
  return showChats(view).at(-1);
}
function formCard(view: View): Message | undefined {
  const push = last(view, "interactions");
  return push?.interactions.find((c: Message) => c.kind === "elicitation" && c.mode === "form");
}

async function startProject(fx: Fixture): Promise<{ projectId: string; runtime: ProjectRuntime }> {
  const selection = await fx.projects.select(await realpath(await mkdtemp(join(tmpdir(), "acp-clone-proj-"))));
  if (!selection.ok) throw new Error(`selection failed: ${selection.reason}`);
  const runtime = fx.projects.get(selection.projectId)!;
  runtime.consent.grant(ENTRY.name, ENTRY.agentDefinition);
  runtime.activate(fx.ports);
  return { projectId: runtime.projectId, runtime };
}

async function startChat(fx: Fixture, projectId: string): Promise<string> {
  const runtime = fx.projects.get(projectId)!;
  const outcome = await runtime.application()!.service.startConversation(ENTRY, { cwdDir: runtime.canonicalDir });
  if (outcome.status !== "started") throw new Error(`conversation failed: ${outcome.status}`);
  return outcome.chatId;
}

async function sendPrompt(fx: Fixture, projectId: string, chatId: string, text: string): Promise<void> {
  const app = fx.projects.get(projectId)!.application()!;
  const outcome = await app.service.acceptSubmission({
    chatId, text,
    actionId: `a-${fx.counts.prompts.length + 1}-${text.length}`,
    draftRevision: 1,
    identity: { runtimeId: projectId, projectId, tabId: "t-native" },
  });
  if (outcome.status === "refused") throw new Error(`submission refused: ${outcome.reason}`);
  await settle(25);
}

/** A presenting tab whose view shows the named chat. */
async function present(fx: Fixture, projectId: string): Promise<View> {
  const view = await openView(fx);
  view.send({ command: "webview/ready", projectId });
  await settle(10);
  return view;
}

/** Put the source tab in the full copy-set state: draft, viewport, partial form. */
async function seedCopySet(fx: Fixture, a: View, projectId: string, chatId: string): Promise<Message> {
  a.send({ command: "chat/draft", projectId, chatId, text: "dup-draft" });
  a.send({ command: "chat/anchor", projectId, chatId, anchorItemId: "item-5", pinned: false });
  await settle(6);
  await sendPrompt(fx, projectId, chatId, "form please");
  const card = formCard(a);
  assert.ok(card, "the pending root form card was presented");
  a.send({ command: "chat/partial-form", projectId, chatId, interactionId: card!.interactionId, values: { note: "typing" } });
  await settle(6);
  return card!;
}

async function mintTicket(a: View, projectId: string): Promise<Message> {
  const before = all(a, "tab/clone-ticket").length;
  a.send({ command: "tab/duplicate", projectId });
  await settle(8);
  const minted = all(a, "tab/clone-ticket").at(-1);
  assert.equal(all(a, "tab/clone-ticket").length, before + 1, "exactly one ticket per duplicate");
  assert.ok(minted, "the source received its ticket");
  return minted!;
}

describe("clone channel: the copy set crosses exactly once", function () {
  this.timeout(15_000);

  it("mints one ticket, clones draft/viewport/partial values and submits nothing", async () => {
    const fx = await fixture();
    try {
      const { projectId } = await startProject(fx);
      const chatId = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      const card = await seedCopySet(fx, a, projectId, chatId);
      const spawnBefore = fx.counts.spawn;
      const promptsBefore = fx.counts.prompts.length;
      assert.equal(spawnBefore, 1, "one launch before duplication");

      const minted = await mintTicket(a, projectId);
      assert.equal(typeof minted.ticket, "string");
      assert.ok(minted.expiresAt > 0);

      const c = await openView(fx);
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settle(14);

      const cloned = last(c, "tab/cloned");
      assert.ok(cloned, "the clone is bound explicitly");
      assert.equal(cloned!.projectId, projectId);
      assert.equal(typeof cloned!.canonicalDir, "string");

      const shown = lastShowChat(c);
      assert.ok(shown, "the clone presents the copied chat");
      assert.equal(shown!.chatId, chatId);
      assert.equal(shown!.draft, "dup-draft");
      assert.equal(shown!.anchorItemId, "item-5");
      assert.equal(shown!.pinned, false);

      const interactions = last(c, "interactions");
      assert.deepEqual(interactions!.partialForms, { [card.interactionId]: { note: "typing" } });
      const snapshot = last(c, "snapshot");
      assert.equal(snapshot!.firstUnseenItemId, null, "the clone carries no first-unseen state");

      assert.equal(all(a, "tab/clone-result").filter(m => m.outcome === "cloned").length, 1, "the source is told exactly once");
      assert.equal(fx.counts.spawn, spawnBefore, "duplication spawned nothing");
      assert.equal(fx.counts.prompts.length, promptsBefore, "duplication submitted nothing");

      a.send({ command: "webview/ready", projectId, restoreChatId: chatId });
      await settle(12);
      assert.equal(lastShowChat(a)!.draft, "dup-draft", "the source's own draft is unchanged");
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });

  it("diverges after the copy: drafts, selections and settlements stay per tab", async () => {
    const fx = await fixture();
    try {
      const { projectId } = await startProject(fx);
      const chat1 = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      const card = await seedCopySet(fx, a, projectId, chat1);
      const chat2 = await startChat(fx, projectId);
      await settle(10);

      const minted = await mintTicket(a, projectId);
      const c = await openView(fx);
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settle(14);
      assert.equal(lastShowChat(c)!.chatId, chat1);

      // C edits its own draft and switches roots; A is untouched.
      c.send({ command: "chat/draft", projectId, chatId: chat1, text: "c-draft" });
      c.send({ command: "overview/activate", projectId, chatId: chat2 });
      await settle(10);
      assert.equal(lastShowChat(c)!.chatId, chat2);
      assert.equal(showChats(a).filter(m => m.chatId === chat2).length, 0, "A never follows C's switch");

      // A types; C's own draft is unchanged when it returns.
      a.send({ command: "chat/draft", projectId, chatId: chat1, text: "a-draft" });
      await settle(6);
      c.send({ command: "overview/activate", projectId, chatId: chat1 });
      await settle(10);
      const backOnChat1 = lastShowChat(c)!;
      assert.equal(backOnChat1.chatId, chat1);
      assert.equal(backOnChat1.draft, "c-draft", "A's typing never reaches C");

      // A settles the form; C's copied partial values are pruned.
      const generation = last(a, "interactions")!.generation;
      a.send({
        command: "chat/elicitation-answer",
        projectId, chatId: chat1,
        requestId: card.requestId,
        generation,
        interactionId: card.interactionId,
        action: "accept",
        content: { note: "from-a" },
      });
      await settle(14);
      assert.equal(last(c, "interactions")!.partialForms?.[card.interactionId], undefined, "a settled card invalidates the copied value");

      // A's own draft survived the whole sequence unchanged.
      a.send({ command: "webview/ready", projectId, restoreChatId: chat1 });
      await settle(12);
      assert.equal(lastShowChat(a)!.draft, "a-draft", "A keeps its own draft");
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });
});

describe("clone channel: refusals and expiry", function () {
  this.timeout(15_000);

  it("refuses a reused, expired, forged or already-bound ticket without a second clone", async () => {
    const fx = await fixture({ cloneTicketTtlMs: 200 });
    try {
      const { projectId } = await startProject(fx);
      const chatId = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      const minted = await mintTicket(a, projectId);

      const c = await openView(fx);
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settle(14);
      assert.ok(last(c, "tab/cloned"));

      // Replay from a fresh connection: the ticket is spent.
      const d = await openView(fx);
      d.send({ command: "tab/clone", ticket: minted.ticket });
      await settle(10);
      assert.deepEqual(last(d, "tab/clone-refused"), { t: "tab/clone-refused", reason: "used" });
      assert.equal(all(d, "tab/cloned").length, 0, "a replay never clones");

      // An unconsumed ticket expires and tells only the source, without its value.
      const second = await mintTicket(a, projectId);
      await new Promise(resolve => setTimeout(resolve, 250));
      const expired = last(a, "tab/clone-expired");
      assert.ok(expired, "the source is told the ticket expired");
      assert.equal(Object.hasOwn(expired!, "ticket"), false, "the expiry frame never carries the ticket");
      d.send({ command: "tab/clone", ticket: second.ticket });
      await settle(10);
      assert.equal(last(d, "tab/clone-refused")!.reason, "expired");

      // A forged value can never match a live ticket.
      d.send({ command: "tab/clone", ticket: "forged-not-a-live-ticket" });
      await settle(10);
      assert.equal(last(d, "tab/clone-refused")!.reason, "foreign");

      // A bound connection redeems nothing, whatever the ticket.
      const third = await mintTicket(a, projectId);
      c.send({ command: "tab/clone", ticket: third.ticket });
      await settle(10);
      assert.equal(last(c, "tab/clone-refused")!.reason, "foreign");
      assert.equal(all(c, "tab/cloned").length, 1, "no second bind");
      assert.equal(showChats(c).filter(m => m.chatId !== chatId).length, 0);

      d.close();
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });

  it("binds an empty-source clone at the launcher with no draft or partial values", async () => {
    const fx = await fixture();
    try {
      // A selected the project but never started a conversation.
      const { projectId } = await startProject(fx);
      const a = await present(fx, projectId);
      assert.equal(showChats(a).length, 0, "A is at the launcher");

      const minted = await mintTicket(a, projectId);
      const c = await openView(fx);
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settle(12);

      assert.ok(last(c, "tab/cloned"), "the empty clone still binds the project");
      assert.equal(showChats(c).length, 0, "the launcher is the surface");
      const welcome = last(c, "view")!;
      assert.equal(welcome.view, "welcome");
      assert.equal(Object.hasOwn(welcome, "draft"), false);
      for (const push of all(c, "interactions")) {
        assert.deepEqual(push.partialForms ?? {}, {}, "no partial values ride the launcher clone");
      }
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });

  it("returns a clone of a chat retired between mint and consume to the launcher", async () => {
    const fx = await fixture();
    try {
      const { projectId, runtime } = await startProject(fx);
      const chatId = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      await seedCopySet(fx, a, projectId, chatId);
      const minted = await mintTicket(a, projectId);

      const retirement = await runtime.stoppedChats.retireAgentChats(ENTRY.name, [chatId]);
      assert.deepEqual(retirement.closed, [chatId]);
      await settle(12);

      const c = await openView(fx);
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settle(12);
      assert.ok(last(c, "tab/cloned"), "the ticket still consumes");
      assert.equal(showChats(c).filter(m => m.chatId === chatId).length, 0, "a retired chat is never presented");
      assert.equal(last(c, "view")!.view, "welcome");
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });

  it("refuses a ticket whose source socket closed before the consume", async () => {
    const fx = await fixture();
    try {
      const { projectId } = await startProject(fx);
      const chatId = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      const minted = await mintTicket(a, projectId);
      a.close();
      await settle(12);

      const d = await openView(fx);
      d.send({ command: "tab/clone", ticket: minted.ticket });
      await settle(10);
      assert.equal(last(d, "tab/clone-refused")!.reason, "expired", "a closed source fails closed");
      d.close();
    } finally { await fx.dispose(); }
  });

  it("answers a refused duplicate on the asking connection", async () => {
    const fx = await fixture();
    try {
      await startProject(fx);
      // The project is not open, so the duplicate command is refused.
      const a = await present(fx, "not-an-open-project");
      a.send({ command: "tab/duplicate", projectId: "not-an-open-project" });
      await settle(10);
      assert.equal(all(a, "tab/clone-ticket").length, 0, "a refused duplicate mints nothing");
      assert.deepEqual(last(a, "tab/clone-result"), { t: "tab/clone-result", outcome: "failed" },
        "the source is told, so its Duplicate action does not stay busy");
      a.close();
    } finally { await fx.dispose(); }
  });
});

describe("clone channel: transients and retained work stay tab-private", function () {
  this.timeout(15_000);

  it("delivers a pending stop decision only to the tab that asked", async () => {
    const fx = await fixture();
    try {
      const { projectId } = await startProject(fx);
      const chatId = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      await seedCopySet(fx, a, projectId, chatId);
      const minted = await mintTicket(a, projectId);
      const c = await openView(fx);
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settle(14);
      assert.equal(lastShowChat(c)!.chatId, chatId);

      a.send({ command: "chat/stop", projectId, chatId });
      await settle(12);
      assert.ok(last(a, "stop/decision"), "the asking tab owns the decision");
      assert.equal(all(c, "stop/decision").length, 0, "the clone never inherits the decision");
      a.send({ command: "chat/close-keep", projectId, chatId });
      await settle(8);
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });

  it("never lets a clone recover or discard the source's retained record", async () => {
    const fx = await fixture();
    try {
      const { projectId } = await startProject(fx);
      const chat1 = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      await seedCopySet(fx, a, projectId, chat1);
      const chat2 = await startChat(fx, projectId);
      await settle(10);

      // A retains its stopped-work record privately.
      const generation = last(a, "interactions")!.generation;
      const card = formCard(a)!;
      a.send({
        command: "chat/elicitation-answer",
        projectId, chatId: chat1,
        requestId: card.requestId, generation,
        interactionId: card.interactionId,
        action: "decline",
      });
      await settle(10);
      a.send({ command: "chat/stop", projectId, chatId: chat1 });
      await settle(10);
      a.send({ command: "chat/close-stop", projectId, chatId: chat1 });
      await settle(14);
      const stopped = last(a, "stop/stopped");
      assert.ok(stopped, "A retired the conversation");
      const recordId = stopped!.recordId;
      assert.equal(typeof recordId, "string");

      // The clone comes from A's successor selection.
      a.send({ command: "overview/activate", projectId, chatId: chat2 });
      await settle(8);
      const minted = await mintTicket(a, projectId);
      const c = await openView(fx);
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settle(14);

      c.send({ command: "stop/recover", projectId, recordId });
      c.send({ command: "stop/discard", projectId, recordId });
      await settle(10);
      assert.equal(all(c, "stop/recovered").length, 0, "a clone can never recover the record");
      assert.equal(all(c, "stop/discarded").length, 0, "a clone can never discard the record");

      a.send({ command: "stop/recover", projectId, recordId });
      await settle(10);
      assert.equal(last(a, "stop/recovered")!.recordId, recordId, "the owner still owns it");
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });
});
