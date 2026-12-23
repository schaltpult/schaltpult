// 33-01 (SC-1 tracer): the per-{chatId, scope} view-only visibility store —
// defaults, locked cycle order, scope independence, the change-listener
// seam the timeline re-resolve subscribes to (D-02/D-04/D-07), and the
// ui/display-mode report every user cycle posts to the host.

import assert from "node:assert/strict";
import { ChatVisibility, type VisibilityKey } from "../src/webview/chatVisibility.js";
import type { VisibilityMode } from "../src/wire/visibilityMode.js";
import { findAll, renderer, type Element } from "./support/fakeDom.js";

const root: VisibilityKey = { chatId: "c1", scope: "root" };
const other: VisibilityKey = { chatId: "c1", scope: "child-1" };
const otherChat: VisibilityKey = { chatId: "c2", scope: "root" };

function fresh(): VisibilityKey[] { return [root, other, otherChat]; }

const MODE_TEXT: Record<VisibilityMode, string> = {
  auto: "Auto-collapse", collapsed: "Collapsed", show: "Show", hide: "Hide",
};

function optionOf(r: ReturnType<typeof renderer>, kind: "reasoning" | "tool", mode: VisibilityMode): Element {
  const found = r.root.find((e) => e.dataset.role === "visibility-option" && e.dataset.kind === kind && e.dataset.mode === mode);
  assert.ok(found, `${kind} ${mode} option mounted`);
  return found!;
}

function viewMenuToggle(r: ReturnType<typeof renderer>): Element {
  const found = r.root.find((e) => e.dataset.role === "view-menu-toggle");
  assert.ok(found, "View menu toggle mounted");
  return found!;
}

function viewMenu(r: ReturnType<typeof renderer>): Element {
  const found = r.root.find((e) => e.dataset.role === "view-menu");
  assert.ok(found, "View menu mounted");
  return found!;
}

function currentMode(r: ReturnType<typeof renderer>, kind: "reasoning" | "tool"): VisibilityMode {
  const checked = r.root.find((e) => e.dataset.role === "visibility-option" && e.dataset.kind === kind && e.getAttribute("aria-checked") === "true");
  assert.ok(checked, `${kind} has one checked option`);
  return checked!.dataset.mode as VisibilityMode;
}

function modeStatus(r: ReturnType<typeof renderer>, kind: "reasoning" | "tool"): string {
  return `${kind === "reasoning" ? "Reasoning" : "Tool calls"}: ${MODE_TEXT[currentMode(r, kind)]}`;
}

function selectMode(r: ReturnType<typeof renderer>, kind: "reasoning" | "tool", mode: VisibilityMode): void {
  if (viewMenu(r).hidden) viewMenuToggle(r).click();
  optionOf(r, kind, mode).click();
}

describe("chatVisibility store (33-01 SC-1)", () => {
  it("defaults both display modes to auto for a fresh key", () => {
    const store = new ChatVisibility();
    assert.equal(store.reasoningMode(root), "auto");
    assert.equal(store.toolMode(root), "auto");
  });

  it("the reasoning mode cycles auto → collapsed → show → hide → auto in the locked order (D-02)", () => {
    const store = new ChatVisibility();
    const seen: string[] = [store.reasoningMode(root)];
    for (let i = 0; i < 4; i++) {
      store.cycleReasoningMode(root);
      seen.push(store.reasoningMode(root));
    }
    assert.deepEqual(seen, ["auto", "collapsed", "show", "hide", "auto"]);
  });

  it("distinct {chatId, scope} keys hold independent state (W-03)", () => {
    const store = new ChatVisibility();
    store.cycleReasoningMode(root); // auto → collapsed
    store.cycleReasoningMode(root); // collapsed → show
    assert.equal(store.reasoningMode(other), "auto", "the child scope is untouched");
    assert.equal(store.reasoningMode(otherChat), "auto", "another chat is untouched");
    store.cycleToolMode(other);
    assert.equal(store.toolMode(root), "auto", "tool visibility never bleeds across scopes");
  });

  it("a subscriber is notified on every change for its key with the new state (D-07 seam)", () => {
    const store = new ChatVisibility();
    const events: { reasoningMode: string; toolMode: string }[] = [];
    const unsubscribe = store.subscribe(root, (state) => { events.push({ ...state }); });
    store.cycleReasoningMode(root);
    store.cycleReasoningMode(root);
    store.cycleToolMode(root);
    assert.deepEqual(events, [
      { reasoningMode: "collapsed", toolMode: "auto" },
      { reasoningMode: "show", toolMode: "auto" },
      { reasoningMode: "show", toolMode: "collapsed" },
    ]);
    assert.equal(store.reasoningMode(other), "auto", "no surprise changes elsewhere");
    unsubscribe();
    store.cycleReasoningMode(root);
    assert.equal(events.length, 3, "an unsubscribed listener hears nothing");
  });

  it("a subscriber registered for one key is not notified for a sibling key's changes", () => {
    const store = new ChatVisibility();
    let calls = 0;
    store.subscribe(other, () => { calls++; });
    store.cycleReasoningMode(root);
    assert.equal(calls, 0, "scope-root changes do not reach the child subscriber");
    store.cycleReasoningMode(other);
    assert.equal(calls, 1);
  });
});

  /** The minimal restricted child view the child-strip tests mount. */
const childView = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  t: "view",
  view: "show-child",
  chatId: "root-1",
  childId: "c1",
  cwd: "/ws",
  designation: "Subagent · Researcher",
  breadcrumb: [{ label: "Root", chatId: "root-1" }],
  pinnedNotice: "Assigned by Root.",
  cancelPermitted: true,
  cancelPending: false,
  historical: false,
  usage: null,
  historicalBanner: undefined,
  costLine: undefined,
  dirs: {},
  draft: null,
  ...over,
});


function el(r: ReturnType<typeof renderer>, id: string): Element {
  const found = r.root.find((e) => (e.id === id || e.dataset.role === id));
  assert.ok(found, `${id} mounted`);
  return found!;
}

function setReasoning(r: ReturnType<typeof renderer>, mode: VisibilityMode): void {
  selectMode(r, "reasoning", mode);
}
function setTools(r: ReturnType<typeof renderer>, mode: VisibilityMode): void {
  selectMode(r, "tool", mode);
}
const selectReasoning = setReasoning;
const selectTools = setTools;

describe("banner visibility toggles (33-01 SC-1 tracer)", () => {

  it("the eye View menu holds both groups as radio items with the current mode checked", () => {
    const r = renderer();
    const toggle = viewMenuToggle(r);
    const menu = viewMenu(r);
    assert.equal(menu.hidden, true, "the menu starts closed");
    assert.equal(toggle.getAttribute("aria-label"), "View options");
    assert.equal(toggle.getAttribute("aria-haspopup"), "menu");
    assert.equal(toggle.title, "View options");
    assert.ok(toggle.querySelector("svg"), "the toggle shows the eye icon");
    assert.equal(r.root.find((e) => e.dataset.role === "reasoning-mode-toggle"), undefined, "no text cycle button remains");

    toggle.click();
    assert.equal(menu.hidden, false);
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    const groups = menu.querySelectorAll(".view-menu-group");
    assert.equal(groups.length, 3, "Reasoning, Tool calls and the actions");
    assert.equal(groups[2]!.querySelector("button")!.textContent, "Review changes");
    assert.deepEqual(groups.slice(0, 2).map((g) => g.getAttribute("aria-label")), ["Reasoning", "Tool calls"]);
    for (const kind of ["reasoning", "tool"] as const) {
      for (const mode of ["auto", "collapsed", "show", "hide"] as const) {
        const option = optionOf(r, kind, mode);
        assert.equal(option.textContent, MODE_TEXT[mode]);
        assert.equal(option.getAttribute("role"), "menuitemradio");
        assert.match(option.title, kind === "reasoning" ? /Auto-collapse expands running reasoning/ : /Hide keeps failed calls visible/);
        assert.equal(option.getAttribute("aria-checked"), mode === "auto" ? "true" : "false");
      }
    }
    selectMode(r, "reasoning", "show");
    assert.equal(currentMode(r, "reasoning"), "show");
    assert.equal(optionOf(r, "reasoning", "auto").getAttribute("aria-checked"), "false");
    assert.equal(currentMode(r, "tool"), "auto", "the other group is untouched");
  });

  it("the View menu opens by keyboard, arrows move focus, and Escape closes back to the toggle", () => {
    const r = renderer();
    const toggle = viewMenuToggle(r);
    const menu = viewMenu(r);
    assert.equal(toggle.dispatch("keydown", { key: "Enter" }), true);
    assert.equal(menu.hidden, false);
    const items = menu.querySelectorAll("button");
    assert.equal(items.length, 14, "four modes in each of the two groups, then six actions");
    assert.equal(r.document.activeElement, items[0], "the first item takes focus");
    menu.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(r.document.activeElement, items[1]);
    menu.dispatch("keydown", { key: "ArrowUp" });
    assert.equal(r.document.activeElement, items[0]);
    menu.dispatch("keydown", { key: "End" });
    assert.equal(r.document.activeElement, items[13]);
    menu.dispatch("keydown", { key: "ArrowRight" });
    assert.equal(r.document.activeElement, items[0], "ArrowRight wraps across groups");
    assert.equal(menu.dispatch("keydown", { key: "Escape" }), true);
    assert.equal(menu.hidden, true);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(r.document.activeElement, toggle, "focus returns to the trigger");
    toggle.dispatch("keydown", { key: " " });
    assert.equal(menu.hidden, false, "Space opens too");
  });

  it("a session-meta patch rewrites the title without destroying the controls (Pitfall 1)", () => {
    const r = renderer();
    r.root.find((e) => e.dataset.role === "banner-title")!;
    const toggle = viewMenuToggle(r);
    const menu = viewMenu(r);
    selectMode(r, "reasoning", "collapsed");
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "Renamed by agent", usage: null });
    const titleText = r.root.find((e) => e.className.includes("banner-title-text"))!;
    assert.equal(titleText.textContent, "Renamed by agent");
    assert.equal(titleText.title, "Renamed by agent");
    assert.equal(viewMenuToggle(r), toggle, "controls identity survives the patch");
    assert.equal(viewMenu(r), menu);
    assert.equal(currentMode(r, "reasoning"), "collapsed", "mode state survives the patch");
  });

  function appendThought(r: ReturnType<typeof renderer>, patch: Record<string, unknown>, rev = 2): void {
    r.receive({ t: "op", chatId: "c", rev, op: { kind: "append", item: { type: "thought", id: "th1", html: "<p>x</p>", ...patch } } });
  }

  function thoughtRow(r: ReturnType<typeof renderer>): Element {
    const row = r.rows().find((e) => e.dataset.id === "th1");
    assert.ok(row, "thought row mounted");
    return row!;
  }

  it("SC-1 default: a finished thought row auto-collapses under Auto-collapse (FIX-03 parity)", () => {
    const r = renderer();
    appendThought(r, { createdAt: Date.now() - 3000, endedAt: Date.now() - 1000 });
    const row = thoughtRow(r);
    assert.equal(row.classList.contains("open"), false, "finished row auto-collapsed under the default mode");
  });

  it("SC-2: cycling auto → collapsed → show re-resolves a finished no-choice row through the SAME element (identity preserved)", () => {
    const r = renderer();
    appendThought(r, { createdAt: Date.now() - 3000, endedAt: Date.now() - 1000 });
    const row = thoughtRow(r);
    assert.equal(row.classList.contains("open"), false);
    selectMode(r, "reasoning", "collapsed"); // auto → collapsed: a finished row was already folded
    assert.equal(thoughtRow(r), row, "DOM identity preserved — never replaceWith on the re-resolve path");
    assert.equal(row.classList.contains("open"), false);
    assert.equal(row.querySelector(".thought-toggle")!.getAttribute("aria-expanded"), "false");
    selectMode(r, "reasoning", "show"); // collapsed → show
    assert.equal(thoughtRow(r), row, "DOM identity preserved");
    assert.equal(row.classList.contains("open"), true, "finished row expanded under Show");
    selectMode(r, "reasoning", "hide"); // show → hide is the mount-filter scope
    assert.equal(modeStatus(r, "reasoning"), "Reasoning: Hide");
  });

  it("SC-2: an explicit per-row choice survives mode cycles (D-05/FIX-03)", () => {
    const r = renderer();
    appendThought(r, { createdAt: Date.now() - 3000, endedAt: Date.now() - 1000 });
    const row = thoughtRow(r);
    // explicit user choice: click the row's own toggle (collapsed finished row → open)
    (row.querySelector(".thought-toggle") as Element).click();
    assert.equal(row.classList.contains("open"), true, "explicit open choice");
    for (const mode of ["collapsed", "show", "hide", "auto"] as const) setReasoning(r, mode);
    assert.equal(row.classList.contains("open"), true, "the explicit choice outlives the full cycle");
    // and an explicit CLOSED choice stays closed under show
    const r2 = renderer();
    appendThought(r2, { createdAt: Date.now() - 3000, endedAt: Date.now() - 1000 });
    const row2 = thoughtRow(r2);
    setReasoning(r2, "show"); // default expands
    (row2.querySelector(".thought-toggle") as Element).click(); // explicit close
    assert.equal(row2.classList.contains("open"), false, "explicit close under show");
    setReasoning(r2, "collapsed");
    assert.equal(row2.classList.contains("open"), false, "explicit close under collapsed");
    setReasoning(r2, "auto");
    setReasoning(r2, "show");
    assert.equal(row2.classList.contains("open"), false, "explicit close choice wins in every mode");
  });

  it("a running thought row stays expanded under auto and show, and folds under collapsed", () => {
    const r = renderer();
    appendThought(r, { createdAt: Date.now() - 7000 });
    const row = thoughtRow(r);
    assert.equal(row.classList.contains("open"), true, "running row expanded under auto");
    setReasoning(r, "collapsed");
    assert.equal(thoughtRow(r), row, "folded in place");
    assert.equal(row.classList.contains("open"), false, "running row folded under collapsed — the mode beats the running default");
    assert.ok(row.querySelector(".thought-elapsed"), "the elapsed chip stays in the folded head");
    setReasoning(r, "show");
    assert.equal(row.classList.contains("open"), true, "running row expanded under show");
  });
});

describe("banner visibility Hide semantics (33-02 SC-2)", () => {
  function mountThought(r: ReturnType<typeof renderer>, id: string, over: Record<string, unknown> = {}, rev = 2): void {
    r.receive({ t: "op", chatId: "c", rev, op: { kind: "append", item: { type: "thought", id, html: "<p>x</p>", ...over } } });
  }

  function thoughtRowsIn(r: ReturnType<typeof renderer>): Element[] {
    return r.rows().filter((e) => e.className.includes("row") && e.className.includes("thought"));
  }

  function rowById(r: ReturnType<typeof renderer>, id: string): Element | undefined {
    return r.rows().find((e) => e.dataset.id === id);
  }

  function hide(r: ReturnType<typeof renderer>): void {
    setReasoning(r, "hide");
  }

  function unhideToAuto(r: ReturnType<typeof renderer>): void {
    setReasoning(r, "auto"); // hide → auto is one click
  }

  function elapsedSeconds(label: Element): number {
    const text = label.textContent;
    const m = text.match(/^(\d+):(\d+)$/);
    assert.ok(m, `elapsed label "${text}" is mm:ss`);
    return Number(m[1]) * 60 + Number(m[2]);
  }

  it("Hide removes every thought row while non-thought rows stay (D-03/D-04)", () => {
    const r = renderer();
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "user", id: "u1", text: "hi" } } });
    mountThought(r, "t1");
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "append", item: { type: "user", id: "u2", text: "bye" } } });
    const user1 = rowById(r, "u1")!;
    const user2 = rowById(r, "u2")!;
    assert.equal(thoughtRowsIn(r).length, 1);
    hide(r);
    assert.equal(thoughtRowsIn(r).length, 0, "no .row.thought remains in the timeline DOM");
    assert.equal(rowById(r, "u1"), user1, "user rows keep their DOM identity under Hide");
    assert.equal(rowById(r, "u2"), user2);
    assert.equal(r.root.find((e) => e.dataset.role === "timeline-empty"), undefined, "no empty-state node while user rows exist (Pitfall 4)");
  });

  it("unhide re-mounts a fresh element with a truthful recomputed elapsed, never a stale counter", async () => {
    const r = renderer();
    mountThought(r, "t1", { createdAt: Date.now() - 5000 });
    const first = thoughtRowsIn(r)[0];
    const label1 = first.querySelector(".thought-elapsed")!;
    const before = elapsedSeconds(label1);
    assert.equal(first.classList.contains("open"), true, "running row open before hide");
    hide(r);
    assert.equal(thoughtRowsIn(r).length, 0);
    await new Promise((res) => setTimeout(res, 1050)); // the "long hide"
    unhideToAuto(r);
    const reMounted = thoughtRowsIn(r);
    assert.equal(reMounted.length, 1, "row re-mounted on unhide");
    const second = reMounted[0];
    assert.notEqual(second, first, "dispose-both design: unhide is a fresh mount, not the old handle");
    assert.equal(second.classList.contains("open"), true, "still-running row re-resolves open under auto");
    const label2 = second.querySelector(".thought-elapsed")!;
    assert.ok(elapsedSeconds(label2) > before, "elapsed recomputed from Date.now() — larger after the hide, never restarted");
  });

  it("patch while hidden mutates only the retained copy — no DOM op, no replaceWith fallback", () => {
    const r = renderer();
    mountThought(r, "t1");
    hide(r);
    const rowCount = r.rows().length;
    r.receive({ t: "op", chatId: "c", rev: 4, op: { kind: "patch", id: "t1", patch: { type: "thought", id: "t1", html: "<p>patched</p>" } } });
    assert.equal(r.rows().length, rowCount, "patch on a hidden id mounts nothing");
    assert.equal(thoughtRowsIn(r).length, 0);
    unhideToAuto(r);
    const row = thoughtRowsIn(r)[0];
    assert.ok(row, "re-mounted from the retained copy");
    assert.equal(row.querySelector(".thought-body")!.innerHTML, "<p>patched</p>", "the re-mount reflects the patched content");
  });

  it("append while hidden mounts nothing; the item is retained for unhide", () => {
    const r = renderer();
    hide(r);
    mountThought(r, "t9", { rev: 5 });
    assert.equal(thoughtRowsIn(r).length, 0, "no thought row mounts under Hide");
    unhideToAuto(r);
    const rows = thoughtRowsIn(r);
    assert.equal(rows.length, 1, "retained item re-mounts on unhide");
    assert.equal(rows[0].dataset.id, "t9");
  });

  it("remove while hidden drops the retained copy — no resurrect on unhide", () => {
    const r = renderer();
    mountThought(r, "t1");
    hide(r);
    r.receive({ t: "op", chatId: "c", rev: 4, op: { kind: "remove", id: "t1" } });
    unhideToAuto(r);
    assert.equal(thoughtRowsIn(r).length, 0, "a removed hidden id never comes back");
  });

  it("replaceSnapshot under hide produces no thought rows and restores true order on unhide", () => {
    const r = renderer();
    mountThought(r, "t1");
    hide(r);
    r.receive({
      t: "snapshot",
      chatId: "c",
      rev: 10,
      items: [
        { type: "user", id: "u1", text: "a" },
        { type: "thought", id: "t1", html: "<p>1</p>" },
        { type: "user", id: "u2", text: "b" },
        { type: "thought", id: "t2", html: "<p>2</p>" },
        { type: "user", id: "u3", text: "c" },
      ],
    });
    assert.equal(thoughtRowsIn(r).length, 0, "no thought rows mount from the snapshot under Hide");
    assert.ok(rowById(r, "u2"), "user rows from the snapshot mount normally");
    unhideToAuto(r);
    assert.deepEqual(
      r.rows().map((e) => e.dataset.id),
      ["u1", "t1", "u2", "t2", "u3"],
      "retained snapshot thoughts re-mount in true timeline order",
    );
  });

  it("unhide re-inserts a thought before the question card that follows it (IN-03)", () => {
    const r = renderer();
    mountThought(r, "t1");
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "append", item: { type: "user", id: "u2", text: "after" } } });
    // A settled card placed directly after the thought — an id-less .question-turn.
    r.receive({ t: "interactions", chatId: "c", interactions: [], settled: [{
      interactionId: "i1", afterItemId: "t1", title: "Allow", options: [], chosenOptionId: "o", autoPicked: false,
    }] });
    const order = (): (string | undefined)[] => r.rows().map((e) => e.dataset.id ?? "question");
    assert.deepEqual(order(), ["t1", "question", "u2"], "the card is placed after the thought");
    hide(r);
    assert.deepEqual(order(), ["question", "u2"], "the thought unmounts, the card stays");
    unhideToAuto(r);
    assert.deepEqual(order(), ["t1", "question", "u2"], "the re-mounted thought lands before the card that follows it");
  });
});

describe("child transcript scoped toggles (33-02 SC-2, D-06/W-03)", () => {
  function bootChild(): ReturnType<typeof renderer> {
    const r = renderer(false);
    r.receive(childView());
    r.receive({ t: "snapshot", chatId: "root-1", childId: "c1", rev: 1, items: [] });
    return r;
  }

  function putThought(r: ReturnType<typeof renderer>, id: string, rev: number): void {
    r.receive({ t: "op", chatId: "root-1", childId: "c1", rev, op: { kind: "append", item: { type: "thought", id, html: "<p>x</p>" } } });
  }

  it("the child strip mounts its own scoped View menu bound to {chatId, childId}", () => {
    const r = bootChild();
    const toggle = viewMenuToggle(r);
    const line = r.root.find((e) => e.className.includes("child-strip-line"))!;
    const controls = r.root.find((e) => e.className.includes("view-menu-controls"))!;
    assert.equal(controls.parent, line, "the menu control mounts inside the child strip's line 1");
    assert.equal(toggle.parent, controls);
    assert.equal(r.root.find((e) => e.dataset.role === "banner-controls"), undefined, "the child control is not root-banner-scoped");
    assert.equal(currentMode(r, "reasoning"), "auto", "the child's own mode is checked");
    assert.equal(currentMode(r, "tool"), "auto");
  });

  it("choosing Hide in the child menu removes ONLY child thought rows (W-03 isolation)", () => {
    const r = bootChild();
    putThought(r, "t1", 2);
    // a thought in the ROOT transcript, driven through the root view
    const r2 = renderer(true); // show-chat: chatId "c", scope root
    r2.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "thought", id: "root-th", html: "<p>y</p>" } } });
    const rootRow = r2.rows().find((e) => e.dataset.id === "root-th")!;
    assert.ok(rootRow, "root thought mounted");

    setReasoning(r, "hide");
    assert.equal(modeStatus(r, "reasoning"), "Reasoning: Hide");
    assert.equal(r.rows().filter((e) => e.dataset.id === "t1").length, 0, "the child thought row is unmounted");

    assert.equal(currentMode(r2, "reasoning"), "auto", "the root menu's state was never touched by the child menu");
    assert.equal(r2.rows().find((e) => e.dataset.id === "root-th"), rootRow, "the root thought row is untouched");
  });

  it("root and child hold independent per-scope states on the shared store (D-06)", () => {
    const r = bootChild();
    putThought(r, "t1", 2);
    setReasoning(r, "hide");
    const childRow = () => r.rows().find((e) => e.dataset.id === "t1");
    assert.equal(childRow(), undefined, "child rows hidden under the child key");
    // switch to the root chat view of the same host chat id ("root-1"? distinct here)
    const r3 = renderer(true);
    r3.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "thought", id: "t-root", html: "<p>z</p>" } } });
    const rootRow = r3.rows().find((e) => e.dataset.id === "t-root")!;
    assert.equal(currentMode(r3, "reasoning"), "auto", "the root scope is untouched by the child's hide");
    assert.ok(rootRow, "root thought still mounted");
    // choosing a root mode does not resurrect the child's hidden row
    selectMode(r3, "reasoning", "collapsed");
    assert.equal(childRow(), undefined, "child rows stay hidden regardless of root mode");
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

  it("mode × {explicit open, explicit collapse, no choice} × {running, finished} resolves per the UI-SPEC §3 table", () => {
    // explicit OPEN choice on both rows: the finished row (folded by default)
    // once; the running row (open by default) collapsed then reopened, so its
    // openness is a recorded choice rather than the running default.
    let { r, fin, run } = mountPair();
    (fin()!.querySelector(".thought-toggle") as Element).click(); // explicit open on a collapsed finished row
    (run()!.querySelector(".thought-toggle") as Element).click(); // explicit collapse on an open running row
    (run()!.querySelector(".thought-toggle") as Element).click(); // explicit open
    assert.equal(run()!.classList.contains("open"), true, "running row explicitly open");
    for (const mode of ["collapsed", "show", "hide", "auto", "collapsed"] as const) {
      setReasoning(r, mode);
      if (mode !== "hide") {
        assert.equal(fin()!.classList.contains("open"), true, `explicit open wins under ${mode}`);
        assert.equal(run()!.classList.contains("open"), true, `explicit open wins under ${mode}`);
      } else {
        assert.equal(fin(), undefined, "hidden under hide");
      }
    }

    // explicit COLLAPSE choice on the running row (default open)
    ({ r, fin, run } = mountPair());
    (run()!.querySelector(".thought-toggle") as Element).click(); // explicit collapse on an open running row
    for (const mode of ["collapsed", "show", "auto", "show"] as const) {
      setReasoning(r, mode);
      assert.equal(run()!.classList.contains("open"), false, `explicit collapse wins over ${mode} for a running row`);
      assert.equal(fin()!.classList.contains("open"), mode === "show", `no-choice finished row resolves per ${mode} (open only under show)`);
    }
  });

  it("an explicit choice made under show survives hide→auto and wins in the re-mount after hide→show", () => {
    const { r, fin } = mountPair();
    setReasoning(r, "show");
    (fin()!.querySelector(".thought-toggle") as Element).click(); // explicit collapse under Show
    assert.equal(fin()!.classList.contains("open"), false, "explicit collapse under show");
    setReasoning(r, "hide");
    assert.equal(fin(), undefined, "hidden");
    setReasoning(r, "show");
    assert.equal(fin()!.classList.contains("open"), false, "explicit collapse wins on the re-mount from the retained copy");
    setReasoning(r, "auto");
    assert.equal(fin()!.classList.contains("open"), false, "explicit collapse still wins after the full cycle (choices never cleared — FIX-03)");
    setReasoning(r, "collapsed");
    assert.equal(fin()!.classList.contains("open"), false, "and under collapsed");
  });
});

describe("tool-call visibility (33-03 SC-3, D-04/D-10/D-11)", () => {
  function mountTool(r: ReturnType<typeof renderer>, id: string, over: Record<string, unknown> = {}, rev = 2): void {
    r.receive({ t: "op", chatId: "c", rev, op: { kind: "append", item: { type: "tool", id, toolCallId: `tc-${id}`, title: `Tool ${id}`, kind: "bash", status: "running", html: "<p>out</p>", ...over } } });
  }

  function patchTool(r: ReturnType<typeof renderer>, id: string, over: Record<string, unknown> = {}, rev = 10): void {
    r.receive({ t: "op", chatId: "c", rev, op: { kind: "patch", id, patch: { type: "tool", id, toolCallId: `tc-${id}`, title: `Tool ${id}`, kind: "bash", ...over } } });
  }

  function rowById(r: ReturnType<typeof renderer>, id: string): Element | undefined {
    return r.rows().find((e) => e.dataset.id === id);
  }

  function toolRowsIn(r: ReturnType<typeof renderer>): Element[] {
    // Token match so `.row.tool-failure` notices never count as full tool rows.
    return r.rows().filter((e) => e.classList.contains("tool"));
  }

  function hideTools(r: ReturnType<typeof renderer>): void {
    setTools(r, "hide"); // auto → collapsed → show → hide
  }

  function noticeRows(r: ReturnType<typeof renderer>): Element[] {
    return r.rows().filter((e) => e.className.includes("tool-failure"));
  }

  function unhideTools(r: ReturnType<typeof renderer>): void {
    setTools(r, "auto"); // hide → auto is one click
  }

  it("Hide unmounts only .row.tool; other rows keep DOM identity (D-03/D-04/D-11)", () => {
    const r = renderer();
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "user", id: "u1", text: "hi" } } });
    mountTool(r, "t1");
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "append", item: { type: "stderr", id: "se1", text: "noise" } } });
    const user1 = rowById(r, "u1")!;
    const stderr1 = rowById(r, "se1")!;
    assert.equal(toolRowsIn(r).length, 1);
    hideTools(r);
    assert.equal(toolRowsIn(r).length, 0, "no .row.tool remains");
    assert.equal(rowById(r, "u1"), user1, "user row keeps DOM identity");
    assert.equal(rowById(r, "se1"), stderr1, "stderr/suffix rows stay DOM-visible under Hide (D-11)");
  });

  it("append while hidden mounts no tool row; the item is retained for re-mount", () => {
    const r = renderer();
    hideTools(r);
    mountTool(r, "t9", {}, 5);
    assert.equal(toolRowsIn(r).length, 0, "no .row.tool under Hide");
    unhideTools(r);
    const rows = toolRowsIn(r);
    assert.equal(rows.length, 1, "retained tool re-mounts on unhide");
    assert.equal(rows[0].dataset.id, "t9");
  });

  it("patch while hidden updates the retained copy and mounts nothing", () => {
    const r = renderer();
    mountTool(r, "t1");
    hideTools(r);
    const rowCount = r.rows().length;
    patchTool(r, "t1", { status: "done", html: "<p>final</p>" });
    assert.equal(r.rows().length, rowCount, "patch on a hidden tool id mounts nothing");
    unhideTools(r);
    const row = toolRowsIn(r)[0];
    assert.equal(row.querySelector(".status-done")!.textContent, " — done", "the re-mount reflects the patched status");
    assert.equal(row.querySelector(".content")!.innerHTML, "<p>final</p>", "the re-mount reflects the patched html");
  });

  it("remove while hidden drops the retained copy — nothing resurrects on unhide", () => {
    const r = renderer();
    mountTool(r, "t1");
    hideTools(r);
    r.receive({ t: "op", chatId: "c", rev: 4, op: { kind: "remove", id: "t1" } });
    unhideTools(r);
    assert.equal(toolRowsIn(r).length, 0);
  });

  it("replaceSnapshot under Hide mounts no tool rows and restores true order on unhide", () => {
    const r = renderer();
    mountTool(r, "t1");
    hideTools(r);
    r.receive({
      t: "snapshot",
      chatId: "c",
      rev: 20,
      items: [
        { type: "user", id: "u1", text: "a" },
        { type: "tool", id: "s1", toolCallId: "tc-s1", title: "S1", kind: "bash", status: "done" },
        { type: "user", id: "u2", text: "b" },
      ],
    });
    assert.equal(toolRowsIn(r).length, 0, "no .row.tool from the snapshot under Hide");
    assert.ok(rowById(r, "u2"), "user rows mount normally");
    unhideTools(r);
    assert.deepEqual(r.rows().map((e) => e.dataset.id), ["u1", "s1", "u2"], "retained tools re-mount in true timeline order");
  });

  it("an already-failed tool mounts exactly one notice at hide time (SC-3 timing 1)", () => {
    const r = renderer();
    mountTool(r, "f1", { status: "failed", title: "deploy (staging) site" });
    hideTools(r);
    assert.equal(toolRowsIn(r).length, 0, "no full tool row under Hide");
    const notices = noticeRows(r);
    assert.equal(notices.length, 1, "exactly one .row.tool-failure");
    assert.equal(notices[0].dataset.id, "f1", "keyed by the tool id");
    const text = notices[0].querySelector(".tool-failure-text")!;
    assert.equal(text.textContent, "Tool call failed: deploy (staging) site", "prefix constant + host title verbatim, no status/kind suffix");
    const glyph = notices[0].querySelector(".tool-failure-glyph")!;
    assert.ok(glyph, "glyph span present");
    assert.equal(glyph.getAttribute("aria-hidden"), "true", "decorative glyph is hidden from the a11y tree");
    assert.equal(glyph.textContent, "✗", "U+2717 glyph — reads without color in high contrast");
  });

  it("a tool that fails while visible keeps its notice on Hide and restores the patched row on unhide (CR-01)", () => {
    const r = renderer();
    mountTool(r, "v1", { status: "running", title: "deploy site", html: "<p>out</p>" });
    patchTool(r, "v1", { status: "failed", title: "deploy site", html: "<p>boom</p>" }, 11);
    assert.equal(toolRowsIn(r).length, 1, "the full row is still shown");
    assert.ok(toolRowsIn(r)[0].querySelector(".status-failed"), "the visible row already shows failed");

    hideTools(r);
    assert.equal(toolRowsIn(r).length, 0, "no full tool row under Hide");
    const notices = noticeRows(r);
    assert.equal(notices.length, 1, "a call that failed while shown surfaces its notice on Hide");
    assert.equal(notices[0].dataset.id, "v1");
    assert.equal(notices[0].querySelector(".tool-failure-text")!.textContent, "Tool call failed: deploy site");

    unhideTools(r);
    assert.equal(noticeRows(r).length, 0, "notices clear on unhide");
    const row = toolRowsIn(r)[0];
    assert.equal(row.dataset.id, "v1");
    assert.equal(row.querySelector(".status-failed")!.textContent, " — failed", "unhide restores the patched failed status");
    assert.equal(row.querySelector(".content")!.innerHTML, "<p>boom</p>", "unhide restores the patched content");
  });

  it("a tool that goes failed → done while visible mounts no notice on Hide (CR-01)", () => {
    const r = renderer();
    mountTool(r, "v2", { status: "failed", title: "job" });
    patchTool(r, "v2", { status: "done" }, 12);
    hideTools(r);
    assert.equal(noticeRows(r).length, 0, "the retained copy is done — no phantom failure notice");
    unhideTools(r);
    assert.ok(toolRowsIn(r)[0].querySelector(".status-done"), "unhide restores the patched done status");
  });

  it("a running hidden tool that patches to failed mounts exactly one notice (SC-3 timing 2)", () => {
    const r = renderer();
    mountTool(r, "h1", { status: "running" });
    hideTools(r);
    assert.equal(noticeRows(r).length, 0, "running call: no notice yet");
    patchTool(r, "h1", { status: "failed" });
    const notices = noticeRows(r);
    assert.equal(notices.length, 1, "exactly one notice on patch-while-hidden failure");
    assert.equal(notices[0].dataset.id, "h1");
    assert.equal(notices[0].querySelector(".tool-failure-text")!.textContent, "Tool call failed: Tool h1");
  });

  it("a failed tool appended while hidden mounts exactly one notice (SC-3 timing 3)", () => {
    const r = renderer();
    hideTools(r);
    mountTool(r, "h2", { status: "failed" }, 5);
    const notices = noticeRows(r);
    assert.equal(notices.length, 1, "exactly one notice for a failed arrival under hidden");
    assert.equal(notices[0].dataset.id, "h2");
  });

  it("repeated patches of the same hidden failed id update the SAME notice — never duplicate", () => {
    const r = renderer();
    mountTool(r, "h1", { status: "failed", title: "first title" });
    hideTools(r);
    const first = noticeRows(r)[0];
    patchTool(r, "h1", { status: "failed", title: "renamed title" }, 11);
    const notices = noticeRows(r);
    assert.equal(notices.length, 1, "still exactly one notice (keyed handle)");
    assert.equal(notices[0], first, "the same notice node updates in place");
    assert.equal(first.querySelector(".tool-failure-text")!.textContent, "Tool call failed: renamed title", "title follows the patch");
  });

  it("a hidden failed tool that patches to done loses its notice", () => {
    const r = renderer();
    mountTool(r, "h1", { status: "failed" });
    hideTools(r);
    assert.equal(noticeRows(r).length, 1);
    patchTool(r, "h1", { status: "done" }, 12);
    assert.equal(noticeRows(r).length, 0, "status no longer failed — notice removed");
  });

  it("unhide removes every notice and mounts the full failed row with its normal suffix", () => {
    const r = renderer();
    mountTool(r, "f1", { status: "failed" });
    hideTools(r);
    assert.equal(noticeRows(r).length, 1);
    unhideTools(r);
    assert.equal(noticeRows(r).length, 0, "notices gone on unhide");
    const rows = toolRowsIn(r);
    assert.equal(rows.length, 1, "the full .row.tool is back");
    assert.equal(rows[0].dataset.id, "f1");
    assert.equal(rows[0].querySelector(".status-failed")!.textContent, " — failed", "normal B15 status suffix on the full row");
  });

  it("multiple failed hidden tools each get their own notice, in arrival order", () => {
    const r = renderer();
    mountTool(r, "f1", { status: "failed" }, 2);
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "append", item: { type: "user", id: "u1", text: "mid" } } });
    mountTool(r, "f2", { status: "failed" }, 4);
    hideTools(r);
    const notices = noticeRows(r);
    assert.equal(notices.length, 2, "one notice per failed id");
    assert.deepEqual(
      r.rows().map((e) => e.dataset.id),
      ["f1", "u1", "f2"],
      "each notice sits in its tool's timeline position",
    );
  });

  it("the tool toggle still applies while reasoning is Hide (independent flags, one subscription)", () => {
    const r = renderer();
    mountTool(r, "f1", { status: "failed" });
    setReasoning(r, "hide");
    hideTools(r);
    assert.equal(toolRowsIn(r).length, 0, "tool rows hide under reasoning-Hide");
    assert.equal(noticeRows(r).length, 1, "the failure notice still mounts");
    unhideTools(r);
    assert.equal(noticeRows(r).length, 0, "notices clear on unhide");
    assert.equal(toolRowsIn(r).length, 1, "the full row is back");
  });

  it("a tool appended while hidden re-mounts in its true arrival position on unhide", () => {
    const r = renderer();
    mountTool(r, "t1"); // seq 0
    hideTools(r);
    r.receive({ t: "op", chatId: "c", rev: 5, op: { kind: "append", item: { type: "user", id: "u1", text: "mid" } } });
    mountTool(r, "t2", {}, 6);
    unhideTools(r);
    assert.deepEqual(r.rows().map((e) => e.dataset.id), ["t1", "u1", "t2"], "arrival order survives the hidden append");
  });

  it("a tool that failed while hidden runs the mount-time failure policy exactly once on unhide", () => {
    const r = renderer();
    mountTool(r, "t1"); // running, no marker consumed while hidden
    hideTools(r);
    patchTool(r, "t1", { status: "failed" });
    unhideTools(r);
    const row = toolRowsIn(r)[0];
    assert.equal(row.classList.contains("open"), true, "autoOpenOnFailure fires on the full-row mount under Auto-collapse");
    (row.querySelector(".tool-toggle") as Element).click();
    assert.equal(row.classList.contains("open"), false, "explicit collapse");
    patchTool(r, "t1", { status: "failed" }, 13);
    assert.equal(toolRowsIn(r)[0].classList.contains("open"), false, "never re-forced after the explicit choice");
  });
});

describe("tool-call display modes (33-03 SC-3, D-05/B15)", () => {
  function mountTool(r: ReturnType<typeof renderer>, id: string, over: Record<string, unknown> = {}, rev = 2): void {
    r.receive({ t: "op", chatId: "c", rev, op: { kind: "append", item: { type: "tool", id, toolCallId: `tc-${id}`, title: `Tool ${id}`, kind: "bash", status: "running", html: "<p>out</p>", ...over } } });
  }

  function patchTool(r: ReturnType<typeof renderer>, id: string, over: Record<string, unknown> = {}, rev = 10): void {
    r.receive({ t: "op", chatId: "c", rev, op: { kind: "patch", id, patch: { type: "tool", id, toolCallId: `tc-${id}`, title: `Tool ${id}`, kind: "bash", ...over } } });
  }

  function rowById(r: ReturnType<typeof renderer>, id: string): Element | undefined {
    return r.root.find((e) => e.dataset.id === id);
  }

  function toolRowsIn(r: ReturnType<typeof renderer>): Element[] {
    return findAll(r.root, "tool");
  }

  function isOpen(row: Element | undefined): boolean | undefined {
    return row?.classList.contains("open");
  }

  it("Auto-collapse keeps a running tool row folded — the row's own default, now a locked mode", () => {
    const r = renderer();
    mountTool(r, "t1", { status: "running" });
    const row = toolRowsIn(r)[0];
    assert.equal(isOpen(row), false);
    assert.equal(row.querySelector(".tool-toggle")!.getAttribute("aria-expanded"), "false");
    assert.equal(row.querySelector(".tool-body")!.getAttribute("hidden"), "", "body hidden");
  });

  it("auto → collapsed → show re-resolves through the SAME row; hide → auto re-mounts it folded", () => {
    const r = renderer();
    mountTool(r, "t1", { status: "done", html: "<p>out</p>" });
    const first = toolRowsIn(r)[0];
    assert.equal(isOpen(first), false);
    setTools(r, "collapsed");
    assert.equal(toolRowsIn(r)[0], first, "identity preserved under auto → collapsed");
    assert.equal(isOpen(first), false);
    setTools(r, "show");
    assert.equal(toolRowsIn(r)[0], first, "identity preserved under collapsed → show");
    assert.equal(isOpen(first), true, "expanded under Show");
    assert.equal(first.querySelector(".tool-body")!.getAttribute("hidden"), null, "body shown");
    setTools(r, "hide");
    assert.equal(toolRowsIn(r).length, 0, "unmounted under Hide");
    setTools(r, "auto");
    const reMounted = toolRowsIn(r)[0];
    assert.notEqual(reMounted, first, "unhide is a fresh mount (dispose-both design)");
    assert.equal(isOpen(reMounted), false, "folded again under Auto-collapse");
  });

  it("a tool appended under Show mounts expanded; under Collapsed it mounts folded", () => {
    const shown = renderer();
    setTools(shown, "show");
    mountTool(shown, "s1", { status: "done" });
    assert.equal(isOpen(toolRowsIn(shown)[0]), true, "mounted expanded under Show");
    const folded = renderer();
    setTools(folded, "collapsed");
    mountTool(folded, "c1", { status: "running" });
    assert.equal(isOpen(toolRowsIn(folded)[0]), false, "mounted folded under Collapsed");
  });

  it("an explicit open under Collapsed expands that row only and survives every mode, including the hide re-mount (D-05)", () => {
    const r = renderer();
    mountTool(r, "t1", { status: "done" }, 2);
    mountTool(r, "t2", { status: "done" }, 3);
    const [a, b] = toolRowsIn(r);
    setTools(r, "collapsed");
    (a.querySelector(".tool-toggle") as Element).click(); // explicit open under Collapsed
    assert.equal(isOpen(a), true, "explicit open");
    assert.equal(isOpen(b), false, "the sibling stays folded");
    for (const mode of ["show", "hide", "auto", "collapsed"] as const) setTools(r, mode);
    assert.equal(isOpen(rowById(r, "t1")), true, "explicit open survives the full cycle");
    assert.equal(isOpen(rowById(r, "t2")), false, "the no-choice row follows the mode (collapsed)");
  });

  it("an explicit collapse under Show survives every later mode", () => {
    const r = renderer();
    mountTool(r, "t1", { status: "done" });
    setTools(r, "show");
    const row = rowById(r, "t1")!;
    (row.querySelector(".tool-toggle") as Element).click();
    assert.equal(isOpen(row), false, "explicit collapse under Show");
    for (const mode of ["hide", "auto", "collapsed", "show"] as const) setTools(r, mode);
    assert.equal(isOpen(rowById(r, "t1")), false, "still folded under Show after the full cycle");
  });

  it("a failure under Auto-collapse opens once (B15); under Collapsed it stays folded and under Show the mode keeps it open", () => {
    const auto = renderer();
    mountTool(auto, "f1", { status: "running" });
    patchTool(auto, "f1", { status: "failed" });
    assert.equal(isOpen(toolRowsIn(auto)[0]), true, "B15: the first failure under Auto opens");

    const folded = renderer();
    setTools(folded, "collapsed");
    mountTool(folded, "f1", { status: "running" });
    patchTool(folded, "f1", { status: "failed" });
    const row = toolRowsIn(folded)[0];
    assert.equal(isOpen(row), false, "a failure under Collapsed stays folded");
    assert.equal(row.querySelector(".status-failed")!.textContent, " — failed", "the folded head still shows the failure");

    const shown = renderer();
    setTools(shown, "show");
    mountTool(shown, "f1", { status: "running" });
    patchTool(shown, "f1", { status: "failed" });
    assert.equal(isOpen(toolRowsIn(shown)[0]), true, "Show keeps it open by mode, not by policy");
  });

  it("a failure under Show consumes nothing: the first failure that arrives under Auto still opens once", () => {
    const r = renderer();
    setTools(r, "show");
    mountTool(r, "f1", { status: "failed" }); // open by mode; the one-shot must not fire
    patchTool(r, "f1", { status: "done" });
    setTools(r, "hide");
    setTools(r, "auto");
    assert.equal(isOpen(toolRowsIn(r)[0]), false, "done row re-mounts folded under Auto");
    patchTool(r, "f1", { status: "failed" });
    assert.equal(isOpen(toolRowsIn(r)[0]), true, "B15 fires for the first failure under Auto");
    patchTool(r, "f1", { status: "failed" }, 11);
    (toolRowsIn(r)[0].querySelector(".tool-toggle") as Element).click();
    assert.equal(isOpen(toolRowsIn(r)[0]), false, "explicit collapse sticks");
  });

  it("the tool mode cycles independently of the reasoning mode (one subscription, two states)", () => {
    const r = renderer();
    mountTool(r, "t1", { status: "done" }, 2);
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "append", item: { type: "thought", id: "th1", html: "<p>x</p>", createdAt: Date.now() - 3000, endedAt: Date.now() - 1000 } } });
    setTools(r, "show");
    assert.equal(isOpen(toolRowsIn(r)[0]), true, "tool body open under Show");
    assert.equal(modeStatus(r, "reasoning"), "Reasoning: Auto-collapse", "the reasoning mode did not move");
    assert.equal(isOpen(rowById(r, "th1")), false, "the finished thought stays folded under its own Auto-collapse");
    setReasoning(r, "show");
    assert.equal(isOpen(rowById(r, "th1")), true, "reasoning expanded by its own toggle");
    assert.equal(modeStatus(r, "tool"), "Tool calls: Show", "the tool mode did not move");
  });
});

describe("chatVisibility host defaults", () => {
  const pristine: VisibilityKey = { chatId: "c3", scope: "root" };

  it("a fresh key starts from the adopted defaults", () => {
    const store = new ChatVisibility();
    assert.equal(store.setDefaults({ reasoningMode: "collapsed", toolMode: "hide" }), false, "no state existed");
    assert.equal(store.reasoningMode(pristine), "collapsed");
    assert.equal(store.toolMode(pristine), "hide");
    assert.equal(store.toolMode(root), "hide", "every key reads the same defaults");
  });

  it("a key still at the previous defaults is moved and its subscriber hears the new state once", () => {
    const store = new ChatVisibility();
    store.setDefaults({ reasoningMode: "collapsed", toolMode: "hide" });
    assert.equal(store.reasoningMode(root), "collapsed", "the key is read under the first defaults");
    const events: { reasoningMode: string; toolMode: string }[] = [];
    store.subscribe(root, (state) => { events.push({ ...state }); });
    assert.equal(store.setDefaults({ reasoningMode: "auto", toolMode: "show" }), true);
    assert.equal(store.reasoningMode(root), "auto");
    assert.equal(store.toolMode(root), "show");
    assert.deepEqual(events, [{ reasoningMode: "auto", toolMode: "show" }]);
  });

  it("a key cycled in either slot keeps BOTH modes and hears nothing", () => {
    const store = new ChatVisibility();
    assert.equal(store.reasoningMode(root), "auto");
    store.setDefaults({ reasoningMode: "show", toolMode: "hide" });
    store.cycleToolMode(root); // hide → auto
    assert.equal(store.reasoningMode(root), "show", "followed before the cycle");
    assert.equal(store.toolMode(root), "auto");
    const events: VisibilityMode[] = [];
    store.subscribe(root, (state) => { events.push(state.reasoningMode); });
    store.subscribe(other, (state) => { events.push(state.toolMode); });
    assert.equal(store.setDefaults({ reasoningMode: "collapsed", toolMode: "collapsed" }), false);
    assert.equal(store.reasoningMode(root), "show", "the untouched slot keeps its mode too");
    assert.equal(store.toolMode(root), "auto");
    assert.deepEqual(events, []);
  });

  it("a key the user cycled keeps its modes even when the cycle landed on the defaults", () => {
    const store = new ChatVisibility();
    store.setDefaults({ reasoningMode: "show", toolMode: "hide" });
    for (let i = 0; i < 4; i++) store.cycleToolMode(root); // a full cycle from hide
    assert.equal(store.toolMode(root), "hide", "back at the previous defaults");
    store.setDefaults({ reasoningMode: "collapsed", toolMode: "collapsed" });
    assert.equal(store.toolMode(root), "hide", "an explicit choice is not rewritten");
    assert.equal(store.reasoningMode(root), "show");
    assert.equal(store.toolMode(pristine), "collapsed", "an untouched key follows");
  });

  it("a malformed or absent incoming field becomes auto", () => {
    const store = new ChatVisibility();
    store.setDefaults({ reasoningMode: "collapsed", toolMode: "hide" });
    assert.equal(store.reasoningMode(root), "collapsed", "the stored key sits at the previous defaults");
    assert.equal(store.setDefaults({ reasoningMode: "bogus", toolMode: "hide" }), true, "the stored key follows");
    assert.equal(store.reasoningMode(pristine), "auto", "a malformed field");
    assert.equal(store.toolMode(pristine), "hide", "the valid field");
    assert.equal(store.setDefaults({ toolMode: null }), true, "auto/hide → auto/auto is a change");
    assert.equal(store.reasoningMode(root), "auto", "an absent field");
    assert.equal(store.toolMode(root), "auto", "a null field");
    assert.equal(store.setDefaults({}), false, "auto/auto again");
  });

  it("the same defaults again are a no-op: false, no notification; a different value still moves", () => {
    const store = new ChatVisibility();
    store.setDefaults({ reasoningMode: "collapsed", toolMode: "hide" });
    assert.equal(store.reasoningMode(root), "collapsed", "the scope sits at the defaults");
    let calls = 0;
    store.subscribe(root, () => { calls++; });
    assert.equal(store.setDefaults({ reasoningMode: "collapsed", toolMode: "hide" }), false);
    assert.equal(calls, 0, "an unchanged push notifies nobody");
    assert.equal(store.setDefaults({ reasoningMode: "collapsed", toolMode: "show" }), true);
    assert.equal(calls, 1, "a changed push still moves the scope once");
    assert.equal(store.toolMode(root), "show");
  });

  it("auto is a legal default: a scope at show follows a push back to auto", () => {
    const store = new ChatVisibility();
    store.setDefaults({ reasoningMode: "show", toolMode: "hide" });
    assert.equal(store.reasoningMode(root), "show");
    assert.equal(store.setDefaults({ reasoningMode: "auto", toolMode: "auto" }), true);
    assert.equal(store.reasoningMode(root), "auto");
    assert.equal(store.toolMode(root), "auto");
  });

  it("setDefaults creates no state for a key that was never read", () => {
    const store = new ChatVisibility();
    let calls = 0;
    store.subscribe(pristine, () => { calls++; });
    store.setDefaults({ reasoningMode: "hide", toolMode: "hide" });
    assert.equal(calls, 0, "a never-read key has no state to move or notify");
    assert.equal(store.setDefaults({ reasoningMode: "collapsed", toolMode: "collapsed" }), false);
    assert.equal(calls, 0);
    assert.equal(store.reasoningMode(pristine), "collapsed", "first read starts from the latest defaults");
    assert.equal(store.setDefaults({ reasoningMode: "hide", toolMode: "hide" }), true, "the read created the state");
  });
});

describe("renderer adopts host display defaults", () => {
  const labels = (r: ReturnType<typeof renderer>): string[] =>
    [modeStatus(r, "reasoning"), modeStatus(r, "tool")];

  it("view show-chat with displayDefaults seeds both toggle labels", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", displayDefaults: { reasoningMode: "collapsed", toolMode: "hide" } });
    assert.deepEqual(labels(r), ["Reasoning: Collapsed", "Tool calls: Hide"]);
  });

  it("view show-child with displayDefaults seeds the child pair", () => {
    const r = renderer(false);
    r.receive(childView({ displayDefaults: { reasoningMode: "show", toolMode: "collapsed" } }));
    assert.deepEqual(labels(r), ["Reasoning: Show", "Tool calls: Collapsed"]);
  });

  it("a session-meta with displayDefaults for another chat than the mounted one still adopts them and patches nothing else", () => {
    const r = renderer();
    r.receive({ t: "session-meta", chatId: "other", bannerTitle: "Foreign title", usage: null, displayDefaults: { reasoningMode: "collapsed", toolMode: "show" } });
    const titleText = r.root.find((e) => e.className.includes("banner-title-text"))!;
    assert.equal(titleText.textContent, "", "the foreign meta patched no header field");
    assert.deepEqual(labels(r), ["Reasoning: Collapsed", "Tool calls: Show"], "the mounted chat sat at the previous defaults and followed");
    selectReasoning(r, "show");
    selectTools(r, "hide");
    assert.deepEqual(labels(r), ["Reasoning: Show", "Tool calls: Hide"]);
    r.receive({ t: "view", view: "show-chat", chatId: "other", cwd: "/ws" });
    assert.deepEqual(labels(r), ["Reasoning: Collapsed", "Tool calls: Show"], "the other chat starts from the adopted defaults");
  });

  it("a session-meta without the field leaves the defaults alone", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", displayDefaults: { reasoningMode: "collapsed", toolMode: "hide" } });
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "T", usage: null });
    selectReasoning(r, "show");
    selectTools(r, "auto");
    assert.deepEqual(labels(r), ["Reasoning: Show", "Tool calls: Auto-collapse"], "selection from collapsed / hide");
    assert.equal(modeStatus(r, "reasoning"), "Reasoning: Show");
  });

  it("a session-meta whose displayDefaults is not an object leaves the defaults alone", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", displayDefaults: { reasoningMode: "collapsed", toolMode: "hide" } });
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "T", usage: null, displayDefaults: null });
    selectReasoning(r, "show");
    selectTools(r, "auto");
    assert.deepEqual(labels(r), ["Reasoning: Show", "Tool calls: Auto-collapse"], "selection from the untouched collapsed / hide");
  });

  it("a view with a malformed field starts that toggle at auto", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", displayDefaults: { reasoningMode: "bogus", toolMode: "show" } });
    assert.deepEqual(labels(r), ["Reasoning: Auto-collapse", "Tool calls: Show"]);
  });

  it("adopting defaults re-resolves mounted rows and never posts a frame", () => {
    const r = renderer();
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "tool", id: "t1", toolCallId: "tc-t1", title: "T1", kind: "bash", status: "done" } } });
    const row = r.rows().find((e) => e.dataset.id === "t1")!;
    assert.equal(row.classList.contains("open"), false);
    const before = r.sent.length;
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "T", usage: null, displayDefaults: { reasoningMode: "auto", toolMode: "show" } });
    assert.equal(r.rows().find((e) => e.dataset.id === "t1"), row, "re-resolved through the same element");
    assert.equal(row.classList.contains("open"), true, "the untouched scope follows to show");
    assert.equal(r.sent.length, before, "adoption is not a user cycle");
  });
});

/** Every `ui/display-mode` frame the renderer posted, as plain data. */
function cycles(r: ReturnType<typeof renderer>): { kind: string; mode: string }[] {
  return JSON.parse(JSON.stringify(r.sent.filter((m) => m.command === "ui/display-mode")));
}

describe("visibility toggles report every cycle to the host", () => {
  it("choosing Collapsed under Reasoning sends the same intent the old cycle produced", () => {
    const r = renderer();
    const before = r.sent.length;
    viewMenuToggle(r).click();
    assert.equal(r.sent.length, before, "opening the menu posts nothing");
    optionOf(r, "reasoning", "collapsed").click();
    assert.equal(r.sent.length, before + 1, "no other host message from the selection");
    assert.deepEqual(cycles(r), [{ command: "ui/display-mode", kind: "reasoning", mode: "collapsed" }]);
  });

  it("selecting the modes in order posts collapsed, show, hide, auto", () => {
    const r = renderer();
    for (const mode of ["collapsed", "show", "hide", "auto"] as const) selectReasoning(r, mode);
    assert.deepEqual(
      cycles(r).map((m) => m.mode),
      ["collapsed", "show", "hide", "auto"],
    );
    assert.deepEqual(cycles(r).map((m) => m.kind), ["reasoning", "reasoning", "reasoning", "reasoning"]);
  });

  it("selecting the already-checked mode posts nothing", () => {
    const r = renderer();
    viewMenuToggle(r).click();
    optionOf(r, "reasoning", "auto").click();
    assert.deepEqual(cycles(r), []);
    assert.equal(currentMode(r, "reasoning"), "auto");
  });

  it("the tool group reports kind tool and leaves reasoning alone", () => {
    const r = renderer();
    selectTools(r, "collapsed");
    selectTools(r, "show");
    assert.deepEqual(cycles(r), [
      { command: "ui/display-mode", kind: "tool", mode: "collapsed" },
      { command: "ui/display-mode", kind: "tool", mode: "show" },
    ]);
    assert.equal(currentMode(r, "reasoning"), "auto");
  });

  it("the child strip's menu reports the child scope's resulting mode", () => {
    const r = renderer(false);
    r.receive(childView({ chatId: "a", childId: "c1" }));
    selectTools(r, "collapsed");
    selectReasoning(r, "collapsed");
    assert.deepEqual(cycles(r), [
      { command: "ui/display-mode", kind: "tool", mode: "collapsed" },
      { command: "ui/display-mode", kind: "reasoning", mode: "collapsed" },
    ]);
    assert.equal(modeStatus(r, "tool"), "Tool calls: Collapsed");
  });

  it("adopting defaults — a view post or a session-meta carrying displayDefaults — never posts ui/display-mode", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", displayDefaults: { reasoningMode: "collapsed", toolMode: "hide" } });
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "T", usage: null, displayDefaults: { reasoningMode: "show", toolMode: "show" } });
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
    assert.deepEqual(cycles(r), [], "no feedback loop");
    const other = renderer(false);
    other.receive(childView({ displayDefaults: { reasoningMode: "hide", toolMode: "show" } }));
    assert.deepEqual(cycles(other), []);
  });

  it("interplay: a cycled scope keeps its mode through the push its own cycle causes; an untouched scope follows; neither posts", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "a", cwd: "/ws" });
    r.receive(childView({ chatId: "a", childId: "c1" })); // visit a child scope of A
    r.receive({ t: "view", view: "show-chat", chatId: "a", cwd: "/ws" }); // back to A's root
    assert.deepEqual(cycles(r), []);
    selectTools(r, "collapsed"); // root tool: auto → collapsed
    assert.deepEqual(cycles(r), [{ command: "ui/display-mode", kind: "tool", mode: "collapsed" }]);
    // The host's answer to that cycle carries a value A's root was NOT cycled to.
    r.receive({ t: "session-meta", chatId: "a", bannerTitle: "A", usage: null, displayDefaults: { reasoningMode: "auto", toolMode: "show" } });
    assert.equal(modeStatus(r, "tool"), "Tool calls: Collapsed", "A's root keeps its mode");
    assert.deepEqual(cycles(r).length, 1, "the adoption posted nothing");
    r.receive(childView({ chatId: "a", childId: "c1" }));
    assert.equal(modeStatus(r, "tool"), "Tool calls: Show", "the untouched child scope follows");
    assert.equal(modeStatus(r, "reasoning"), "Reasoning: Auto-collapse");
    assert.equal(cycles(r).length, 1);
  });
});
