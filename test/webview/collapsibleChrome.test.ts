// Quick 261107-iq7: collapsible chrome — chevron/text gap, upright glyphs, body-size labels.
// Renderer assertions run via the shared fake DOM harness; stylesheet assertions
// inspect the exported PANEL_STYLES string (no CSS duplicated here).
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { PANEL_STYLES as PANEL_STYLES_TOKENS } from "../../src/webview/styles.js";
import { resolveUiVars } from "../support/uiVars.js";

/** The sheet with `--ui-*` tokens resolved to the VS Code values these assertions describe. */
const PANEL_STYLES = resolveUiVars(PANEL_STYLES_TOKENS);

describe("collapsible chrome (quick-261107-iq7)", () => {

  it("no fixed px font sizes remain — every size tracks a theme variable (UX-12 shared scale)", () => {
    const fixed = (PANEL_STYLES.match(/font-size:\s*[^;{}]+/g) ?? [])
      .filter((decl) => !/font-size:\s*var\(--vscode-(ui-)?font-size\d?,/.test(decl))
      .filter((decl) => !/font-size:\s*(inherit|[\d.]+em)/.test(decl));
    assert.deepEqual(fixed, [], `literal px sizes found: ${fixed.join(" | ")}`);
  });
});
