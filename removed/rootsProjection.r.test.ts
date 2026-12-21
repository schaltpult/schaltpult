// Extracted from ./rootsProjection.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 47-04 (NAV-02/NAV-07/NAV-09): the pure roots projection — title precedence,
// truthful counts, stable order and the successor/attention helpers.

import assert from "node:assert/strict";
import { buildRootSnapshot, type RootFacts } from "../src/agentOverview/rootsProjection.js";
import { provisionalBinding } from "../src/connection/sessionBinding.js";

function root(overrides: Partial<RootFacts> = {}): RootFacts {
  return {
    chatId: "chat-1",
    agentName: "nobs",
    agentDisplayName: "Nobs",
    cwd: "/work/one",
    lifecycle: { phase: "ready" } as RootFacts["lifecycle"],
    turn: { phase: "idle" } as RootFacts["turn"],
    binding: provisionalBinding(),
    creatingSession: false,
    stopping: false,
    pendingRequests: [],
    ordinal: 1,
    unread: false,
    hasDraft: false,
    queued: 0,
    ...overrides,
  };
}

const none = { t: "none" } as const;

describe("rootsProjection (47-04)", () => {

  it("omits the carrier entirely when no request is unsettled", () => {
    const snapshot = buildRootSnapshot({
      roots: [
        root({ chatId: "quiet" }),
        root({
          chatId: "settled",
          cwd: "/work/two",
          pendingRequests: [{ kind: "permission", settled: true }],
        }),
      ],
      selection: none,
    });
    for (const card of snapshot.cards) {
      assert.equal("pendingRequests" in card, false);
    }
  });
});
