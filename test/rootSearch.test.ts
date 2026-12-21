// 47-07 (NAV-06): the pure search projection. Case-insensitive substring over
// exactly title / agent display name / directory label, attention-ranked with
// a stable creation-order tiebreak, and never a mutation of the input.

import assert from "node:assert/strict";
import type { CardSummary } from "../src/agentOverview/contract.js";
import { matchesRoot, searchRoots } from "../src/agentOverview/search.js";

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
  it("matches title, agent display name and directory label case-insensitively", () => {
    const subject = card({ chatId: "a", title: "Fix the parser", agentDisplayName: "Smoke Agent", directoryLabel: "AcpGUI" });
    assert.equal(matchesRoot(subject, "FIX"), true);
    assert.equal(matchesRoot(subject, "smoke agent"), true);
    assert.equal(matchesRoot(subject, "acpgui"), true);
  });

  it("never matches detail, health, session id or the full directory path", () => {
    const subject = card({
      chatId: "a",
      title: "Untitled",
      agentDisplayName: "demo-agent",
      directoryLabel: "project",
      directoryFull: "/very/unique/full/path",
      detail: "secret-detail-token",
      health: { state: "possibly-stalled", thresholdSeconds: 300, secondsSinceProgress: 400, dismissed: false, generation: 1, turnToken: 1 },
      session: { state: "established", sessionId: "raw-session-token" },
      queued: 3,
    });
    for (const needle of ["secret-detail-token", "possibly-stalled", "raw-session-token", "unique/full", "chatId"]) {
      assert.equal(matchesRoot(subject, needle), false, needle);
    }
  });
});

describe("search: searchRoots", () => {
  it("returns all cards in their current order for an empty query", () => {
    const cards = [
      card({ chatId: "a", title: "Zeta", primary: "needs-input" }),
      card({ chatId: "b", title: "Alpha" }),
      card({ chatId: "c", title: "Beta", unread: true }),
    ];
    assert.deepEqual(searchRoots(cards, "   ").map(c => c.chatId), ["a", "b", "c"]);
  });

  it("keeps attention ranking with creation order as the stable tiebreak", () => {
    const cards = [
      card({ chatId: "other-1", title: "match one" }),
      card({ chatId: "unread-1", title: "match two", unread: true }),
      card({ chatId: "other-2", title: "match three" }),
      card({ chatId: "input-1", title: "match four", primary: "sign-in-required" }),
      card({ chatId: "unread-2", title: "match five", unread: true }),
      card({ chatId: "skipped", title: "no hit" }),
    ];
    assert.deepEqual(
      searchRoots(cards, "MATCH").map(c => c.chatId),
      ["input-1", "unread-1", "unread-2", "other-1", "other-2"],
    );
  });

  it("returns a new array and never mutates the input cards", () => {
    const cards = [
      card({ chatId: "b", title: "second" }),
      card({ chatId: "a", title: "first", primary: "needs-input" }),
    ];
    const before = cards.map(c => ({ ...c }));
    const result = searchRoots(cards, "S");
    assert.notEqual(result, cards);
    assert.deepEqual(cards, before);
    assert.deepEqual(result.map(c => c.chatId), ["a", "b"]);
    // The mounted list order is the caller's array, unchanged by search.
    assert.deepEqual(cards.map(c => c.chatId), ["b", "a"]);
  });
});
