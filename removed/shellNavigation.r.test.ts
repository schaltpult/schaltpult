// Extracted from ./shellNavigation.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 47-07 (NAV-04/NAV-05): the renderer-owned navigation guard and the pure
// launcher/search state that the browser shell wires. Anything testable without
// a live socket stays here; real Chromium behaviour is plan 09's evidence.

import assert from "node:assert/strict";
import { cardById } from "../src/webapp/shell.js";

describe("click-time membership revalidation", () => {

  it("a stale search activation stays inert when the next snapshot drops it", () => {
    const before = [
      { chatId: "a", title: "match", agentDisplayName: "smoke", directoryLabel: "work" },
      { chatId: "b", title: "other", agentDisplayName: "smoke", directoryLabel: "work" },
    ];
    // Click time revalidates against the CURRENT snapshot, not the result row.
    assert.equal(cardById(before, "a")?.chatId, "a");
    assert.equal(cardById(before.filter(card => card.chatId !== "a"), "a"), undefined);
  });
});
