// Extracted from ./composerHeightPersistence.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// G-04-4 (04-06): composer height persistence across WebviewView disposal +
// re-resolve within one extension-host lifetime. The host owns the height
// mirror (drafts/customTitles precedent); the replay tail carries it.

import assert from "node:assert/strict";
import { PANEL_STYLES } from "../src/webview/styles.js";
import { loadHostPanel, startChatted, type HostHarness } from "./support/panelHostHarness.js";

const lastChatView = (h: HostHarness): Record<string, unknown> =>
  [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as Record<string, unknown>;

describe("composer height persistence (G-04-4, UI-09)", () => {
  describe("host trace: intent → replay tail", () => {

    it("survives view disposal + re-resolve within one host lifetime", async () => {
      const h = loadHostPanel();
      await startChatted(h);
      await h.receive({ command: "ui/composer-height", px: 250 });
      h.disposeView();
      h.reResolve();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(lastChatView(h).composerHeight, 250, "re-resolve replay carries the height");
    });
  });

  describe("CSS gate: no native resize grip", () => {
    it("the composer textarea rule is resize: none", () => {
      assert.ok(PANEL_STYLES.includes(".composer textarea { flex: 1 1 auto; resize: none;"));
    });

    it("short-pane constraints are layout-only allocation: [data-role='bottom'] caps with internal scroll, composer region bounded, textarea fits first", () => {
      assert.ok(/\[data-role='bottom'\]\s*\{[^}]*max-height:\s*70%/.test(PANEL_STYLES), "\[data-role='bottom'\] capped relative to the pane");
      assert.ok(/\[data-role='bottom'\]\s*\{[^}]*overflow-y:\s*auto/.test(PANEL_STYLES), "last-resort internal scrolling, never hidden clipping");
      assert.ok(/\[data-role='bottom'\]\s*\{[^}]*overflow-x:\s*hidden/.test(PANEL_STYLES), "never page-scrolling horizontally");
      assert.ok(/\.composer\s*\{[^}]*min-height:\s*0;[^}]*max-height:\s*45vh/.test(PANEL_STYLES),
        "composer region shrinkable and bounded");
      assert.ok(/\.composer textarea\s*\{[^}]*flex:\s*1 1 auto/.test(PANEL_STYLES),
        "textarea shrinks before the Send/Stop row under pressure");
      assert.ok(/\.composer textarea\s*\{[^}]*overflow-y:\s*auto/.test(PANEL_STYLES),
        "long input scrolls inside the textarea");
    });
  });
});
