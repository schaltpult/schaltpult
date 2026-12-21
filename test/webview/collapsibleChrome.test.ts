// Quick 261107-iq7: collapsible chrome — chevron/text gap, upright glyphs, body-size labels.
// Renderer assertions run via the shared fake DOM harness; stylesheet assertions
// inspect the exported PANEL_STYLES string (no CSS duplicated here).
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { PANEL_STYLES as PANEL_STYLES_TOKENS } from "../../src/webview/styles.js";
import { resolveUiVars } from "../support/uiVars.js";
import { renderer, type Element } from "../support/fakeDom.js";

/** The sheet with `--ui-*` tokens resolved to the VS Code values these assertions describe. */
const PANEL_STYLES = resolveUiVars(PANEL_STYLES_TOKENS);

const TOOL_ROW = {
  type: "tool", id: "tool-1", toolCallId: "call_1", title: "Edit file", kind: "edit",
  status: "done", content: "ok", html: "<p>ok</p>",
  rawInput: '{"a":1}', rawInputHtml: "{&quot;a&quot;:1}",
} as unknown as Record<string, unknown>;

function pushTool(r: ReturnType<typeof renderer>): Element {
  r.receive({ t: "op", chatId: "c", rev: 1, op: { kind: "append", item: { ...TOOL_ROW } } });
  const row = r.rows().find((el) => el.dataset.id === "tool-1")!;
  assert.ok(row, "tool row rendered");
  return row;
}

describe("collapsible chrome (quick-261107-iq7)", () => {
  it("Disclosure toggle glyph is a separate span.toggle-glyph with aria-hidden", () => {
    const r = renderer();
    const row = pushTool(r);
    // fakeDom matches simple class selectors only — pick the toggle within the disclosure.
    const disclosure = row.querySelector(".disclosure")!;
    const toggle = disclosure.querySelector(".toggle")!;
    const glyph = toggle.querySelector(".toggle-glyph");
    assert.ok(glyph, "glyph span carries the shared .toggle-glyph class");
    assert.equal(glyph!.getAttribute("aria-hidden"), "true");
    assert.notEqual(glyph, toggle.children[1], "glyph and label are separate spans (CSS gap applies)");
  });

  it("stylesheet declares .toggle-glyph non-italic", () => {
    assert.match(PANEL_STYLES, /\.toggle-glyph\s*{[^}]*font-style:\s*normal/);
  });

  it("tool-toggle and disclosure toggle rules declare flex gap", () => {
    for (const selector of [/\.tool \.tool-toggle\s*{/, /\.disclosure \.toggle\s*{/]) {
      const rule = PANEL_STYLES.match(selector)?.[0];
      assert.ok(rule, `rule present: ${selector}`);
      const body = PANEL_STYLES.slice(PANEL_STYLES.search(selector));
      const decls = body.slice(body.indexOf("{"), body.indexOf("}"));
      assert.match(decls, /display:\s*inline-flex/);
      assert.match(decls, /gap:\s*4px/);
    }
  });

  it("tool rows, disclosure toggle and labels use the body font size, not 11px", () => {
    for (const selector of [/\.tool\s*{/, /\.row\.tool-failure\s*{/, /\.disclosure \.toggle\s*{/, /\.tool-label\s*{/, /\.thought-label\s*{/]) {
      const start = PANEL_STYLES.search(selector);
      assert.ok(start >= 0, `rule present: ${selector}`);
      const decls = PANEL_STYLES.slice(start, PANEL_STYLES.indexOf("}", start));
      assert.match(decls, /var\(--vscode-font-size, 13px\)/);
      assert.ok(!decls.includes("11px"), `no 11px left in ${decls}`);
    }
  });

  it("no fixed px font sizes remain — every size tracks a theme variable (UX-12 shared scale)", () => {
    const fixed = (PANEL_STYLES.match(/font-size:\s*[^;{}]+/g) ?? [])
      .filter((decl) => !/font-size:\s*var\(--vscode-(ui-)?font-size\d?,/.test(decl))
      .filter((decl) => !/font-size:\s*(inherit|[\d.]+em)/.test(decl));
    assert.deepEqual(fixed, [], `literal px sizes found: ${fixed.join(" | ")}`);
  });
});
