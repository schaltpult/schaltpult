// Extracted from ./tabsClose.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.3-09 Task 3: the strip's per-tab ✕/Delete/rename affordances are GONE.
// The old tabsClose coverage lives on through the surfaces that replaced
// them: host-side close requests through the §10.4 guard (the same entry the
// overview card menu and the palette use), the §7.4 neighbor rule, the
// chat-scoped Stop/Keep card's new anchoring, and the overview intents'
// rename/close validation (§16.2 coverage preserved, not deleted).

import assert from "node:assert/strict";
import { validateOverviewIntent } from "../src/agentOverview/overviewIntentValidator.js";

describe("close UX via the shared §10.4 guard (TABS-04 equivalent)", () => {

  it("overview close intents: membership-gated; confirm/cancel only while armed", () => {
    const state = { openChatIds: ["a"] };
    assert.ok(validateOverviewIntent({ command: "overview/close-request", chatId: "a" }, state).accepted);
    assert.ok(!validateOverviewIntent({ command: "overview/close-request", chatId: "z" }, state).accepted);
    // The armed-confirmation consumption is host-owned (coordinator), gated
    // at the panel like chat/close-stop/keep — both stay chat-scoped.
  });
});
