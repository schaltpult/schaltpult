// Extracted from ./childSearch.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 56-05 (SUB-14, AC-05/AC-06): the child-aware Find projection. Root hits keep
// the shipped title/agent/directory matching, attention ranking and order;
// child hits follow and match a row's title, description or any ancestor title.
// Idle-group rows are never hits; a collapsed or grouped row still matches,
// because search runs over the delivered snapshot and never re-opens anything.
import assert from "node:assert/strict";
import type { CardSummary } from "../src/agentOverview/contract.js";
import { searchOverview, searchRoots } from "../src/agentOverview/search.js";

function card(overrides: Partial<CardSummary> & { chatId: string } = { chatId: "root-1" }): CardSummary {
  return {
    title: "Conversation",
    agentDisplayName: "smoke",
    agentKey: "smoke",
    directoryLabel: "project",
    directoryFull: "/work/project",
    primary: "ready",
    unread: false,
    draft: false,
    permittedActions: [],
    ...overrides,
  };
}

describe("search: searchOverview root hits", () => {

  it("returns root hits exactly as searchRoots does, in the same order", () => {
    const cards = [
      card({ chatId: "a", title: "Match one", unread: true }),
      card({ chatId: "b", title: "no hit" }),
      card({ chatId: "c", title: "Match two", primary: "needs-input" }),
    ];
    const roots = searchOverview(cards, "match").filter(hit => hit.kind === "root").map(hit => hit.card.chatId);
    assert.deepEqual(roots, searchRoots(cards, "match").map(c => c.chatId));
  });
});
