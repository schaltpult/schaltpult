// Quick 261107-inw: compact gap between the chatlog and the prompt box.
// Stylesheet-only assertions — DOM order is already pinned by test/layoutShell.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { PANEL_STYLES } from "../../src/webview/styles.js";
import { resolveUiVars } from "../support/uiVars.js";

/** Rule body (between the braces) for the first matching selector, braces stripped. */
function declarations(selector: string): string {
  const pattern = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`);
  const match = PANEL_STYLES.match(pattern);
  assert.ok(match, `missing rule for ${selector} in PANEL_STYLES`);
  return resolveUiVars(match![1]);
}

function px(value: string): number {
  if (/^\s*0\s*$/.test(value)) return 0;
  const decl = /(-?\d+(?:\.\d+)?)px/;
  const match = value.match(decl);
  assert.ok(match, `no px value in ${value}`);
  return Number(match![1]);
}

/** Vertical padding from a CSS shorthand: `v`, `v h`, `t h b`, `t r b l`. */
function verticalPadding(shorthand: string): number {
  const parts = shorthand.trim().split(/\s+/);
  switch (parts.length) {
    case 1:
    case 2:
      return px(parts[0]) * 2;
    case 3:
      return px(parts[0]) + px(parts[2]);
    default:
      return px(parts[0]) + px(parts[2]);
  }
}

describe("composer vertical spacing (quick-261107-inw)", () => {
  it("an empty interaction slot reserves no vertical gap", () => {
    const body = declarations("[data-role=interaction-slot]:empty");
    assert.match(body, /(^|;)\s*margin:\s*0\s*(;|$)/);
  });

  it("the composer carries no top margin", () => {
    assert.match(declarations(".composer"), /(^|;)\s*margin-top:\s*0\s*(;|$)/);
  });

  it("the resize handle is a compact 8px full-width band", () => {
    const body = declarations(".resize-handle");
    const height = body.match(/(?:^|;)\s*height:\s*([^;]+)/);
    const padding = body.match(/(?:^|;)\s*padding:\s*([^;]+)/);
    assert.ok(height && padding, "height and padding declared");
    const band = px(height![1]) + verticalPadding(padding![1]);
    assert.ok(band >= 8, `drag band is a usable pointer target (${band}px)`);
    assert.ok(band < 16, `drag band stays compact (${band}px)`);
    assert.match(body, /(^|;)\s*margin-top:\s*0\s*(;|$)/);
    assert.match(body, /cursor:\s*ns-resize/);
  });

  it("a populated interaction slot keeps its bounding and scrolling", () => {
    const body = declarations("[data-role=interaction-slot]");
    assert.match(body, /max-height:\s*min\(40vh,\s*70%\)/);
    assert.match(body, /overflow-y:\s*auto/);
  });
});
