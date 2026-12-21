// Extracted from ./attention.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 20-04 (ATTN-04/05): host-side attention machinery over Plan-01 child
// interaction records and child node state — descendant pending/unread
// summaries, next-input traversal, notification episode grouping and Open
// revalidation. Pure host-state tables: no UI, no view state, no mutation.

import assert from "node:assert/strict";
import { clearChildUnread, descendantPendingSummary, nextInputOwner, revalidateOpen, type DescendantAttention, type RootAttentionInput } from "../../src/subagents/attention.js";

const root = (over: Partial<RootAttentionInput> = {}): RootAttentionInput => ({
  chatId: "r1",
  generation: 1,
  ownPrimary: "ready",
  ownPendingRequests: 0,
  ownUnread: false,
  descendants: [],
  ...over,
});

const child = (over: Partial<DescendantAttention> = {}): DescendantAttention => ({
  childId: "c1",
  pendingRequests: 0,
  unread: false,
  ...over,
});

describe("subagents/attention next-input traversal (ATTN-05)", () => {
  const r1 = root({ chatId: "r1", ownPendingRequests: 1, descendants: [child({ childId: "c1", pendingRequests: 1 })] });
  const r2 = root({
    chatId: "r2",
    generation: 1,
    ownPrimary: "ready",
    descendants: [child({ childId: "c2", pendingRequests: 1 })],
  });

  it("traversal and revalidation depend only on host records — view hiding/dispose/recreation changes nothing", () => {
    const rec = structuredClone(root({ generation: 3, ownPendingRequests: 1, descendants: [child({ childId: "c1", pendingRequests: 1 })] }));
    const first = { owner: nextInputOwner([rec]), open: revalidateOpen(rec, 3) };
    // Simulate view lifecycle churn: the host records are unchanged, so the
    // results are byte-identical (nothing in this module reads view state).
    const churned = structuredClone(rec);
    const second = { owner: nextInputOwner([churned]), open: revalidateOpen(churned, 3) };
    assert.deepEqual(second, first);
    assert.deepEqual(first.open, { status: "open", owner: { chatId: "r1" } });
  });
});

// 21-05 (ATTN-04, T-21-03): the strict clearing table the panel/coordinator
// predicate must satisfy — the rows below pin the PURE contract on the seam
// between the coordinator's child selection and clearChildUnread.
describe("subagents/attention strict display predicate table (21-05, ATTN-04)", () => {
  it("the strict child predicate clears only a matching childId on the child flow — never the root view, never a sibling", () => {
    const input = root({
      descendants: [child({ childId: "c1", unread: true }), child({ childId: "c2", unread: true })],
    });
    // Child flow displayed for c1 only: the predicate mirrors the panel's
    // strict isDisplayed (child flow AND matching childId).
    const onChildFlow = (id: string) => id === "c1";
    assert.deepEqual(
      clearChildUnread(input, onChildFlow).map((c) => c.unread),
      [false, true],
      "the displayed child clears; the sibling keeps its unread",
    );
    // Root view displayed (no child flow): absence of a positive answer is
    // never display — nothing clears.
    const onRootFlow = () => false;
    assert.deepEqual(
      clearChildUnread(input, onRootFlow).map((c) => c.unread),
      [true, true],
      "viewing the root never clears child unread (ATTN-04)",
    );
  });
});

// 22-06 (IDLE-02, T-22-07): grouped children remain ORDINARY descendants in
// the attention records — the idle partition is display-only, so the parent
// rollup is partition-blind and each child counts exactly once.
describe("subagents/attention grouped-children partition blindness (22-06, IDLE-02)", () => {

  it("the same facts produce the identical summary whether the branches sit in a group or the main hierarchy", () => {
    const facts = [child({ childId: "c2", unread: true, pendingRequests: 1 })];
    // "Grouped" vs "main" is a DISPLAY partition — the attention input is
    // the same records either way, so the outputs are byte-identical.
    const grouped = root({ descendants: facts });
    const main = root({ descendants: [structuredClone(facts[0])] });
    assert.deepEqual(descendantPendingSummary(grouped), descendantPendingSummary(main));
    assert.deepEqual(descendantPendingSummary(grouped), {
      chatId: "r1",
      ownPrimary: "ready",
      ownPendingRequests: 0,
      ownUnread: false,
      descendantPendingRequests: 1,
      descendantUnreadChildren: 1,
      needsInput: true,
      needsInputDescendant: true,
    });
  });
});
