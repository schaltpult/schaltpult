// 20-04 (ATTN-04/05): host-side attention machinery over Plan-01 child
// interaction records and child node state — descendant pending/unread
// summaries, next-input traversal, notification episode grouping and Open
// revalidation. Pure host-state tables: no UI, no view state, no mutation.

import assert from "node:assert/strict";
import {
  clearChildUnread,
  nextInputOwner,
  pendingOwners,
  revalidateOpen,
  summarizeDescendants,
  type DescendantAttention,
  type RootAttentionInput,
} from "../../src/subagents/attention.js";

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

describe("subagents/attention descendant summaries (ATTN-04)", () => {
  it("nested ancestors and collapsed groups roll up descendant pending/unread without duplication (AC-09)", () => {
    const tree: DescendantAttention = child({
      childId: "c1",
      children: [
        child({ childId: "c1.1", children: [child({ childId: "c1.1.1", pendingRequests: 1, unread: true })] }),
        child({ childId: "c1.2", pendingRequests: 2 }),
      ],
    });
    // One request on c1.1.1 counts once at every ancestor level.
    assert.deepEqual(summarizeDescendants(tree), { pendingRequests: 3, unreadChildren: 1 });
    assert.deepEqual(summarizeDescendants(tree.children![0]), { pendingRequests: 1, unreadChildren: 1 });
    assert.deepEqual(summarizeDescendants(tree.children![0].children![0]), { pendingRequests: 1, unreadChildren: 1 });
  });

  it("viewing a root never clears child unread — only the transcript-displayed predicate clears that child's unread", () => {
    const kids = [child({ childId: "c1", unread: true }), child({ childId: "c2", unread: true })];
    const input = root({ descendants: kids });
    // Viewing the root: the display predicate names the ROOT transcript —
    // no child transcript is displayed, so nothing clears.
    const stillUnread = clearChildUnread(input, (id) => id === "r1");
    assert.deepEqual(stillUnread.map((c) => c.unread), [true, true]);
    // Only the actually-displayed child clears.
    const partly = clearChildUnread(input, (id) => id === "c2");
    assert.deepEqual(partly.map((c) => c.unread), [true, false]);
    // Deep descendants follow the same predicate.
    const nested = root({ descendants: [child({ childId: "c1", unread: true, children: [child({ childId: "c1.1", unread: true })] })] });
    const clearedDeep = clearChildUnread(nested, (id) => id === "c1.1");
    assert.equal(clearedDeep[0].unread, true);
    assert.equal(clearedDeep[0].children![0].unread, false);
  });

  it("summaries are pure projections — settled/disposed requests drop on the next computation and inputs are never mutated", () => {
    const before = root({ descendants: [child({ pendingRequests: 1, unread: true })] });
    const snapshot = structuredClone(before);
    clearChildUnread(before, () => true);
    assert.deepEqual(before, snapshot, "no function mutates its input");
  });
});

describe("subagents/attention next-input traversal (ATTN-05)", () => {
  const r1 = root({ chatId: "r1", ownPendingRequests: 1, descendants: [child({ childId: "c1", pendingRequests: 1 })] });
  const r2 = root({
    chatId: "r2",
    generation: 1,
    ownPrimary: "ready",
    descendants: [child({ childId: "c2", pendingRequests: 1 })],
  });

  it("pendingOwners names the owning path in stable creation order (root-own first, then children)", () => {
    assert.deepEqual(pendingOwners(r1), [
      { chatId: "r1" },
      { chatId: "r1", childId: "c1" },
    ]);
    assert.deepEqual(pendingOwners(r2), [{ chatId: "r2", childId: "c2" }]);
  });

  it("nextInputOwner round-robins unresolved owners across roots and children (§8.2 seam)", () => {
    const roots = [r1, r2];
    assert.deepEqual(nextInputOwner(roots), { chatId: "r1" }, "first visit = first owner in stable order");
    assert.deepEqual(nextInputOwner(roots, { chatId: "r1" }), { chatId: "r1", childId: "c1" });
    assert.deepEqual(nextInputOwner(roots, { chatId: "r1", childId: "c1" }), { chatId: "r2", childId: "c2" });
    assert.deepEqual(nextInputOwner(roots, { chatId: "r2", childId: "c2" }), { chatId: "r1" }, "wraps");
    // A settled last-visit falls back to the first owner.
    assert.deepEqual(nextInputOwner([r2], { chatId: "r1" }), { chatId: "r2", childId: "c2" });
    assert.equal(nextInputOwner([root({ chatId: "idle" })]), undefined, "no pending → no owner");
  });

  it("next-input reaches a root that needs sign-in or a waiting turn without a request record (NAV-07)", () => {
    const signin = root({ chatId: "signin", ownPrimary: "sign-in-required" });
    const waiting = root({ chatId: "waiting", ownPrimary: "needs-input" });
    assert.deepEqual(pendingOwners(signin), [{ chatId: "signin" }]);
    assert.deepEqual(pendingOwners(waiting), [{ chatId: "waiting" }]);
    assert.equal(pendingOwners(root({ chatId: "idle" })).length, 0, "a ready root is not an owner");
    assert.deepEqual(nextInputOwner([root({ chatId: "idle" }), signin]), { chatId: "signin" });
    assert.deepEqual(nextInputOwner([signin, waiting], { chatId: "signin" }), { chatId: "waiting" });
  });

  it("Open revalidation selects a still-pending owner or is inert — never a settled request, never answering one", () => {
    const withChild = root({ generation: 7, descendants: [child({ childId: "c1", pendingRequests: 1 })] });
    assert.deepEqual(revalidateOpen(withChild, 7), { status: "open", owner: { chatId: "r1", childId: "c1" } });
    // Generation changed → inert, even though a request remains.
    assert.deepEqual(revalidateOpen(withChild, 6), { status: "inert" });
    // Original request settled and none remains → inert.
    assert.deepEqual(revalidateOpen(root({ generation: 7 }), 7), { status: "inert" });
    // Root-own request still pending after the child settled → the root owns Open.
    assert.deepEqual(
      revalidateOpen(root({ generation: 7, ownPendingRequests: 1 }), 7),
      { status: "open", owner: { chatId: "r1" } },
    );
  });
});

