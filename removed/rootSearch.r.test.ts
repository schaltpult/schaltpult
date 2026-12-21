// Extracted from ./rootSearch.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 47-07 (NAV-06): the pure search projection. Case-insensitive substring over
// exactly title / agent display name / directory label, attention-ranked with
// a stable creation-order tiebreak, and never a mutation of the input.

import assert from "node:assert/strict";
import type { CardSummary } from "../src/agentOverview/contract.js";
import { matchesRoot, matchSummary, searchRoots } from "../src/agentOverview/search.js";

function card(overrides: Partial<CardSummary> & { chatId: string }): CardSummary {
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

describe("search: matchesRoot", () => {

  it("trims the query before matching", () => {
    const subject = card({ chatId: "a", title: "Fix the parser" });
    assert.equal(matchesRoot(subject, "  parser  "), true);
    assert.equal(matchesRoot(subject, "   "), true);
  });

  it("treats an empty query as a match", () => {
    assert.equal(matchesRoot(card({ chatId: "a" }), ""), true);
  });
});

describe("search: searchRoots", () => {

  it("filters by each searchable field independently", () => {
    const cards = [
      card({ chatId: "by-title", title: "Deploy notes" }),
      card({ chatId: "by-agent", agentDisplayName: "DeployBot" }),
      card({ chatId: "by-dir", directoryLabel: "deploy-lab" }),
      card({ chatId: "none", title: "Other", agentDisplayName: "nobs", directoryLabel: "work" }),
    ];
    assert.deepEqual(searchRoots(cards, "deploy").map(c => c.chatId), ["by-title", "by-agent", "by-dir"]);
  });
});

describe("search: matchSummary", () => {
  it("uses singular and plural UI-SPEC copy", () => {
    assert.equal(matchSummary(1), "1 conversation matches");
    assert.equal(matchSummary(3), "3 conversations match");
  });
});
