// Extracted from ./cancellation.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 20-03 (CANC-01..04, SUB-09, AC-11): the cancellation truth tables —
// authorization order matrix, exactly-one send, and the wire-noise-proof
// pending-flag semantics, over the production transport (chatAggregate +
// mock agent), in workState.test.ts table style.


import assert from "node:assert/strict";
import { CHILD_INTERACTION_MUTATION_PATHS, activateChildCancel, authorizeChildCancel, isChildInteractionMutationPath, type CancelFacts } from "../../src/subagents/cancellation.js";
import { settleChildRequests, type SettlePorts } from "../../src/subagents/settle.js";
import { type WorkStateView } from "../../src/subagents/workState.js";
import { makeTreeFixture, waitFor } from "../support/sessionTreeHarness.js";
import type { ChatAggregate } from "../../src/chat/chatTypes.js";
import type { ChildNode } from "../../src/subagents/childNode.js";
import { TEST_CLIENT_VERSION } from "../support/testInitialize.js";

const RUNNING: WorkStateView = { kind: "running" };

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
  it("a fresh grant + potentially-active work authorizes (happy row)", () => {
    assert.deepEqual(authorizeChildCancel(facts({})), { authorized: true });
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

  it("a refused activation never sets the flag and never sends", () => {
    const h = ports({ facts: () => facts({ cancelCapability: false }) });
    assert.deepEqual(activateChildCancel(h.ports), { kind: "refused", reason: "capability-withdrawn" });
    assert.deepEqual(h.sent, []);
    assert.equal(h.isPending(), false);
  });
});

// --- production-path rows: the real chatAggregate seam ---------------------------

const childOf = (chat: ChatAggregate, childSessionId: string): ChildNode =>
  chat.childNodes().find((c) => c.childSessionId === childSessionId)!;

describe("subagents/cancellation — ancestor cancellation no-op table (CANC-05, T-20-11)", () => {
  it("the enumerated child-interaction mutation paths exclude any ancestor-cancel path", () => {
  assert.deepEqual([...CHILD_INTERACTION_MUTATION_PATHS], ["own-lifecycle", "direct-cancel-settle", "cancelled-idle-settle", "tree-retirement"]);
    assert.equal(isChildInteractionMutationPath("ancestor-cancel"), false);
    assert.equal(isChildInteractionMutationPath("cancelled-idle-settle"), true);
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

  it("A-45: a null cancel capability is a non-grant — refusal, zero wire frames, no pending flag", async () => {
    const f = await fixtureWithRunningChild("can-e2e-a45");
    try {
      f.mock.announceSubagent("s1", "child-1", { capabilities: { cancel: null } });
      // Non-side-effecting gate first: the twin must flip before any send
      // attempt, so the poll cannot fire a cancel against the still-granted
      // base fixture (A-45's original leak mode).
      await waitFor(
        () => f.chat.subagentTree().groups[0]!.rows[0]!.cancelPermitted === false,
        "null cancel reflected in the twin",
      );
      await waitFor(() => {
        const verdict = f.chat.cancelChildWork("c1");
        return verdict.kind === "refused" && verdict.reason === "capability-withdrawn";
      }, "null cancel refused as capability-withdrawn");
      assert.deepEqual(f.mock.received.cancel, [], "zero wire frames for a non-grant");
      assert.equal(childOf(f.chat, "child-1").cancelPending(), false);
    } finally {
      await f.dispose();
    }
  });

  it("a plain-object cancel grant sends exactly one wire cancel", async () => {
    const f = await fixtureWithRunningChild("can-e2e-grant");
    try {
      assert.deepEqual(f.chat.cancelChildWork("c1"), { kind: "sent", childSessionId: "child-1" });
      await waitFor(() => f.mock.received.cancel.length === 1, "wire cancel observed");
      assert.deepEqual(f.mock.received.cancel, [{ sessionId: "child-1" }]);
      assert.equal(childOf(f.chat, "child-1").cancelPending(), true);
    } finally {
      await f.dispose();
    }
  });
});

// --- settle-once rows (CANC-04, T-20-08) -----------------------------------------

describe("subagents/cancellation — settle-once routine (CANC-04, T-20-08)", () => {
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

  it("settling is scoped to the cancelled child only — sibling/root requests untouched", () => {
    const h = ports();
    settleChildRequests(h.ports, { childId: "c1", childSessionId: "child-1" });
    assert.ok(!h.settled.some((s) => s.endsWith(":i3")), "sibling card never settled");
  });
});
