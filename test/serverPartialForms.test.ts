// 43-02: the shared bounded partial-form parser (native + standalone) and the
// standalone channel's dispatch/retention behavior for the three browser-only
// commands. The integration half runs a real channel over an in-memory SDK
// pair (no child processes, nothing can hold mocha open).

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { parsePartialFormValues } from "../src/application/partialForms.js";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { createViewChannel } from "../src/server/channel.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import { createProjectRuntimes, type ProjectRuntimes } from "../src/server/projects.js";
import type { ActivationPorts } from "../src/server/projectTypes.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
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
import { messageText } from "../src/messages/catalog.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { sendPrompt, startChat as startHostChat } from "./support/hostChat.js";
import { mockSpawnedAgent } from "./support/agentFixtures.js";
import { noopLog } from "../src/util/log.js";

describe("parsePartialFormValues: accepted shapes", () => {
  it("accepts a plain object of primitive and string-array values", () => {
    const values = { note: "hello", count: 3, flag: false, tags: ["a", "b"] };
    const parsed = parsePartialFormValues(values);
    assert.equal(parsed.ok, true);
    if (parsed.ok) assert.deepEqual(parsed.values, values);
  });

  it("accepts 64 keys and a 256-character key", () => {
    const sixtyFour = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`k${i}`, i]));
    assert.equal(parsePartialFormValues(sixtyFour).ok, true);
    const longKey = "k".repeat(256);
    assert.equal(parsePartialFormValues({ [longKey]: "v" }).ok, true);
  });

  it("accepts a 20k string and a 100-item string array", () => {
    assert.equal(parsePartialFormValues({ note: "x".repeat(20_000) }).ok, true);
    assert.equal(parsePartialFormValues({ tags: Array.from({ length: 100 }, (_, i) => `t${i}`) }).ok, true);
  });

  it("copies arrays so a later caller mutation cannot alias the stored form", () => {
    const tags = ["a"];
    const parsed = parsePartialFormValues({ tags });
    assert.equal(parsed.ok, true);
    tags.push("b");
    if (parsed.ok) assert.deepEqual(parsed.values.tags, ["a"]);
  });
});

describe("parsePartialFormValues: explicit refusals", () => {
  const refused = (raw: unknown) => {
    const parsed = parsePartialFormValues(raw);
    assert.equal(parsed.ok, false, JSON.stringify(raw)?.slice(0, 80));
    if (!parsed.ok) assert.ok(parsed.reason.length > 0, "refusal carries a reason");
  };

  it("refuses non-object input", () => {
    refused(undefined);
    refused(null);
    refused("text");
    refused(42);
    refused([1, 2]);
  });

  it("refuses more than 64 keys and an over-long key", () => {
    refused(Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, i])));
    refused({ ["k".repeat(257)]: "v" });
  });

  it("refuses an over-length string and an array longer than 100", () => {
    refused({ note: "x".repeat(20_001) });
    refused({ tags: Array.from({ length: 101 }, (_, i) => `t${i}`) });
  });

  it("refuses an over-long array item and a __proto__ key", () => {
    refused({ tags: ["ok", "x".repeat(20_001)] });
    refused(JSON.parse('{"__proto__":["x"]}'));
  });

  it("refuses nested objects, arrays of objects, NaN and Infinity", () => {
    refused({ nested: { a: 1 } });
    refused({ mixed: [{ a: 1 }] });
    refused({ nan: Number.NaN });
    refused({ inf: Number.POSITIVE_INFINITY });
    refused({ negInf: Number.NEGATIVE_INFINITY });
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
  agent(): MockAgent;
  counts: { spawn: number; prompts: unknown[] };
  dispose(): Promise<void>;
};

const ENTRY = { name: "forms", agentDefinition: { command: "mock" } } as unknown as CatalogEntry;

const CLIENT_PROFILE = {
  clientInfo: { name: "acp-partial-forms-test", version: "0.0.0-test" },
  clientCapabilities: { elicitation: { form: {}, url: {} } },
};

/** In-memory agent: prompt text drives a REAL elicitation request that stays
 * pending until the host settles it. */
async function fixture(): Promise<Fixture> {
  const auth = createRuntimeAuthorization();
  const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
  const projects = createProjectRuntimes(createProjectCatalog({ stateDir: await mkdtemp(join(tmpdir(), "acp-forms-catalog-")), log: noopLog }));
  const counts = { spawn: 0, prompts: [] as unknown[] };
  let current: MockAgent | undefined;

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
          } else if (text.includes("url-bad")) {
            void agent.elicitationCreate({
              sessionId: params.sessionId,
              mode: "url",
              message: "Open",
              url: "javascript:alert(1)",
              elicitationId: "e-url-bad",
            } as never).catch(() => {});
          } else if (text.includes("url")) {
            void agent.elicitationCreate({
              sessionId: params.sessionId,
              mode: "url",
              message: "Open",
              url: "https://example.com/path",
              elicitationId: "e-url",
            } as never).catch(() => {});
          } else if (text.includes("permission")) {
            void agent.requestPermission({
              sessionId: params.sessionId,
              toolCall: { toolCallId: "forms-tool", title: "Forms tool" },
              options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
            }).catch(() => {});
          }
          return { stopReason: "end_turn" as const };
        },
      });
      current = agent;
      const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "partial-forms-test" }), hooks), hooks);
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
    runtimeId: "partial-forms-runtime",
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
    projects, origin, cookie, ports,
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

function formCard(view: View): Extract<PendingInteractionCard, { kind: "elicitation" }> | undefined {
  return interactionsOf(view).interactions.find(
    (c): c is Extract<PendingInteractionCard, { kind: "elicitation" }> => c.kind === "elicitation" && c.mode === "form",
  );
}

function urlCard(view: View): Extract<PendingInteractionCard, { kind: "elicitation" }> | undefined {
  return interactionsOf(view).interactions.find(
    (c): c is Extract<PendingInteractionCard, { kind: "elicitation" }> => c.kind === "elicitation" && c.mode === "url",
  );
}

const startChat = (fx: Fixture): Promise<{ projectId: string; chatId: string }> => startHostChat(fx, ENTRY, "acp-forms-proj-");

async function present(fx: Fixture, projectId: string): Promise<View> {
  const view = await openView(fx);
  view.send({ command: "webview/ready", projectId });
  await settle(8);
  return view;
}

describe("standalone partial forms: connection-local values and dispatch", function () {
  this.timeout(10_000);

  it("keeps partial values on the connection that typed them and clears them on settle", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      const a = await present(fx, projectId);
      const b = await present(fx, projectId);
      await sendPrompt(fx, projectId, chatId, "form please");
      const card = formCard(a);
      assert.ok(card, "form card presented");
      assert.ok(card!.requestId !== undefined, "elicitation card carries its typed request id");
      const generation = interactionsOf(a).generation ?? 0;

      // A types into the form; the store is per ViewContext, never the projection.
      a.send({ command: "chat/partial-form", projectId, chatId, interactionId: card!.interactionId, values: { note: "typing" } });
      await settle(8);

      // An unrelated interactions change re-pushes to both connections.
      await sendPrompt(fx, projectId, chatId, "permission please");
      await settle(10);
      assert.deepEqual(interactionsOf(a).partialForms, { [card!.interactionId]: { note: "typing" } }, "A sees its own partial value");
      assert.equal(interactionsOf(b).partialForms?.[card!.interactionId], undefined, "B never sees A's value");

      // B settles the card; retention drops A's now-orphaned value on the push.
      b.send({ command: "chat/elicitation-answer", projectId, chatId, requestId: card!.requestId, generation, interactionId: card!.interactionId, action: "accept", content: { note: "from-b" } });
      await settle(10);
      assert.equal(interactionsOf(a).partialForms?.[card!.interactionId], undefined, "A's partial value is cleared after settle");
      assert.equal(interactionsOf(b).partialForms?.[card!.interactionId], undefined, "B never stored one");
      for (const view of [a, b]) {
        const settled = interactionsOf(view).settledElicitations ?? [];
        assert.equal(settled.filter(e => e.interactionId === card!.interactionId).length, 1, "both connections receive the settled audit");
      }
      a.close();
      b.close();
    } finally { await fx.dispose(); }
  });

  it("claims another tab answered only after another tab's answer, not after a cancel", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      const a = await present(fx, projectId);
      const b = await present(fx, projectId);
      const chat = fx.projects.get(projectId)!.application()!.registry.get(chatId)!.chat;
      const claims = () => a.messages.filter(m => m.t === "notice" && m.text === messageText("child.partial-invalidated")).length;
      const typeIntoNewForm = async (prompt: string) => {
        await sendPrompt(fx, projectId, chatId, prompt);
        const card = formCard(a);
        assert.ok(card, "form card presented");
        a.send({ command: "chat/partial-form", projectId, chatId, interactionId: card.interactionId, values: { note: "typing" } });
        await settle(8);
        return card;
      };

      // No tab answers: the host settles the card itself, as a turn cancel does.
      const cancelled = await typeIntoNewForm("form please");
      assert.ok(chat.resolveInteraction(cancelled.interactionId, { action: "cancel" }));
      await settle(10);
      assert.equal(formCard(a), undefined, "the cancelled card left A");
      assert.equal(claims(), 0, "a cancel is not an answer from another tab");

      const answered = await typeIntoNewForm("form again please");
      b.send({ command: "chat/elicitation-answer", projectId, chatId, requestId: answered.requestId, generation: interactionsOf(b).generation ?? 0, interactionId: answered.interactionId, action: "accept", content: { note: "from-b" } });
      await settle(10);
      assert.equal(claims(), 1, "B's committed answer is reported to A once");
      a.close();
      b.close();
    } finally { await fx.dispose(); }
  });

  it("reconnect starts a fresh ViewContext: no partial values, the pending card re-presents", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      const first = await present(fx, projectId);
      await sendPrompt(fx, projectId, chatId, "form please");
      const card = formCard(first);
      assert.ok(card);
      first.send({ command: "chat/partial-form", projectId, chatId, interactionId: card!.interactionId, values: { note: "do not leak" } });
      await settle(6);
      first.close();
      await settle(6);

      const second = await present(fx, projectId);
      const again = formCard(second);
      assert.ok(again, "pending form card re-presents on webview/ready");
      assert.deepEqual(interactionsOf(second).partialForms, {}, "a fresh connection carries no partial values");
      second.close();
    } finally { await fx.dispose(); }
  });

  it("settles an invalid or unsupported-required accept cancelled exactly once; a valid accept exactly once", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      const view = await present(fx, projectId);
      await sendPrompt(fx, projectId, chatId, "form please");
      const card = formCard(view);
      assert.ok(card);
      const generation = interactionsOf(view).generation ?? 0;
      const base = { command: "chat/elicitation-answer", projectId, chatId, requestId: card!.requestId, generation, interactionId: card!.interactionId, action: "accept" };

      // Missing required "note" — host revalidation settles cancelled once.
      view.send({ ...base, content: {} });
      await settle(10);
      assert.equal(formCard(view), undefined, "invalid accept removed the card");
      const cancelled = (interactionsOf(view).settledElicitations ?? []).filter(
        e => e.interactionId === card!.interactionId && (e.outcome === "cancel" || e.outcome === "cancelled"),
      );
      assert.equal(cancelled.length, 1, "exactly one cancelled audit record");
      // A duplicate is inert (the owner is no longer live).
      view.send({ ...base, content: { note: "late" } });
      await settle(8);
      assert.equal((interactionsOf(view).settledElicitations ?? []).filter(e => e.interactionId === card!.interactionId).length, 1, "duplicate never settles twice");

      // A fresh valid card accepts once with the rebuilt primitives.
      await sendPrompt(fx, projectId, chatId, "form again");
      const second = formCard(view);
      assert.ok(second);
      view.send({ ...base, requestId: second!.requestId, interactionId: second!.interactionId, content: { note: "valid" } });
      await settle(10);
      assert.equal(formCard(view), undefined, "valid accept removed the card");
      const accepted = (interactionsOf(view).settledElicitations ?? []).filter(e => e.interactionId === second!.interactionId && e.outcome === "accept");
      assert.equal(accepted.length, 1, "exactly one accepted audit record");
      view.close();
    } finally { await fx.dispose(); }
  });

  it("accepts a URL card only on opened; blocked/failed and forged ids leave it pending", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      const view = await present(fx, projectId);
      await sendPrompt(fx, projectId, chatId, "url please");
      const card = urlCard(view);
      assert.ok(card, "url card presented");
      const generation = interactionsOf(view).generation ?? 0;
      const base = { command: "chat/url-open-result", projectId, chatId, interactionId: card!.interactionId, generation };

      view.send({ ...base, outcome: "blocked", reason: "opener-refused" });
      await settle(6);
      assert.ok(urlCard(view), "blocked leaves the card pending");
      view.send({ ...base, outcome: "failed", reason: "opener-failed" });
      await settle(6);
      assert.ok(urlCard(view), "failed leaves the card pending");
      view.send({ ...base, interactionId: "interaction-999", outcome: "opened" });
      await settle(6);
      assert.ok(urlCard(view), "a forged interaction id is a no-op");

      view.send({ ...base, outcome: "opened" });
      await settle(10);
      assert.equal(urlCard(view), undefined, "opened accepts the card");
      const settled = (interactionsOf(view).settledElicitations ?? []).filter(e => e.interactionId === card!.interactionId && e.outcome === "accept");
      assert.equal(settled.length, 1, "exactly one accepted audit record");
      // A duplicate opened is inert.
      view.send({ ...base, outcome: "opened" });
      await settle(6);
      assert.equal((interactionsOf(view).settledElicitations ?? []).filter(e => e.interactionId === card!.interactionId).length, 1, "duplicate never settles twice");

      // A non-http(s) card URL is never accepted by an `opened` outcome.
      await sendPrompt(fx, projectId, chatId, "url-bad please");
      const bad = urlCard(view);
      assert.ok(bad, "non-http(s) url card presented");
      view.send({ ...base, interactionId: bad!.interactionId, outcome: "opened" });
      await settle(6);
      assert.ok(urlCard(view), "non-http(s) url stays pending");
      view.close();
    } finally { await fx.dispose(); }
  });
});
