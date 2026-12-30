// 40-12-02: the no-tab vs unpresentable settlement oracle. Real channel over
// real HTTP/WS against a real ProjectRuntime with an in-memory SDK pair (no
// child processes — nothing can hold mocha open). Proves: request ownership
// lives at the runtime/chat, not the channel; all-tab absence keeps a
// permission pending and answerable; a fresh authorized connection retrieves
// it without automatic cancellation, RPC replay or a duplicate process; typed
// request ids never alias; unknown-mode elicitation input settles explicitly
// exactly once with an audit, while a supported root form stays pending and is
// answerable through the authority.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { client, methods, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { createViewChannel } from "../src/server/channel.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import type { ProjectRuntimes } from "../src/server/projects.js";
import type { ActivationPorts } from "../src/server/projectTypes.js";
import { createStandalonePorts, settleUnsupportedBrowserElicitations } from "../src/server/standalonePorts.js";
import type { HostAggregateDeps } from "../src/application/chatService.js";
import { createMockAgent, type MockAgent } from "./mocks/agent.js";
import { openView, type View } from "./support/openView.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import { settleTicks } from "./support/ticks.js";
import { registerAgentRequestHandlers } from "../src/connection/connection.js";
import { registerSessionUpdateListener } from "../src/protocol/sessionUpdateListener.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import type { HostMessage, PendingInteractionCard } from "../src/wire/protocol.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { sendPrompt, startChat as startHostChat } from "./support/hostChat.js";
import { mockSpawnedAgent, catalogEntry } from "./support/agentFixtures.js";
import { noopLog } from "../src/util/log.js";
import { newProjectRuntimes } from "./support/projectRuntimeFixture.js";


type PermissionOutcome = { outcome: { outcome: string; optionId?: string } };

type Fixture = {
  projects: ProjectRuntimes;
  origin: string;
  cookie: string;
  ports: ActivationPorts;
  agent(): MockAgent;
  permissionAnswers(): Promise<PermissionOutcome>[];
  counts: { spawn: number; prompts: unknown[] };
  cleanup: Array<() => Promise<void>>;
  dispose(): Promise<void>;
};

const ENTRY = catalogEntry("reach");

/** The promise's value, or "pending" after `ms` — a bounded negative-proof race. */
function pendingWithin<T>(promise: Promise<T>, ms: number): Promise<T | "pending"> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"pending">(resolve => { timer = setTimeout(() => resolve("pending"), ms); });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/** In-memory agent host deps: a "permission" prompt issues a REAL held
 * session/request_permission; spawn/prompt counts are the replay oracle. */
async function fixture(): Promise<Fixture> {
  const auth = createRuntimeAuthorization();
  const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
  const cleanup: Array<() => Promise<void>> = [];
  const runtimeFixture = await newProjectRuntimes({ log: noopLog });
  const projects = runtimeFixture.projects;
  const counts = { spawn: 0, prompts: [] as unknown[] };
  const permissionAnswers: Promise<PermissionOutcome>[] = [];
  let current: MockAgent | undefined;

  const basePorts = createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" });
  const profile = basePorts.browserClientProfile();
  const createHostDeps = (): HostAggregateDeps => ({
    spawnAgent: (() => {
      counts.spawn++;
      return mockSpawnedAgent();
    }),
    createConnection: (_child: unknown, hooks: Parameters<typeof registerAgentRequestHandlers>[1]) => {
      const agent = createMockAgent({
        prompt: async params => {
          counts.prompts.push(params);
          const text = params.prompt.filter((b): b is { type: "text"; text: string } => b.type === "text").map(b => b.text).join(" ");
          if (text.includes("permission")) {
            const answer = agent.requestPermission({
              sessionId: params.sessionId,
              toolCall: { toolCallId: "reach-tool", title: "Reach tool" },
              options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
            });
            permissionAnswers.push(answer);
            await answer.catch(() => {});
          }
          return { stopReason: "end_turn" as const };
        },
      });
      current = agent;
      const settled = settleUnsupportedBrowserElicitations(hooks as never, noopLog);
      const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "reachability-test" }), settled), settled);
      const conn: ClientConnection = app.connect(agent.app);
      return testV1Connection(conn, profile);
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
    runtimeId: "reachability-runtime",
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
    permissionAnswers: () => [...permissionAnswers],
    counts,
    cleanup,
    dispose: async () => {
      channel.dispose();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      for (const dispose of cleanup.splice(0).reverse()) await dispose();
      await runtimeFixture.dispose();
    },
  };
}

function interactionsOf(view: View): Extract<HostMessage, { t: "interactions" }> {
  const message = view.messages.filter((m): m is Extract<HostMessage, { t: "interactions" }> => m.t === "interactions").at(-1);
  if (!message) throw new Error("no interactions message");
  return message;
}

function pendingPermission(view: View): Extract<PendingInteractionCard, { kind: "permission" }> | undefined {
  return interactionsOf(view).interactions.find((c): c is Extract<PendingInteractionCard, { kind: "permission" }> => c.kind === "permission");
}

function pendingElicitation(view: View, mode?: string): Extract<PendingInteractionCard, { kind: "elicitation" }> | undefined {
  return interactionsOf(view).interactions.find(
    (c): c is Extract<PendingInteractionCard, { kind: "elicitation" }> => c.kind === "elicitation" && (mode === undefined || c.mode === mode),
  );
}

const startChat = async (fx: Fixture): Promise<{ projectId: string; chatId: string }> => {
  const chat = await startHostChat(fx, ENTRY, "acp-reach-proj-");
  fx.cleanup.push(chat.dispose);
  return chat;
};

describe("request reachability (40-12)", () => {
  it("keeps a permission pending with zero connected tabs, then a fresh authorized view retrieves and answers it exactly once", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      // drive one real prompt through the service — NO view has EVER connected
      await sendPrompt(fx, projectId, chatId, "permission please");
      assert.equal(fx.counts.spawn, 1);
      assert.equal(fx.counts.prompts.length, 1);
      assert.equal(fx.permissionAnswers().length, 1);

      // a fresh authorized view retrieves the pending root request
      const view = await openView(fx);
      view.send({ command: "webview/ready", projectId });
      await settleTicks(8);
      const card = pendingPermission(view);
      assert.ok(card, "pending permission card present after all-tab absence");
      assert.equal(card.title, "Reach tool");
      assert.deepEqual(card.options.map(o => o.optionId), ["allow"]);
      assert.ok(card.requestId !== undefined, "typed requestId rides the card");
      const requestId = card.requestId;
      const generation = interactionsOf(view).generation ?? 0;

      // a STRING-coerced id is a foreign owner: settles nothing
      view.send({ command: "chat/permission-answer", projectId, chatId, requestId: String(requestId), generation, interactionId: card.interactionId, optionId: "allow" });
      await settleTicks(6);
      assert.ok(pendingPermission(view) !== undefined, "string-coerced request id did not settle the request");
      const stillPending = await pendingWithin(fx.permissionAnswers()[0], 300);
      assert.equal(stillPending, "pending");

      // the exact typed id settles exactly once
      view.send({ command: "chat/permission-answer", projectId, chatId, requestId, generation, interactionId: card.interactionId, optionId: "allow" });
      const answered = await fx.permissionAnswers()[0];
      assert.equal(answered.outcome.outcome, "selected");
      await settleTicks(6);
      assert.equal(pendingPermission(view), undefined, "card settled");
      // no RPC replay, no duplicate process, no automatic cancellation
      assert.equal(fx.counts.prompts.length, 1);
      assert.equal(fx.counts.spawn, 1);

      // a duplicate typed answer settles nothing further (authority refuses)
      view.send({ command: "chat/permission-answer", projectId, chatId, requestId, generation, interactionId: card.interactionId, optionId: "allow" });
      await settleTicks(6);
      assert.equal(interactionsOf(view).settled?.filter(s => s.chosenOptionId === "allow").length, 1, "exactly one frozen audit record");
      view.close();
    } finally { await fx.dispose(); }
  });

  it("settles unknown-mode elicitation input explicitly, exactly once, with a cancelled audit", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      await sendPrompt(fx, projectId, chatId, "hello"); // creates the lazy session (s1)
      const view = await openView(fx);
      view.send({ command: "webview/ready", projectId });
      await settleTicks(8);
      // an unknown mode is not constructable in any support state
      const gate = fx.agent().elicitationCreate({ sessionId: "s1", mode: "other", message: "Unsupported?" } as never);
      await settleTicks(12);
      const interactions = interactionsOf(view);
      assert.equal((interactions.interactions ?? []).length, 0, "no unsupported card stays pending");
      const cancelled = (interactions.settledElicitations ?? []).filter(e => e.outcome === "cancelled");
      assert.equal(cancelled.length, 1, "frozen cancelled audit card");
      const answer = await pendingWithin(gate, 500);
      assert.deepEqual(answer, { action: "cancel" }, "agent got the explicit settlement, never a hang");
      view.close();
    } finally { await fx.dispose(); }
  });

  it("keeps a root form pending, answers it through the authority, and settles exactly once", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      await sendPrompt(fx, projectId, chatId, "hello"); // creates the lazy session (s1)
      const view = await openView(fx);
      view.send({ command: "webview/ready", projectId });
      await settleTicks(8);
      const gate = fx.agent().elicitationCreate({
        sessionId: "s1",
        mode: "form",
        message: "Supported",
        requestedSchema: { type: "object", properties: { note: { type: "string", title: "Note" } }, required: ["note"] },
      } as never);
      await settleTicks(12);
      const card = pendingElicitation(view, "form");
      assert.ok(card, "a supported root form stays pending as a card");
      assert.ok(card.requestId !== undefined, "the card echoes its typed request id");
      const generation = interactionsOf(view).generation ?? 0;

      view.send({
        command: "chat/elicitation-answer",
        projectId,
        chatId,
        requestId: card.requestId,
        generation,
        interactionId: card.interactionId,
        action: "accept",
        content: { note: "hello" },
      });
      assert.deepEqual(await gate, { action: "accept", content: { note: "hello" } });
      await settleTicks(6);
      assert.equal(pendingElicitation(view, "form"), undefined, "the accepted card settled");
      const settled = (interactionsOf(view).settledElicitations ?? []).filter(e => e.interactionId === card.interactionId);
      assert.equal(settled.length, 1, "exactly one frozen audit record");
      assert.equal(settled[0].outcome, "accept");

      // A duplicate answer settles nothing further (authority refuses).
      view.send({
        command: "chat/elicitation-answer",
        projectId,
        chatId,
        requestId: card.requestId,
        generation,
        interactionId: card.interactionId,
        action: "accept",
        content: { note: "again" },
      });
      await settleTicks(6);
      assert.equal((interactionsOf(view).settledElicitations ?? []).filter(e => e.interactionId === card.interactionId).length, 1, "exactly one settlement");
      assert.equal(fx.counts.prompts.length, 1, "no RPC replay");
      view.close();
    } finally { await fx.dispose(); }
  });
});
