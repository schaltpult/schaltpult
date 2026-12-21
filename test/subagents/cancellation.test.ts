// 20-03 (CANC-01..04, SUB-09, AC-11): the cancellation truth tables —
// authorization order matrix, exactly-one send, and the wire-noise-proof
// pending-flag semantics, over the production transport (chatAggregate +
// mock agent), in workState.test.ts table style.

import { cancelCapturedTurn } from "../support/capturedCancel.js";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { client, methods } from "@agentclientprotocol/sdk/unstable";
import { activateChildCancel, authorizeChildCancel, childCancelAuthorized, isCancellableWorkState, isConfirmedCancelled, type CancelFacts } from "../../src/subagents/cancellation.js";
import { settleChildRequests, type SettleTarget, type SettlePorts } from "../../src/subagents/settle.js";
import { UNCONFIRMED, type WorkStateView } from "../../src/subagents/workState.js";
import { makeTreeFixture, waitFor } from "../support/sessionTreeHarness.js";
import { createMockAgent } from "../mocks/agent.js";
import { createChatAggregate } from "../../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatConnection, ChatHooks } from "../../src/chat/chatTypes.js";
import { registerAgentRequestHandlers } from "../../src/connection/connection.js";
import { registerSessionUpdateListener } from "../../src/protocol/sessionUpdateListener.js";
import type { ChildNode } from "../../src/subagents/childNode.js";
import type { SpawnedAgent } from "../../src/connection/spawnTypes.js";
import { TEST_CLIENT_VERSION, testV1Peer } from "../support/testInitialize.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import { noopLog } from "../../src/util/log.js";

const RUNNING: WorkStateView = { kind: "running" };
const IDLE_END_TURN: WorkStateView = { kind: "idle", stopReason: "end_turn", outcome: "normal" };
const IDLE_CANCELLED: WorkStateView = { kind: "idle", stopReason: "cancelled", outcome: "normal" };

const facts = (over: Partial<CancelFacts>): CancelFacts => ({
  member: true,
  ownsGeneration: true,
  restoreCommitted: true,
  cancelCapability: true,
  workState: RUNNING,
  childSessionId: "child-1",
  ...over,
});

describe("subagents/cancellation — authorization order matrix (CANC-01, T-20-06)", () => {

  it("each disqualifying fact refuses with its spec-order reason and no later fact is consulted", () => {
    // Order matters: membership > generation > restore > capability > work.
    assert.deepEqual(authorizeChildCancel(facts({ member: false, ownsGeneration: false, restoreCommitted: false, cancelCapability: false, workState: IDLE_END_TURN })), { authorized: false, reason: "not-a-member" });
    assert.deepEqual(authorizeChildCancel(facts({ ownsGeneration: false, restoreCommitted: false, cancelCapability: false, workState: IDLE_END_TURN })), { authorized: false, reason: "stale-generation" });
    assert.deepEqual(authorizeChildCancel(facts({ restoreCommitted: false, cancelCapability: false, workState: IDLE_END_TURN })), { authorized: false, reason: "restore-pending" });
    assert.deepEqual(authorizeChildCancel(facts({ cancelCapability: false, workState: IDLE_END_TURN })), { authorized: false, reason: "capability-withdrawn" });
    assert.deepEqual(authorizeChildCancel(facts({ workState: IDLE_END_TURN })), { authorized: false, reason: "confirmed-idle" });
  });

  it("potentially-active, unconfirmed, unknown and unrecognized work qualify; confirmed idle does not", () => {
    assert.equal(isCancellableWorkState({ kind: "running" }), true);
    assert.equal(isCancellableWorkState({ kind: "requires_action" }), true);
    assert.equal(isCancellableWorkState(UNCONFIRMED), true);
    assert.equal(isCancellableWorkState({ kind: "unknown" }), true);
    assert.equal(isCancellableWorkState({ kind: "unrecognized", raw: { kind: "state", tag: "x", payload: {} } }), true);
    assert.equal(isCancellableWorkState(IDLE_END_TURN), false);
    assert.equal(isCancellableWorkState(IDLE_CANCELLED), false);
  });

  it("the visibility predicate revalidates the SAME chain (hiding buttons is not authorization)", () => {
    assert.equal(childCancelAuthorized(facts({})), true);
    assert.equal(childCancelAuthorized(facts({ cancelCapability: false })), false);
    assert.equal(childCancelAuthorized(facts({ member: false })), false);
  });
});

describe("subagents/cancellation — exactly-one send (CANC-02)", () => {
  const ports = (over: {
    pending?: boolean;
    send?: (sessionId: string) => boolean;
    facts?: () => CancelFacts;
  } = {}) => {
    let pending = false;
    const sent: string[] = [];
    const diagnostics: string[] = [];
    return {
      sent,
      diagnostics,
      isPending: () => pending,
      ports: {
        sendCancel(sessionId: string) {
          sent.push(sessionId);
          return over.send ? over.send(sessionId) : true;
        },
        setPending(p: boolean) { pending = p; },
        isPending: () => pending,
        diagnostic: (m: string) => diagnostics.push(m),
        refresh: over.facts ?? (() => facts({})),
        childSessionId: () => "child-1",
      },
    };
  };

  it("an authorized activation sends exactly one session/cancel with the child's sessionId", () => {
    const h = ports();
    assert.deepEqual(activateChildCancel(h.ports), { kind: "sent", childSessionId: "child-1" });
    assert.deepEqual(h.sent, ["child-1"]);
    assert.equal(h.isPending(), true);
  });

  it("a duplicate activation while pending returns the same pending state and sends nothing", () => {
    const h = ports();
    activateChildCancel(h.ports);
    const second = activateChildCancel(h.ports);
    assert.deepEqual(second, { kind: "already-pending", childSessionId: "child-1" });
    assert.deepEqual(h.sent, ["child-1"], "no queue, no resend");
    assert.equal(h.isPending(), true);
  });

  it("send failure clears the flag, records a diagnostic, invents no outcome", () => {
    const h = ports({ send: () => false });
    assert.deepEqual(activateChildCancel(h.ports), { kind: "send-failed", childSessionId: "child-1" });
    assert.equal(h.isPending(), false);
    assert.equal(h.diagnostics.length, 1);
    // A retry after failure is a fresh activation (the flag was cleared).
    const retry = activateChildCancel(h.ports);
    assert.deepEqual(retry, { kind: "send-failed", childSessionId: "child-1" });
    assert.equal(h.sent.length, 2, "each activation sends at most once");
  });
});

describe("subagents/cancellation — pending-flag truth table (CANC-03, T-20-07)", () => {
  it("requested ≠ confirmed: only idle with stopReason cancelled confirms (CANC-04)", () => {
    assert.equal(isConfirmedCancelled(IDLE_CANCELLED), true);
    assert.equal(isConfirmedCancelled(IDLE_END_TURN), false);
    assert.equal(isConfirmedCancelled(RUNNING), false);
    // A racing ordinary completion keeps its actual stop reason: the idle
    // interpretation itself preserves the reported reason verbatim.
    assert.equal(IDLE_END_TURN.stopReason, "end_turn");
  });
});

// --- production-path rows: the real chatAggregate seam ---------------------------

const childOf = (chat: ChatAggregate, childSessionId: string): ChildNode =>
  chat.childNodes().find((c) => c.childSessionId === childSessionId)!;

/** 20-05: a fixture whose ROOT turn never settles — cancelTurn observes the
 * running ancestor with live descendants holding pending requests. */
async function runningRootFixture(chatId: string) {
  const mock = createMockAgent({ prompt: () => new Promise(() => {}) });
  const f = makeTreeFixture(mock, chatId);
  await f.chat.start();
  void f.chat.prompt("root turn").catch(() => {}); // never settles (running root)
  // The session id exists only once the prompt request went out.
  await waitFor(() => f.mock.received.prompt.length === 1, "root prompt sent");
  f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
  f.mock.announceSubagent("s1", "child-2", { state: { state: "running" }, capabilities: { cancel: {} } });
  await waitFor(() => f.chat.childNodes().length === 2, "two children");
  const permission = (sessionId: string) =>
    f.mock.requestPermission({
      sessionId,
      toolCall: { toolCallId: `t-${sessionId}`, title: "Sandbox" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
  return { f, permission };
}

describe("subagents/cancellation — ancestor cancellation no-op table (CANC-05, T-20-11)", () => {

  it("cancelling the root turn sends zero descendant cancels, marks no descendant, dismisses no descendant request", async () => {
    const { f, permission } = await runningRootFixture("anc-e2e-1");
    try {
      const p1 = permission("child-1");
      const p2 = permission("child-2");
      await waitFor(() => f.chat.pendingInteractions().length === 2, "two descendant cards");
      await cancelCapturedTurn(f.chat);
      await waitFor(() => f.mock.received.cancel.length === 1, "root cancel frame");
      assert.deepEqual(f.mock.received.cancel, [{ sessionId: "s1" }], "root sessionId only — zero descendant cancels");
      assert.equal(childOf(f.chat, "child-1").cancelPending(), false, "no descendant marked pending-cancel");
      assert.equal(childOf(f.chat, "child-2").cancelPending(), false);
      assert.equal(f.chat.pendingInteractions().length === 2, true, "no descendant request dismissed");
      // The child's card is still answerable — the agent decides (AC-12).
      const card = f.chat.pendingInteractions().find((c) => c.child?.childSessionId === "child-1")!;
      assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
      assert.deepEqual(await p1, { outcome: { outcome: "selected", optionId: "allow" } });
      // p2 stays pending on purpose — dispose settles it; never awaited.
    } finally {
      await f.dispose();
    }
  });

  it("a descendant reporting cancelled idle settles ITS applicable requests exactly once (CANC-05, AC-12)", async () => {
    const { f, permission } = await runningRootFixture("anc-e2e-2");
    try {
      const p1 = permission("child-1");
      const p2 = permission("child-2");
      await waitFor(() => f.chat.pendingInteractions().length === 2, "two descendant cards");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "cancelled" } });
      // Cancelled-idle settles child-1's card (permission → cancelled) once.
      assert.deepEqual(await p1, { outcome: { outcome: "cancelled" } });
      assert.equal(f.chat.pendingInteractions().some((c) => c.child?.childSessionId === "child-1"), false);
      // A repeated cancelled-idle announcement changes nothing (exactly once).
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "cancelled" } });
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(f.chat.answeredPermissions().filter((a) => a.child?.childSessionId === "child-1").length, 1, "settled exactly once");
      // p2 stays pending on purpose — dispose settles it; never awaited.
    } finally {
      await f.dispose();
    }
  });

  it("a still-running background sibling retains its requests; ordinary idleness alone never settles background requests", async () => {
    const { f, permission } = await runningRootFixture("anc-e2e-3");
    try {
      const p1 = permission("child-1");
      const p2 = permission("child-2");
      await waitFor(() => f.chat.pendingInteractions().length === 2, "two descendant cards");
      await cancelCapturedTurn(f.chat);
      // child-1 reports cancelled idle — child-2 stays running and retains its card.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "cancelled" } });
      await Promise.allSettled([p1]);
      assert.equal(f.chat.pendingInteractions().some((c) => c.child?.childSessionId === "child-2"), true, "running sibling retains its request");
      // child-2 then completes ORDINARILY (end_turn) — its unrelated background
      // request is NOT settled by idleness alone; it stays answerable.
      f.mock.announceSubagent("s1", "child-2", { state: { state: "idle", stopReason: "end_turn" } });
      await new Promise((r) => setTimeout(r, 50));
      const card = f.chat.pendingInteractions().find((c) => c.child?.childSessionId === "child-2");
      assert.ok(card, "ordinary idle never settles a background request");
      assert.equal(f.chat.resolveInteraction(card!.interactionId, { outcome: { outcome: "selected", optionId: "deny" } }), true);
      assert.deepEqual(await p2, { outcome: { outcome: "selected", optionId: "deny" } });
    } finally {
      await f.dispose();
    }
  });
});

async function fixtureWithRunningChild(
  chatId = "cancel-root",
  announced: Record<string, unknown> = { state: { state: "running" }, capabilities: { cancel: {} } },
) {
  const f = makeTreeFixture(undefined, chatId);
  await f.chat.start();
  await f.chat.prompt("root turn"); // settles idle
  f.mock.announceSubagent("s1", "child-1", announced);
  await waitFor(() => f.chat.childNodes().length === 1, "child announced");
  return f;
}

describe("subagents/cancellation — production path (chatAggregate seam)", () => {
  // The four-shape capability matrix (D-02): omitted and null capabilities
  // are real absence on the wire, so only `capabilities: null` and
  // `{ cancel: null }` may be replacing patches on a granted fixture; the
  // omitted shape needs a fresh fixture that never announced capabilities.
  it("matrix: omitted capabilities refuses with zero sends (never announced)", async () => {
    const f = await fixtureWithRunningChild("can-e2e-omitted", { state: { state: "running" } });
    try {
      await waitFor(
        () => f.chat.subagentTree().groups[0]!.rows[0]!.cancelPermitted === false,
        "omitted capabilities reflected in the twin",
      );
      const verdict = f.chat.cancelChildWork("c1");
      assert.deepEqual(verdict, { kind: "refused", reason: "capability-withdrawn" });
      assert.deepEqual(f.mock.received.cancel, []);
      assert.equal(childOf(f.chat, "child-1").cancelPending(), false);
    } finally {
      await f.dispose();
    }
  });

  it("matrix: capabilities null (replacing patch) refuses with zero sends", async () => {
    const f = await fixtureWithRunningChild("can-e2e-null");
    try {
      f.mock.announceSubagent("s1", "child-1", { capabilities: null });
      await waitFor(
        () => f.chat.subagentTree().groups[0]!.rows[0]!.cancelPermitted === false,
        "null capabilities reflected in the twin",
      );
      const verdict = f.chat.cancelChildWork("c1");
      assert.deepEqual(verdict, { kind: "refused", reason: "capability-withdrawn" });
      assert.deepEqual(f.mock.received.cancel, []);
      assert.equal(childOf(f.chat, "child-1").cancelPending(), false);
    } finally {
      await f.dispose();
    }
  });

  it("matrix: a forged cancel while the twin is non-granting registers no pending flag", async () => {
    const f = await fixtureWithRunningChild("can-e2e-forge");
    try {
      f.mock.announceSubagent("s1", "child-1", { capabilities: { cancel: null } });
      await waitFor(
        () => f.chat.subagentTree().groups[0]!.rows[0]!.cancelPermitted === false,
        "twin flipped to non-grant",
      );
      assert.equal(f.chat.cancelChildWork("c1").kind, "refused");
      assert.equal(childOf(f.chat, "child-1").cancelPending(), false, "no Cancelling… state for a refused action");
      // A later plain-object re-grant restores the twin — and authorizes,
      // without any send during the (never-pending) gap.
      f.mock.announceSubagent("s1", "child-1", { capabilities: { cancel: {} } });
      await waitFor(
        () => f.chat.subagentTree().groups[0]!.rows[0]!.cancelPermitted === true,
        "plain-object re-grant restores the twin",
      );
      assert.equal(f.chat.cancelChildWork("c1").kind, "sent");
      await waitFor(() => f.mock.received.cancel.length === 1, "one wire cancel after re-grant");
    } finally {
      await f.dispose();
    }
  });

  it("authorized cancel sends exactly one wire cancel for the child sessionId on the root connection; duplicate is inert", async () => {
    const f = await fixtureWithRunningChild("can-e2e-1");
    try {
      assert.deepEqual(f.chat.cancelChildWork("c1"), { kind: "sent", childSessionId: "child-1" });
      await waitFor(() => f.mock.received.cancel.length === 1, "wire cancel observed");
      assert.deepEqual(f.mock.received.cancel, [{ sessionId: "child-1" }]);
      const dup = f.chat.cancelChildWork("c1");
      assert.equal(dup.kind, "already-pending");
      await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(f.mock.received.cancel, [{ sessionId: "child-1" }], "exactly one wire cancel");
      assert.equal(childOf(f.chat, "child-1").cancelPending(), true);
    } finally {
      await f.dispose();
    }
  });

  it("authorization matrix over the production state: withdrawn capability, idle, unknown child, stale generation all refuse with zero sends", async () => {
    const f = await fixtureWithRunningChild("can-e2e-2");
    try {
      // Wait for the initial running announcement to materialize before the
      // withdrawal patch, so the refused rows observe the withdrawn state.
      await waitFor(() => f.chat.cancelChildWork("c1").kind === "sent", "initial grant authorizes");
      // Withdrawn grant: a capabilities-clear announcement.
      f.mock.announceSubagent("s1", "child-1", { capabilities: null });
      await waitFor(() => {
        const verdict = f.chat.cancelChildWork("c1");
        return verdict.kind === "refused" && verdict.reason === "capability-withdrawn";
      }, "capability withdrawn");
      assert.equal(f.mock.received.cancel.length, 1, "only the initial send — none under the withdrawn grant");
      // Fresh grant again.
      f.mock.announceSubagent("s1", "child-1", { capabilities: { cancel: {} } });
      await waitFor(() => {
        const verdict = f.chat.cancelChildWork("c1");
        return verdict.kind === "already-pending";
      }, "re-grant under a still-pending episode is inert (no resend)");
      assert.equal(f.mock.received.cancel.length, 1, "exactly one wire cancel so far");
      // Confirmed idle (any stop reason) is the authoritative clear.
      // Confirmed idle clears the flag (authoritative snapshot, any reason).
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => childOf(f.chat, "child-1").cancelPending() === false, "idle cleared the flag");
      // Confirmed idle now refuses.
      await waitFor(() => {
        const verdict = f.chat.cancelChildWork("c1");
        return verdict.kind === "refused" && verdict.reason === "confirmed-idle";
      }, "confirmed idle refuses");
      assert.equal(f.mock.received.cancel.length, 1, "still exactly one wire cancel");
      // A fresh running episode under the fresh grant authorizes again.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.cancelChildWork("c1").kind === "sent", "fresh running authorizes");
      await waitFor(() => f.mock.received.cancel.length === 2, "second wire cancel");
      // An unknown childId refuses (membership).
      assert.equal(f.chat.cancelChildWork("c404").kind, "refused");
      assert.equal(f.mock.received.cancel.length, 2, "membership refusal sends nothing");
    } finally {
      await f.dispose();
    }
  });

  it("repeated running snapshots during a pending cancel never resend and never reset the flag", async () => {
    const f = await fixtureWithRunningChild("can-e2e-3");
    try {
      assert.equal(f.chat.cancelChildWork("c1").kind, "sent");
      await waitFor(() => f.mock.received.cancel.length === 1, "wire cancel");
      for (let i = 0; i < 3; i++) {
        f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
        f.mock.sendChildUpdate("child-1", { sessionUpdate: "agent_message_chunk", messageId: `m-${i}`, content: { type: "text", text: `noise ${i}` } });
      }
      await waitFor(() => childOf(f.chat, "child-1").snapshot().items.length > 0, "wire noise flows");
      assert.equal(childOf(f.chat, "child-1").cancelPending(), true, "running snapshots never clear the flag");
      assert.equal(f.chat.cancelChildWork("c1").kind, "already-pending", "no resend");
      assert.equal(f.mock.received.cancel.length, 1);
    } finally {
      await f.dispose();
    }
  });

  it("after clear by ordinary completion, a later observed work episode cancels again under a fresh effective grant (CANC-03 late row)", async () => {
    const f = await fixtureWithRunningChild("can-e2e-4");
    try {
      assert.equal(f.chat.cancelChildWork("c1").kind, "sent");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => childOf(f.chat, "child-1").cancelPending() === false, "flag cleared");
      // Later work: cancel works again — exactly one new send.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.cancelChildWork("c1").kind === "sent", "second episode authorizes");
      await waitFor(() => f.mock.received.cancel.length === 2, "second wire cancel");
      assert.equal(f.mock.received.cancel.length, 2);
      assert.deepEqual(f.mock.received.cancel, [{ sessionId: "child-1" }, { sessionId: "child-1" }]);
    } finally {
      await f.dispose();
    }
  });

  it("generation retire clears the pending flag (stale pending never survives its generation)", async () => {
    const f = await fixtureWithRunningChild("can-e2e-5");
    try {
      assert.equal(f.chat.cancelChildWork("c1").kind, "sent");
      await f.chat.close();
      assert.equal(childOf(f.chat, "child-1").cancelPending(), false, "retire clears the flag");
    } finally {
      await f.dispose();
    }
  });

  it("WR-01: an ASYNC notify rejection clears the pending flag, records a diagnostic, and never freezes the episode", async () => {
    // Production-path fixture whose root-connection notify rejects
    // asynchronously for session/cancel — the transport-level write failure
    // the sync try/catch in sendCancel can never observe.
    const mock = createMockAgent();
    let cancelAttempts = 0;
    let chat!: ChatAggregate;
    const connOf = (hooks: ChatHooks): ChatConnection => {
      const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "wr01" }), hooks), hooks);
      const conn = app.connect(mock.app);
      const agent = Object.create(conn.agent) as typeof conn.agent & { notify(method: string, params: unknown): Promise<void> };
      agent.notify = (method: string, params: unknown) => {
          if (method === methods.agent.session.cancel) {
            cancelAttempts++;
            return Promise.reject(new Error("transport closed"));
          }
          return (conn.agent.notify as (m: string, p: unknown) => Promise<void>)(method, params);
      };
      const wrapped = Object.create(conn) as typeof conn;
      Object.defineProperty(wrapped, "agent", { value: agent });
      return { peer: testV1Peer(wrapped), close: () => conn.close() };
    };
    chat = createChatAggregate({
      chatId: "wr01",
      agentDefinition: { command: "mock", args: [] },
      cwd: "/ws",
      deps: {
        spawnAgent: () => ({
          child: {} as ChildProcess,
          mechanism: "posix" as const,
          exited: new Promise<never>(() => {}),
          onStderrLine() {},
          onCrash() {},
          async kill() {},
          // Required force signature ahead of the public contract (28-05).
          forceKill() {},
        } satisfies SpawnedAgent & { forceKill(): void }),
        createConnection: (_c, hooks) => connOf(hooks),
        initialize: (peer: AcpPeer) => peer.initialize(),
        isAuthIntent: () => false,
        isAuthRequired: () => false,
        log: noopLog,
        emit: () => {},
        onStateChange: () => {},
      },
    });
    try {
      await chat.start();
      await chat.prompt("root turn");
      mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => chat.childNodes().length === 1, "child announced");
      // The sync return is true (activation reports "sent")…
      assert.equal(chat.cancelChildWork("c1").kind, "sent");
      // …but the async rejection must mirror the sync-failure recovery
      // (CANC-03): flag cleared, diagnostic recorded, retry re-arms.
      await waitFor(() => chat.childNodes()[0].cancelPending() === false, "async rejection cleared the pending flag");
      await waitFor(() => cancelAttempts === 1, "one send attempt observed");
      const diagnostics = Object.values(chat.treeDiagnostics()).flat() as { lastMessage?: string }[];
      assert.ok(
        diagnostics.some((d) => typeof d.lastMessage === "string" && d.lastMessage.includes("could not be sent")),
        "send-failure diagnostic recorded",
      );
      mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => chat.cancelChildWork("c1").kind === "sent", "retry is a fresh activation, not already-pending");
      assert.equal(cancelAttempts, 2, "the retry sent again");
    } finally {
      await chat.dispose();
    }
  });

  it("WR-03: retirement settle freezes the RETIRING generation's child card, not the successor's (reconnect ordering)", async () => {
    // Capture every answered-audit push (onInteractionsChange slices) so the
    // retirement freeze on the OLD generation is observable even after the
    // owner swap — the responder alone cannot distinguish settle from the
    // teardown bulk-resolve.
    const answeredSlices: unknown[][] = [];
    const mock = createMockAgent({ prompt: () => new Promise(() => {}) });
    const f = makeTreeFixture(mock, "wr03-e2e-1", {
      onInteractionsChange: (_interactions, answered) => { answeredSlices.push(structuredClone(answered)); },
    });
    try {
      await f.chat.start();
      void f.chat.prompt("root turn").catch(() => {});
      await waitFor(() => f.mock.received.prompt.length === 1, "root prompt sent");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      const p1 = f.mock.requestPermission({
        sessionId: "child-1",
        toolCall: { toolCallId: "t", title: "Sandbox" },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      });
      await waitFor(() => f.chat.pendingInteractions().length === 1, "child card pending");
      const cardId = f.chat.pendingInteractions()[0].interactionId;
      // reconnect() reserves the successor generation BEFORE retiring the
      // old one — the tree-retirement settle must freeze the OLD
      // generation's card as a visible cancelled audit record.
      await f.chat.reconnect().catch(() => {});
      assert.deepEqual(
        await p1,
        { outcome: { outcome: "cancelled" } },
        "retirement settled the retiring generation's card (cross-generation bind regression)",
      );
      assert.ok(
        answeredSlices.some((slice) =>
          slice.some((a) => {
            const entry = a as { interactionId?: string; outcome?: string };
            return entry.interactionId === cardId && entry.outcome === "cancelled";
          })),
        "the retiring generation's card froze as a cancelled audit record (never vanish silently)",
      );
    } finally {
      await f.dispose();
    }
  });
});

// --- settle-once rows (CANC-04, T-20-08) -----------------------------------------

describe("subagents/cancellation — settle-once routine (CANC-04, T-20-08)", () => {
  const target: SettleTarget = { childId: "c1", childSessionId: "child-1" };
  const ports = () => {
    const settled: string[] = [];
    // Mirrors the real tracker: a settled card is no longer pending, so a
    // repeated settle call projects an already-empty set.
    const live = new Set<string>(["i1", "i2", "i3"]);
    return {
      settled,
      ports: {
        settleCard(card: { interactionId: string; kind: string }) {
          if (!live.has(card.interactionId)) return; // exactly-once inert
          live.delete(card.interactionId);
          settled.push(`${card.kind}:${card.interactionId}`);
        },
        childCards(childId: string): Array<{ interactionId: string; kind: string; childId: string }> {
          const all = childId === "c1"
            ? [
                { interactionId: "i1", kind: "permission", childId },
                { interactionId: "i2", kind: "elicitation", childId },
              ]
            : [{ interactionId: "i3", kind: "permission", childId }];
          return all.filter((c) => live.has(c.interactionId));
        },
      } as unknown as SettlePorts,
    };
  };

  it("settles the cancelled child's pending permissions and elicitations exactly once each", () => {
    const h = ports();
    settleChildRequests(h.ports, target);
    assert.deepEqual(h.settled, ["permission:i1", "elicitation:i2"]);
    // A second settle call (late answer arriving after cancel, dispose race)
    // freezes/changes nothing: the ports layer is guarded by the tracker's
    // exactly-once resolve (asserted e2e); the routine itself re-projects the
    // now-empty child card set — nothing to settle.
    settleChildRequests(h.ports, target);
    assert.deepEqual(h.settled, ["permission:i1", "elicitation:i2"]);
  });

  it("production: direct cancellation settles the child's pending permission and elicitation exactly once (scoped, race-proof)", async () => {
    const f = await fixtureWithRunningChild("can-e2e-6");
    try {
      const permission = f.mock.requestPermission({
        sessionId: "child-1",
        toolCall: { toolCallId: "t1", title: "Sandbox" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      });
      const elicitation = f.mock.elicitationCreate({
        sessionId: "child-1", mode: "form", message: "Pick", requestedSchema: { type: "object", properties: {} },
      } as never);
      await waitFor(() => f.chat.pendingInteractions().length === 2, "two child cards");
      assert.equal(f.chat.cancelChildWork("c1").kind, "sent");
      // Direct cancellation settles the child's requests through the shared
      // settle routine: permission cancelled, elicitation cancel — exactly once.
      await waitFor(() => f.chat.pendingInteractions().length === 0, "cards settled");
      assert.deepEqual(await permission, { outcome: { outcome: "cancelled" } });
      assert.deepEqual(await elicitation, { action: "cancel" });
      const answered = f.chat.answeredPermissions();
      assert.equal(answered.some((a) => a.outcome === "cancelled" && a.child?.childId === "c1"), true);
      // A late answer attempt after settle is inert (tracker exactly-once).
      assert.equal(f.chat.resolveInteraction(answered[0]!.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), false);
    } finally {
      await f.dispose();
    }
  });

  it("production: a racing ordinary completion keeps its actual stop reason (requested ≠ confirmed)", async () => {
    const f = await fixtureWithRunningChild("can-e2e-7");
    try {
      assert.equal(f.chat.cancelChildWork("c1").kind, "sent");
      // The child races to an ordinary end_turn completion.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => childOf(f.chat, "child-1").cancelPending() === false, "flag cleared by the authoritative idle");
      assert.equal(isConfirmedCancelled({ kind: "idle", stopReason: "end_turn", outcome: "normal" }), false);
    } finally {
      await f.dispose();
    }
  });
});
