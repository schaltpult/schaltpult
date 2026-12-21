// Extracted from ./chatVisibilityMode.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 33-01 (SC-1 tracer): the per-{chatId, scope} view-only visibility store —
// defaults, locked cycle order, scope independence, the change-listener
// seam the timeline re-resolve subscribes to (D-02/D-04/D-07), and the
// ui/display-mode report every user cycle posts to the host.

import assert from "node:assert/strict";
import { ChatVisibility, chatVisibility, type VisibilityKey, type VisibilityMode } from "../src/webview/chatVisibility.js";
import { PANEL_STYLES } from "../src/webview/styles.js";
import { renderer, type Element } from "./support/fakeDom.js";

const root: VisibilityKey = { chatId: "c1", scope: "root" };
const other: VisibilityKey = { chatId: "c1", scope: "child-1" };
const otherChat: VisibilityKey = { chatId: "c2", scope: "root" };

function fresh(): VisibilityKey[] { return [root, other, otherChat]; }

const MODE_TEXT: Record<VisibilityMode, string> = {
  auto: "Auto-collapse", collapsed: "Collapsed", show: "Show", hide: "Hide",
};

describe("chatVisibility store (33-01 SC-1)", () => {

  it("the tool mode cycles the same locked order auto → collapsed → show → hide → auto", () => {
    const store = new ChatVisibility();
    const seen: string[] = [store.toolMode(root)];
    for (let i = 0; i < 4; i++) {
      store.cycleToolMode(root);
      seen.push(store.toolMode(root));
    }
    assert.deepEqual(seen, ["auto", "collapsed", "show", "hide", "auto"]);
  });

  it("exports a singleton store instance", () => {
    assert.ok(chatVisibility instanceof ChatVisibility);
    assert.equal(chatVisibility.reasoningMode(root), "auto");
  });
});


function el(r: ReturnType<typeof renderer>, id: string): Element {
  const found = r.root.find((e) => (e.id === id || e.dataset.role === id));
  assert.ok(found, `${id} mounted`);
  return found!;
}

/** Click one mode toggle until it reads `mode`. Any state is at most three
 * clicks away on the four-state cycle; a fourth would mean a broken cycle. */
function setMode(
  r: ReturnType<typeof renderer>,
  role: "reasoning-mode-toggle" | "tool-visibility-toggle",
  subject: "Reasoning" | "Tool calls",
  mode: VisibilityMode,
): void {
  const toggle = el(r, role);
  for (let i = 0; i < 4 && toggle.textContent !== `${subject}: ${MODE_TEXT[mode]}`; i++) toggle.click();
  assert.equal(toggle.textContent, `${subject}: ${MODE_TEXT[mode]}`);
}
function setReasoning(r: ReturnType<typeof renderer>, mode: VisibilityMode): void {
  setMode(r, "reasoning-mode-toggle", "Reasoning", mode);
}
function setTools(r: ReturnType<typeof renderer>, mode: VisibilityMode): void {
  setMode(r, "tool-visibility-toggle", "Tool calls", mode);
}

describe("banner visibility toggles (33-01 SC-1 tracer)", () => {
  it("line 1 mounts both toggles with the structural CSS and default labels", () => {
    const r = renderer();
    const title = el(r, "banner-title");
    const controls = el(r, "banner-controls");
    assert.equal(controls.getAttribute("role"), "group");
    assert.equal(controls.getAttribute("aria-label"), "Timeline visibility");
    const reasoning = el(r, "reasoning-mode-toggle");
    const tools = el(r, "tool-visibility-toggle");
    assert.equal(reasoning.getAttribute("type"), "button");
    assert.equal(reasoning.className, "banner-toggle");
    assert.equal(tools.className, "banner-toggle");
    assert.equal(controls.children[0], reasoning, "title span excluded from controls");
    assert.equal(controls.children[1], tools);
    assert.equal(reasoning.textContent, "Reasoning: Auto-collapse");
    assert.equal(tools.textContent, "Tool calls: Auto-collapse");
    assert.match(reasoning.getAttribute("aria-label")!, /Reasoning display: Auto-collapse — activate to cycle to Collapsed/);
    assert.match(tools.getAttribute("aria-label")!, /Tool call display: Auto-collapse — activate to cycle to Collapsed/);
    assert.match(reasoning.title, /Auto-collapse → Collapsed → Show → Hide/, "the cycling states are explained on hover");
    assert.match(tools.title, /Auto-collapse → Collapsed → Show → Hide/);
    assert.match(tools.title, /failure notice/, "Hide still promises the failure notice");
    // Structural CSS per the UI-SPEC inventory.
    assert.ok(/\.banner \.banner-title\s*\{[^}]*display:\s*flex/.test(PANEL_STYLES));
    assert.ok(/\.banner-title-text\s*\{[^}]*text-overflow:\s*ellipsis/.test(PANEL_STYLES));
    // 33-05: the pair wraps inside its span at narrow widths (UI-SPEC ladder);
    // the buttons themselves stay flex: none so they never squish. The rules
    // must start with the structural selector, never a `.banner` descendant
    // scope (the child strip mounts the same pair).
    assert.ok(/^[ \t]*\.banner-controls\s*\{[^}]*flex-wrap:\s*wrap/m.test(PANEL_STYLES));
    assert.ok(/^[ \t]*\.banner-toggle\s*\{[^}]*flex:\s*none/m.test(PANEL_STYLES));
    assert.ok(/^[ \t]*\.banner-toggle\s*\{[^}]*min-height:\s*24px/m.test(PANEL_STYLES));
    assert.ok(!/\.banner\s+\.banner-toggle\s*\{/.test(PANEL_STYLES), "toggle rules are not descendant-scoped");
    assert.ok(/^[ \t]*\.banner-toggle:hover[^{]*\{[^}]*color:\s*var\(--vscode-foreground\)/m.test(PANEL_STYLES),
      "a theme-token hover cue makes the cycling control feel interactive");
  });

  it("clicking the tool toggle cycles Auto-collapse → Collapsed → Show → Hide → Auto-collapse", () => {
    const r = renderer();
    const tools = el(r, "tool-visibility-toggle");
    assert.equal(tools.textContent, "Tool calls: Auto-collapse");
    tools.click();
    assert.equal(tools.textContent, "Tool calls: Collapsed");
    tools.click();
    assert.equal(tools.textContent, "Tool calls: Show");
    tools.click();
    assert.equal(tools.textContent, "Tool calls: Hide");
    assert.match(tools.getAttribute("aria-label")!, /Tool call display: Hide — activate to cycle to Auto-collapse/);
    tools.click();
    assert.equal(tools.textContent, "Tool calls: Auto-collapse");
  });
});

describe("explicit-choice precedence across all four modes (33-02 SC-2, D-02/D-03)", () => {
  /**
   * Mode × explicit-choice matrix on a timeline with a finished + a running
   * row. auto→collapsed→show→hide→auto is one full cycle; hide→auto exercises
   * the re-mount of a HIDDEN row with an explicit choice.
   */
  function mountPair(over: Record<string, unknown> = {}): { r: ReturnType<typeof renderer>; fin: () => Element | undefined; run: () => Element | undefined } {
    const r = renderer();
    const now = Date.now();
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "thought", id: "fin", html: "<p>f</p>", createdAt: now - 3000, endedAt: now - 1000 } } });
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "append", item: { type: "thought", id: "run", html: "<p>r</p>", createdAt: now - 5000 } } });
    return {
      r,
      fin: () => r.rows().find((e) => e.dataset.id === "fin"),
      run: () => r.rows().find((e) => e.dataset.id === "run"),
    };
  }

  it("a full auto → collapsed → show → hide → auto cycle preserves the original choice exactly (no clearing)", () => {
    const { r, fin, run } = mountPair();
    (fin()!.querySelector(".thought-toggle") as Element).click(); // explicit open on finished
    (run()!.querySelector(".thought-toggle") as Element).click(); // explicit collapse on running
    setReasoning(r, "collapsed");
    setReasoning(r, "show");
    setReasoning(r, "hide");
    setReasoning(r, "auto");
    assert.equal(fin()!.classList.contains("open"), true, "finished keeps its explicit open choice after the full cycle");
    assert.equal(run()!.classList.contains("open"), false, "running keeps its explicit collapse choice after the full cycle");
  });

  it("a row explicitly collapsed under show re-mounts collapsed after hide → show", () => {
    const { r, fin } = mountPair();
    setReasoning(r, "show");
    (fin()!.querySelector(".thought-toggle") as Element).click();
    setReasoning(r, "hide");
    setReasoning(r, "show");
    const row = fin()!;
    assert.equal(row.classList.contains("open"), false, "re-mounted row honors the explicit collapse made under show");
  });
});

describe("tool-call visibility (33-03 SC-3, D-04/D-10/D-11)", () => {
  function mountTool(r: ReturnType<typeof renderer>, id: string, over: Record<string, unknown> = {}, rev = 2): void {
    r.receive({ t: "op", chatId: "c", rev, op: { kind: "append", item: { type: "tool", id, toolCallId: `tc-${id}`, title: `Tool ${id}`, kind: "bash", status: "running", html: "<p>out</p>", ...over } } });
  }

  function toolRowsIn(r: ReturnType<typeof renderer>): Element[] {
    // Token match so `.row.tool-failure` notices never count as full tool rows.
    return r.rows().filter((e) => e.classList.contains("tool"));
  }

  function hideTools(r: ReturnType<typeof renderer>): void {
    setTools(r, "hide"); // auto → collapsed → show → hide
  }

  function unhideTools(r: ReturnType<typeof renderer>): void {
    setTools(r, "auto"); // hide → auto is one click
  }

  it("hidden → unhidden: a failed retained tool returns as a full .row.tool with the — failed suffix", () => {
    const r = renderer();
    mountTool(r, "f1", { status: "failed" });
    hideTools(r);
    assert.equal(toolRowsIn(r).length, 0);
    unhideTools(r);
    const rows = toolRowsIn(r);
    assert.equal(rows.length, 1);
    const status = rows[0].querySelector(".status-failed")!;
    assert.ok(status, "failed status span present");
    assert.equal(status.textContent, " — failed");
  });
});
