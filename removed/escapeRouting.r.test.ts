// Extracted from ./escapeRouting.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 05-06 Task 1 (CROSS-03): the Escape precedence ladder — slash popup →
// options panel → elicitation form → permission card consume it; only
// otherwise does the turn cancel fire. Both belts: renderer consumption
// (preventDefault/stopPropagation) and the host schaltpult.popupOpen context key.

import assert from "node:assert/strict";
import { PANEL_STYLES } from "../src/webview/styles.js";

describe("escape routing", () => {

  describe("narrow-sidebar ladder (CROSS-03 backstop, remainder on the D-11 checklist)", () => {
    it("slash popup width caps at the composer width; options panel scrolls vertically", () => {
      assert.ok(/\[data-role='slash-popup'\] \{[^}]*max-width: 100%;/.test(PANEL_STYLES), "popup caps at container width");
      assert.ok(/\[data-role=options-panel\] \{[^}]*max-height: 60vh; overflow-y: auto;/.test(PANEL_STYLES), "panel scrolls vertically");
    });

    it("cards reflow: option rows wrap on permission and elicitation cards; status bar wraps", () => {
      assert.ok(/\.permission-card \.opts \{[^}]*flex-wrap: wrap;/.test(PANEL_STYLES));
      assert.ok(/\.elicitation-card \.opts \{[^}]*flex-wrap: wrap;/.test(PANEL_STYLES));
      assert.ok(/\[data-role='status-bar'\] \{[^}]*flex-wrap: wrap;/.test(PANEL_STYLES),
        "the status bar wraps instead of overflowing at narrow widths");
    });
  });
});
