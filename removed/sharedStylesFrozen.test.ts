// INV-1 (D-02): PANEL_STYLES, OVERVIEW_STYLES and AGENTS_STYLES are consumed by
// VS Code webviews, where the editor theme must win. The standalone webapp
// restyles through its own design tokens instead of editing them, so these
// strings are frozen. Any intended change must update the hash in the same
// commit and say why.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PANEL_STYLES } from "../src/webview/styles.js";
import { OVERVIEW_STYLES } from "../src/webview/overviewStyles.js";
import { AGENTS_STYLES } from "../src/webview/agentsStyles.js";

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const FROZEN: ReadonlyArray<readonly [name: string, css: string, hash: string]> = [
  // Native chatlog disclosures: the Agents-pane chevron replaces the text
  // triangles; the shared rules only centre it inside the existing toggles.
  // The stalled card now carries the native dismiss target and detail rows.
  // Native status bar: the Model control takes the row's free width so a long
  // model name is shown instead of cut at the input's default size.
  // Messages refactor 2A: intended shared addition — the --msg-* severity
  // tokens and the message-bar CSS that both surfaces mount.
  // Messages refactor 2C: intended shared addition — `.mbar .sr-only`, so the bar's
  // live regions stay visually hidden in the VSIX (PANEL_STYLES only hid
  // `.composer .sr-only`).
  // Messages refactor 5A: intended removal — the dead favorite-error carrier and
  // options-panel `.opt-error` rules; the marker in the bar replaced both.
  ["PANEL_STYLES", PANEL_STYLES, "6ff2823eb3d8b8283ce99030fa59b503ea827d25852d70253d7f9b13b1abead2"],
  // acpv2 "align idle-group chevron": the chevron starts on the card content edge
  // at the Agents pane's 16px size; the label follows the pane's 4px gap.
  ["OVERVIEW_STYLES", OVERVIEW_STYLES, "95f70cec08bf4b2a2268dddee0462a7986f3c90ee53a66b3b43654f54b90d253"],
  ["AGENTS_STYLES", AGENTS_STYLES, "664cb1587458322cea8be8e6a7ca0d96fe23878033d3ef8e3baaab89c808efb3"],
];

describe("shared VSIX stylesheets stay frozen (INV-1)", () => {
  for (const [name, css, expected] of FROZEN) {
    it(`${name} matches its pinned SHA-256`, () => {
      assert.equal(
        sha256(css),
        expected,
        `${name} changed. The VSIX must keep the editor theme: move browser-only styling into `
          + "standaloneStyles.ts. If the shared change is intended, update the pinned hash here "
          + "in the same commit and note why.",
      );
    });
  }
});
