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
import { createProjectRuntimes, type ProjectRuntimes } from "../src/server/projects.js";
import type { ActivationPorts } from "../src/server/projectTypes.js";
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
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import type { HostMessage, PendingInteractionCard } from "../src/wire/protocol.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { sendPrompt, startChat as startHostChat } from "./support/hostChat.js";
import { mockSpawnedAgent } from "./support/agentFixtures.js";
import { noopLog } from "../src/util/log.js";

const ENABLED: BrowserElicitationSupport = { form: true, url: true };
const DISABLED: BrowserElicitationSupport = { form: false, url: false };

// ---------------------------------------------------------------------------
// Capability advertisement: one flag, both consumers.
// ---------------------------------------------------------------------------

describe("browser elicitation advertisement (43-05)", () => {
  it("ships both modes together and advertises them at the default (43-06 flip)", () => {
    assert.deepEqual(BROWSER_ELICITATION_SUPPORT, { form: true, url: true });
    assert.ok(Object.isFrozen(BROWSER_ELICITATION_SUPPORT), "the shipped support value is frozen");
    assert.deepEqual(browserClientProfile("1.0.0").clientCapabilities, { elicitation: { form: {}, url: {} }, session: { cursors: {}, rewind: {} }, subagents: {} });
    assert.deepEqual(browserClientProfile("1.0.0", DISABLED).clientCapabilities, { session: { cursors: {}, rewind: {} }, subagents: {} });
  });

  it("advertises exactly the enabled modes", () => {
    assert.deepEqual(
      browserClientProfile("1.0.0", ENABLED).clientCapabilities,
      { elicitation: { form: {}, url: {} }, session: { cursors: {}, rewind: {} }, subagents: {} },
    );
    assert.deepEqual(
      browserClientProfile("1.0.0", { form: true, url: false }).clientCapabilities,
      { elicitation: { form: {} }, session: { cursors: {}, rewind: {} }, subagents: {} },
      "a disabled mode is spread-omitted, never half-advertised",
    );
    assert.deepEqual(
      browserClientProfile("1.0.0", { form: false, url: true }).clientCapabilities,
      { elicitation: { url: {} }, session: { cursors: {}, rewind: {} }, subagents: {} },
    );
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
  const projects = createProjectRuntimes(createProjectCatalog({ stateDir: await mkdtemp(join(tmpdir(), "acp-elicit-catalog-")), log: noopLog }));
  const counts = { spawn: 0, prompts: [] as unknown[] };
  let current: MockAgent | undefined;

  const basePorts = createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test", support });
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
      const settled = settleUnsupportedBrowserElicitations(hooks as never, noopLog, support);
      const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "elicitation-test" }), settled), settled);
      const conn: ClientConnection = app.connect(agent.app);
      return testV1Connection(conn, basePorts.browserClientProfile());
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
    runtimeId: "elicitation-runtime",
    catalogFor: () => [ENTRY],
    saveAgentDefinition: async () => ({ ok: false, reason: "invalid", scope: "global", entryRevision: null, revision: null, current: null }),
    removeAgentDefinition: async () => ({ ok: false, reason: "invalid", scope: "global", entryRevision: null, revision: null, current: null }),
    snapshotFor: async () => [],
    projectEvents: createProjectEvents(),
    log: noopLog,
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

function settledFor(view: View, interactionId: string) {
  return (interactionsOf(view).settledElicitations ?? []).filter(e => e.interactionId === interactionId);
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

function urlRequest(sessionId: string, url: string, elicitationId: string) {
  return { sessionId, mode: "url", message: "Open", url, elicitationId } as never;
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

describe("standalone elicitation settlement with support enabled (43-05)", function () {
  this.timeout(15_000);

  it("keeps a root form pending; an accept rebuilds primitives and answers exactly once", async () => {
    const fx = await fixture(ENABLED);
    try {
      const { projectId, chatId, view } = await openChat(fx);
      const gate = fx.agent().elicitationCreate(formRequest("s1"));
      await settle(12);
      const card = elicitationCard(view, "form");
      assert.ok(card, "a supported root form stays pending as a card");

      view.send(answerCommand(projectId, chatId, view, card!, { action: "accept", content: { note: "hello", count: 3 } }));
      await settle(10);
      assert.ok(card!.requestId !== undefined, "the card echoes its typed request id");
      assert.deepEqual(await within(gate), { action: "accept", content: { note: "hello", count: 3 } });
      assert.equal(elicitationCard(view, "form"), undefined, "the accepted card settled");
      const settled = settledFor(view, card!.interactionId);
      assert.equal(settled.length, 1, "exactly one settled audit record");
      assert.equal(settled[0].outcome, "accept");

      // A duplicate answer settles nothing further.
      view.send(answerCommand(projectId, chatId, view, card!, { action: "accept", content: { note: "again" } }));
      await settle(8);
      assert.equal(settledFor(view, card!.interactionId).length, 1, "duplicate answer never settles twice");
      view.close();
    } finally { await fx.dispose(); }
  });

  it("settles forged or invalid accept content cancelled exactly once with a visible audit", async () => {
    const fx = await fixture(ENABLED);
    try {
      const { projectId, chatId, view } = await openChat(fx);
      const gate = fx.agent().elicitationCreate(formRequest("s1"));
      await settle(12);
      const card = elicitationCard(view, "form");
      assert.ok(card);

      // Missing required "note" — host revalidation rejects.
      view.send(answerCommand(projectId, chatId, view, card!, { action: "accept", content: {} }));
      await settle(10);
      assert.deepEqual(await within(gate), { action: "cancel" }, "the agent gets the explicit settlement, never a hang");
      const settled = settledFor(view, card!.interactionId);
      assert.equal(settled.length, 1, "exactly one cancelled audit record");
      assert.ok(settled[0].outcome === "cancel" || settled[0].outcome === "cancelled");
      assert.equal(elicitationCard(view, "form"), undefined, "no partial answer leaves the card pending");
      view.close();
    } finally { await fx.dispose(); }
  });

  it("settles a forged accept on an unconstructable card cancelled — malformed-schema and no-renderable-fields", async () => {
    const fx = await fixture(ENABLED);
    try {
      const { projectId, chatId, view } = await openChat(fx);
      const first = fx.agent().elicitationCreate(formRequest("s1", { type: "object", properties: { weird: { type: "mystery" } } }));
      const second = fx.agent().elicitationCreate(formRequest("s1", { type: "object", properties: { weird: { type: "mystery" } } }));
      await settle(14);

      const chat = fx.projects.get(projectId)!.application()!.registry.get(chatId)!.chat;
      const live = chat.pendingInteractions().filter((c) => c.kind === "elicitation" && c.mode === "form");
      assert.equal(live.length, 2, "both unconstructable requests stay pending as cards");
      const cards = interactionsOf(view).interactions.filter(
        (c): c is ElicitationCard => c.kind === "elicitation" && c.mode === "form",
      );
      assert.equal(cards.length, 2);
      assert.equal(cards[0]!.unconstructable, "no-renderable-fields");
      assert.equal(cards[1]!.unconstructable, "no-renderable-fields");
      // The SDK normalizes a non-object schema before the wire, so the
      // malformed-schema state is defense-in-depth: simulate it on the live
      // card object (the channel reads the same reference).
      const malformedLive = live.find((c) => c.interactionId === cards[0]!.interactionId);
      (malformedLive as { unconstructable?: string }).unconstructable = "malformed-schema";

      // Forged accepts: neither card exposes an accept path.
      view.send(answerCommand(projectId, chatId, view, cards[0]!, { action: "accept", content: {} }));
      view.send(answerCommand(projectId, chatId, view, cards[1]!, { action: "accept", content: {} }));
      await settle(10);
      assert.deepEqual(await within(first), { action: "cancel" }, "malformed-schema settles cancelled, never accepted");
      assert.deepEqual(await within(second), { action: "cancel" }, "no-renderable-fields settles cancelled, never accepted");
      assert.equal(settledFor(view, cards[0]!.interactionId).length, 1, "malformed-schema settles exactly once");
      assert.equal(settledFor(view, cards[1]!.interactionId).length, 1, "no-renderable-fields settles exactly once");

      // A duplicate forged accept is inert.
      view.send(answerCommand(projectId, chatId, view, cards[0]!, { action: "accept", content: {} }));
      await settle(8);
      assert.equal(settledFor(view, cards[0]!.interactionId).length, 1, "duplicate accept never settles twice");
      view.close();
    } finally { await fx.dispose(); }
  });

  it("keeps a root form with an unsupported required gap, an unconstructable form, and a URL pending", async () => {
    const fx = await fixture(ENABLED);
    try {
      const { projectId, chatId, view } = await openChat(fx);

      // Unsupported-required: the required property has no renderable control.
      const gapGate = fx.agent().elicitationCreate(formRequest("s1", {
        type: "object",
        properties: { known: { type: "string", title: "Known" }, weird: { type: "mystery" } },
        required: ["weird"],
      }));
      await settle(12);
      const gap = elicitationCard(view, "form");
      assert.ok(gap, "a supported-required-gap form still presents a card");
      assert.deepEqual(gap!.unsupportedRequired, ["weird"]);

      // Unconstructable: properties exist but none maps to a control (the
      // SDK normalizes a non-object schema before the wire, so the unconstructable
      // state that can arrive over the channel is "no-renderable-fields").
      const badGate = fx.agent().elicitationCreate(formRequest("s1", { type: "object", properties: { weird: { type: "mystery" } } }));
      await settle(12);
      const unconstructable = interactionsOf(view).interactions.find(
        (c): c is ElicitationCard => c.kind === "elicitation" && c.mode === "form" && c.interactionId !== gap!.interactionId,
      );
      assert.ok(unconstructable, "an unconstructable form stays visible");
      assert.equal(unconstructable!.unconstructable, "no-renderable-fields");
      assert.equal((await within(gapGate, 100)), "pending", "the gap card stays pending until the user acts");
      assert.equal((await within(badGate, 100)), "pending", "an unconstructable form is never auto-cancelled");
      assert.equal(settledFor(view, unconstructable!.interactionId).length, 0);

      // URL: any parse result stays pending.
      const urlGate = fx.agent().elicitationCreate(urlRequest("s1", "https://example.com/path", "e-url"));
      await settle(12);
      const url = elicitationCard(view, "url");
      assert.ok(url, "a root url card stays pending");
      assert.equal((await within(urlGate, 100)), "pending");

      // A decline on the unconstructable card is explicit and settles once.
      view.send(answerCommand(projectId, chatId, view, unconstructable!, { action: "decline" }));
      await settle(10);
      assert.deepEqual(await within(badGate), { action: "decline" });
      view.close();
    } finally { await fx.dispose(); }
  });

  it("accepts a URL card only on opened after blocked/failed leave it pending", async () => {
    const fx = await fixture(ENABLED);
    try {
      const { projectId, chatId, view } = await openChat(fx);
      const gate = fx.agent().elicitationCreate(urlRequest("s1", "https://example.com/path", "e-url"));
      await settle(12);
      const card = elicitationCard(view, "url");
      assert.ok(card);
      const generation = interactionsOf(view).generation ?? 0;
      const base = { command: "chat/url-open-result", projectId, chatId, interactionId: card!.interactionId, generation };

      view.send({ ...base, outcome: "blocked", reason: "opener-blocked" });
      await settle(6);
      assert.ok(elicitationCard(view, "url"), "blocked leaves the card pending");
      view.send({ ...base, outcome: "failed", reason: "opener-failed" });
      await settle(6);
      assert.ok(elicitationCard(view, "url"), "failed leaves the card pending");

      // Re-presentable after the failure without a reload.
      view.send({ command: "webview/ready", projectId });
      await settle(8);
      assert.ok(elicitationCard(view, "url"), "the pending url card re-presents on webview/ready");

      view.send({ ...base, interactionId: "interaction-999", outcome: "opened" });
      await settle(6);
      assert.ok(elicitationCard(view, "url"), "a forged interaction id is a no-op");

      view.send({ ...base, outcome: "opened" });
      await settle(10);
      assert.deepEqual(await within(gate), { action: "accept" }, "opened accepts once");
      const settled = settledFor(view, card!.interactionId);
      assert.equal(settled.length, 1);
      assert.equal(settled[0].outcome, "accept");

      view.send({ ...base, outcome: "opened" });
      await settle(6);
      assert.equal(settledFor(view, card!.interactionId).length, 1, "a duplicate opened is inert");
      view.close();
    } finally { await fx.dispose(); }
  });

  it("never accepts a non-url card, a file:// url or an over-cap url", async () => {
    const fx = await fixture(ENABLED);
    try {
      const { projectId, chatId, view } = await openChat(fx);
      const formGate = fx.agent().elicitationCreate(formRequest("s1"));
      await settle(12);
      const form = elicitationCard(view, "form");
      assert.ok(form);
      const generation = interactionsOf(view).generation ?? 0;

      // A url-open-result aimed at a form card is ignored.
      view.send({ command: "chat/url-open-result", projectId, chatId, interactionId: form!.interactionId, generation, outcome: "opened" });
      await settle(6);
      assert.ok(elicitationCard(view, "form"), "the form card stays pending");
      assert.equal((await within(formGate, 100)), "pending");

      for (const [url, elicitationId] of [
        ["file:///etc/passwd", "e-file"],
        [`https://example.com/${"a".repeat(2100)}`, "e-cap"],
      ] as const) {
        const gate = fx.agent().elicitationCreate(urlRequest("s1", url, elicitationId));
        await settle(12);
        const card = elicitationCard(view, "url");
        assert.ok(card, `the url card presents (${elicitationId})`);
        assert.equal(card!.urlOpenable, false, "the host marks it unopenable");
        view.send({ command: "chat/url-open-result", projectId, chatId, interactionId: card!.interactionId, generation, outcome: "opened" });
        await settle(6);
        assert.equal((await within(gate, 100)), "pending", `an unopenable url is never accepted (${elicitationId})`);
        assert.ok(elicitationCard(view, "url"), "the card stays pending");
        // Clean up: cancel the card so the next iteration presents its own.
        view.send(answerCommand(projectId, chatId, view, card!, { action: "cancel" }));
        await settle(8);
      }
      view.close();
    } finally { await fx.dispose(); }
  });

  // 56-06 (SUB-06): a supported child elicitation is browser-answerable under
  // its typed owner, so it registers and waits; only unknown/unsupported modes
  // still settle cancelled at registration.
  it("dismisses unknown modes with one cancelled audit and keeps a supported child elicitation pending", async () => {
    const fx = await fixture(ENABLED);
    try {
      const { projectId, chatId, view } = await openChat(fx);
      const sibling = fx.agent().elicitationCreate(formRequest("s1"));
      await settle(12);
      const root = elicitationCard(view, "form");
      assert.ok(root, "the supported sibling stays pending");

      const unknownGate = fx.agent().elicitationCreate({ sessionId: "s1", mode: "_extension", message: "?" } as never);
      await settle(12);
      assert.deepEqual(await within(unknownGate), { action: "cancel" }, "unknown modes settle cancelled");
      const unknownAudit = (interactionsOf(view).settledElicitations ?? []).filter(e => e.mode === "_extension");
      assert.equal(unknownAudit.length, 1, "one frozen cancelled audit for the unknown mode");
      assert.equal(unknownAudit[0].outcome, "cancelled");
      assert.equal((interactionsOf(view).interactions ?? []).filter(c => c.kind === "elicitation" && c.mode === "_extension").length, 0, "no unknown-mode card stays pending");

      // A supported mode on a CHILD session registers a pending child card.
      fx.agent().announceSubagent("s1", "child-1", { title: "Researcher" });
      await settle(10);
      const childGate = fx.agent().elicitationCreate(formRequest("child-1"));
      await settle(12);
      assert.equal(await within(childGate, 150), "pending", "a supported child elicitation waits for its answer");
      const chat = fx.projects.get(projectId)!.application()!.registry.get(chatId)!.chat;
      const childCards = chat.pendingInteractions().filter(
        (c) => c.kind === "elicitation" && c.child?.childId !== undefined,
      );
      assert.equal(childCards.length, 1, "the child elicitation is a live pending card");
      assert.equal((interactionsOf(view).settledElicitations ?? []).filter(e => e.mode === "form").length, 0, "no cancelled child audit");

      // The sibling root form was never touched.
      assert.ok(elicitationCard(view, "form"), "the root sibling stays pending");
      assert.equal((await within(sibling, 100)), "pending");
      view.close();
    } finally { await fx.dispose(); }
  });

  it("flips finished on completion, ignores unknown/repeated ids, and ignores a stale generation", async () => {
    const fx = await fixture(ENABLED);
    try {
      const { projectId, chatId, view } = await openChat(fx);
      const gate = fx.agent().elicitationCreate(urlRequest("s1", "https://example.com/path", "e-url"));
      await settle(12);
      const card = elicitationCard(view, "url");
      assert.ok(card);
      const generation = interactionsOf(view).generation ?? 0;
      view.send({ command: "chat/url-open-result", projectId, chatId, interactionId: card!.interactionId, generation, outcome: "opened" });
      await settle(10);
      assert.deepEqual(await within(gate), { action: "accept" });
      assert.equal(settledFor(view, card!.interactionId)[0]?.finished, undefined, "acceptance is not completion");

      fx.agent().completeElicitation("e-url");
      await settle(10);
      assert.equal(settledFor(view, card!.interactionId)[0]?.finished, true, "elicitation/complete flips finished");
      const settledCount = settledFor(view, card!.interactionId).length;

      fx.agent().completeElicitation("e-url"); // repeated
      fx.agent().completeElicitation("e-unknown"); // unknown
      await settle(10);
      assert.equal(settledFor(view, card!.interactionId).length, settledCount, "repeated/unknown completions add nothing");

      // A reconnect is a new generation: the old connection's completion is ignored.
      const chat = fx.projects.get(projectId)!.application()!.registry.get(chatId)!.chat;
      await chat.reconnect();
      await settle(20);
      assert.equal(chat.completeElicitation("e-url"), false, "a stale generation never owns the old elicitation id");
      view.send({ command: "webview/ready", projectId });
      await settle(10);
      assert.equal((interactionsOf(view).settledElicitations ?? []).some(e => e.elicitationId === "e-url"), false, "the old generation's settled card does not resurface");
      view.close();
    } finally { await fx.dispose(); }
  });

  it("refuses a stale-generation answer with zero RPC and zero spawn", async () => {
    const fx = await fixture(ENABLED);
    try {
      const { projectId, chatId, view } = await openChat(fx);
      const gate = fx.agent().elicitationCreate(formRequest("s1"));
      await settle(12);
      const card = elicitationCard(view, "form");
      assert.ok(card);
      const spawns = fx.counts.spawn;
      const prompts = fx.counts.prompts.length;

      view.send({
        ...answerCommand(projectId, chatId, view, card!, { action: "accept", content: { note: "x" } }),
        generation: (interactionsOf(view).generation ?? 0) + 99,
      });
      await settle(10);
      assert.ok(elicitationCard(view, "form"), "a stale-generation answer settles nothing");
      assert.equal((await within(gate, 100)), "pending");
      assert.equal(settledFor(view, card!.interactionId).length, 0, "no audit was frozen");
      assert.equal(fx.counts.spawn, spawns, "no spawn");
      assert.equal(fx.counts.prompts.length, prompts, "no RPC replay");
      view.close();
    } finally { await fx.dispose(); }
  });
});

describe("standalone elicitation settlement with the shipped flag ON (43-06 flip)", function () {
  this.timeout(15_000);

  it("keeps a root url and a supported child elicitation pending at the shipped default and still cancels unknown modes", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId, view } = await openChat(fx);
      const urlGate = fx.agent().elicitationCreate(urlRequest("s1", "https://example.com", "e-url"));
      await settle(12);
      assert.ok(elicitationCard(view, "url"), "the shipped default presents a supported root url card");
      assert.equal((await within(urlGate, 100)), "pending");
      const unknownGate = fx.agent().elicitationCreate({ sessionId: "s1", mode: "_extension", message: "?" } as never);
      await settle(12);
      assert.deepEqual(await within(unknownGate), { action: "cancel" });
      assert.equal((interactionsOf(view).interactions ?? []).length, 1, "only the supported url card stays pending");

      // 56-06: the child branch follows the SAME support flags in both states.
      fx.agent().announceSubagent("s1", "child-1", { title: "Researcher" });
      await settle(10);
      const childGate = fx.agent().elicitationCreate(formRequest("child-1"));
      await settle(12);
      assert.equal(await within(childGate, 150), "pending", "a supported child elicitation is answered explicitly");
      const chat = fx.projects.get(projectId)!.application()!.registry.get(chatId)!.chat;
      assert.equal(
        chat.pendingInteractions().filter((c) => c.kind === "elicitation" && c.child?.childId !== undefined).length,
        1,
        "the supported child form stays a live card",
      );
      assert.equal((interactionsOf(view).settledElicitations ?? []).filter(e => e.mode === "form").length, 0, "no frozen child cancellation");
      view.close();
    } finally { await fx.dispose(); }
  });
});
