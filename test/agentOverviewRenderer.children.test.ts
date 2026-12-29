// 06.3-04 Task 2 (AO-08/AO-10): the overview renderer — keyed in-place card
// patching (§11.4), roving focus + §14.3 keyboard model, rename (§10.2),
// card-local close confirmation (§10.4), counts line (§6.4), §13 states —
// through the shared fakeDom harness booting the compiled overview bundle.

import assert from "node:assert/strict";
import { overviewRenderer, type Element as FakeElement } from "./support/fakeDom.js";
import type { CardSummary, OverviewSnapshot } from "../src/agentOverview/contract.js";
import { workingCard as card, overviewSnapshot, snapshotOf } from "./support/overviewFixtures.js";

function snap(rev: number, cards: readonly CardSummary[], extra: Partial<OverviewSnapshot> = {}): OverviewSnapshot {
  return {
    overviewRev: rev,
    selection: { t: "none" },
    cards,
    counts: { open: cards.length },
    ...extra,
  };
}

type R = ReturnType<typeof overviewRenderer>;

/** User intents only — the boot-time overview/ready and the §14.4 local-UI
 * belt-2 signal (a UI-state fact, not an action) are filtered out. */
function intents(r: R): Record<string, unknown>[] {
  return r.sent.filter((m) => m.command !== "overview/ready" && m.command !== "overview/local-ui");
}

function localUiSignals(r: R): boolean[] {
  return r.sent.filter((m) => m.command === "overview/local-ui").map((m) => (m as { open: boolean }).open);
}

function listEl(r: R): FakeElement {
  const el = r.root.find((e) => e.dataset.role === "overview-list");
  assert.ok(el, "card list mounted");
  return el!;
}

function cardItems(r: R): FakeElement[] {
  return listEl(r).children.filter((c) => c.dataset.chatId !== undefined && c.dataset.chatId !== "");
}

function mainButton(r: R, chatId: string): FakeElement {
  const item = cardItems(r).find((c) => c.dataset.chatId === chatId);
  assert.ok(item, `card ${chatId} mounted`);
  const btn = item!.find((c) => c.classList.contains("card-main"));
  assert.ok(btn, `card ${chatId} activation button`);
  return btn!;
}

function countsLine(r: R): FakeElement {
  const el = r.root.find((e) => e.dataset.role === "overview-counts");
  assert.ok(el, "counts line mounted");
  return el!;
}

function countsText(r: R): FakeElement {
  const el = countsLine(r).find((e) => e.classList.contains("overview-counts-text"));
  assert.ok(el, "counts text mounted");
  return el!;
}

function nextInputButton(r: R): FakeElement {
  const el = countsLine(r).find((e) => e.classList.contains("overview-next-input"));
  assert.ok(el, "next-input button mounted");
  return el!;
}

function texts(el: FakeElement): string {
  // concatenated visible text (skip aria-hidden dots have no text anyway)
  const walk = (e: FakeElement): string =>
    (e.textContent ?? "") + e.children.map(walk).join("");
  return walk(el);
}

// 21-02 (OVER-01..04, INSP-05): nested child rows, the disclosure chevron,
// the roving interleave, hidden-attribute collapse and the additive counts.
type Row = Partial<import("../src/agentOverview/contract.js").ChildRowSummary>;

function crow(childId: string, extra: Row = {}) {
  return {
    childId,
    title: `Child ${childId}`,
    stateLabel: "Running",
    workStateTag: "running",
    errorTag: false,
    unread: false,
    needsInput: false,
    cancelPermitted: false,
    depth: 1,
    ancestorTitles: [],
    ancestorIds: [],
    hidden: false,
    ...extra,
  } as import("../src/agentOverview/contract.js").ChildRowSummary;
}

/** Depth-first class walk — child rows live inside the owning card's
 * subtree now, not as loose list siblings. */
function descendants(el: FakeElement, cls: string): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (e: FakeElement): void => {
    for (const c of e.children) {
      if (c.classList.contains(cls)) out.push(c);
      walk(c);
    }
  };
  walk(el);
  return out;
}

function rowItems(r: R, chatId: string): FakeElement[] {
  const item = cardItems(r).find((c) => c.dataset.chatId === chatId);
  assert.ok(item, `card ${chatId} mounted`);
  return descendants(item!, "child-row");
}

function allRowItems(r: R): FakeElement[] {
  return cardItems(r).flatMap((c) => descendants(c, "child-row"));
}
describe("agentOverviewRenderer nested child rows (21-02)", () => {
  it("renders rows with every fact: label, dots, authorized cancel, aria (OVER-01)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", {
      children: [
        crow("c1"),
        crow("c2", {
          title: "Deep", stateLabel: "Idle · error", errorTag: true, depth: 2,
          ancestorTitles: ["Child c1"], unread: true, needsInput: true, cancelPermitted: true,
          description: "deep work", sessionId: "s2",
        }),
      ],
    })]) });
    const rows = allRowItems(r);
    assert.equal(rows.length, 2);
    assert.ok(cardItems(r)[0].contains(rows[0]!), "child rows render inside the owning card");
    assert.ok(cardItems(r)[0].find((c) => c.classList.contains("card-children")), "card-children container present");
    assert.deepEqual(rows.map((el) => el.dataset.childId), ["c1", "c2"], "announcement order");
    const deep = rows[1]!;
    assert.ok(deep.className.includes("indent-2"), "indent class by depth");
    assert.ok(deep.className.includes("error"), "error outcome class");
    assert.equal(deep.getAttribute("aria-level"), "3");
    assert.equal(deep.title, "Child c1 › Deep", "full ancestor path in tooltip");
    assert.equal(deep.getAttribute("aria-description"), "Child c1 › Deep");
    const btn = deep.children.find((c) => c.classList.contains("child-row-main"))!;
    const label = btn.getAttribute("aria-label") ?? "";
    assert.ok(label.includes("Idle · error") && label.includes("needs input") && label.includes("new activity"));
    assert.ok(deep.children.find((c) => c.classList.contains("child-cancel")), "authorized cancel rendered");
    assert.ok(!rows[0]!.children.find((c) => c.classList.contains("child-cancel")), "unauthorized: no cancel chrome");
  });

  it("no disclosure for a childless card; disclosure renders with aria-expanded (E1 empty)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a"), card("b", { children: [crow("c1")] })]) });
    const itemA = cardItems(r).find((c) => c.dataset.chatId === "a")!;
    assert.ok(!itemA.find((c) => c.classList.contains("card-disclosure")), "no chevron, no 'no children' copy");
    const itemB = cardItems(r).find((c) => c.dataset.chatId === "b")!;
    const chevron = itemB.find((c) => c.classList.contains("card-disclosure"))!;
    assert.ok(chevron, "chevron is a sibling of the activation button");
    assert.equal(chevron.getAttribute("aria-expanded"), "true");
  });

  it("Enter on the disclosure posts overview/toggle-expand; rows post select-child; cancel needs inline confirmation (dm5)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: [crow("c1", { cancelPermitted: true })] })]) });
    const item = cardItems(r).find((c) => c.dataset.chatId === "a")!;
    const chevron = item.find((c) => c.classList.contains("card-disclosure"))!;
    chevron.dispatch("keydown", { key: "Enter", preventDefault: () => {} });
    const row = allRowItems(r)[0]!;
    row.children.find((c) => c.classList.contains("child-row-main"))!.dispatch("keydown", { key: "Enter", preventDefault: () => {} });
    row.children.find((c) => c.classList.contains("child-cancel"))!.click();
    assert.deepEqual(intents(r), [
      { command: "overview/toggle-expand", chatId: "a", childId: "c1" },
      { command: "overview/select-child", chatId: "a", childId: "c1" },
    ], "a single cancel click posts nothing yet");
    const confirm = row.children.find((c) => c.classList.contains("child-cancel-confirm"));
    assert.ok(confirm, "inline confirmation revealed on the row");
    assert.ok(!row.children.find((c) => c.classList.contains("child-cancel")), "button replaced — never both at once");
    confirm!.children.find((c) => c.classList.contains("child-cancel-confirm-stop"))!.click();
    assert.deepEqual(intents(r), [
      { command: "overview/toggle-expand", chatId: "a", childId: "c1" },
      { command: "overview/select-child", chatId: "a", childId: "c1" },
      { command: "overview/child-cancel", chatId: "a", childId: "c1" },
    ]);
  });

  it("an open child cancel confirmation counts as local UI; Keep closes it and posts nothing (dm5, AO-16)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: [crow("c1", { cancelPermitted: true })] })]) });
    const row = allRowItems(r)[0]!;
    row.children.find((c) => c.classList.contains("child-cancel"))!.click();
    assert.deepEqual(localUiSignals(r), [true], "open confirmation is overview-local UI");
    const confirm = row.children.find((c) => c.classList.contains("child-cancel-confirm"))!;
    confirm.children.find((c) => c.classList.contains("child-cancel-confirm-keep"))!.click();
    assert.deepEqual(intents(r), [], "Keep posts no cancel intent");
    assert.ok(!row.children.find((c) => c.classList.contains("child-cancel-confirm")), "confirmation closed");
    assert.ok(row.children.find((c) => c.classList.contains("child-cancel")), "cancel button restored");
    assert.deepEqual(localUiSignals(r), [true, false], "local-UI closed reaches the host");
  });

  it("browser surface: a cancel-capable row renders no cancel or confirmation and posts no child-cancel (56-17)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", {
      children: [crow("c1", { cancelPermitted: true })],
    })], { surface: "browser" }) });
    const row = allRowItems(r)[0]!;
    assert.ok(!row.children.find((c) => c.classList.contains("child-cancel")), "no row cancel in the browser");
    assert.deepEqual(descendants(row, "child-cancel-confirm"), [], "no confirmation either");
    // Every clickable control in the row: none of them may reach the refused intent.
    for (const el of descendants(row, "button")) el.click();
    assert.ok(!intents(r).some((m) => m.command === "overview/child-cancel"), "no refused intent on click");
  });

  it("browser surface survives a rev bump: a native cancel disappears and never returns (56-17)", () => {
    const r = overviewRenderer();
    const nativeCards = [card("a", { children: [crow("c1", { cancelPermitted: true })] })];
    r.receive({ t: "overview", snapshot: snap(1, nativeCards) });
    assert.ok(allRowItems(r)[0]!.children.find((c) => c.classList.contains("child-cancel")),
      "native mount keeps the shipped control");
    r.receive({ t: "overview", snapshot: snap(2, nativeCards, { surface: "browser" }) });
    const row = allRowItems(r)[0]!;
    assert.ok(!row.children.find((c) => c.classList.contains("child-cancel")), "stale cancel removed");
    assert.deepEqual(descendants(row, "child-cancel-confirm"), []);
    r.receive({ t: "overview", snapshot: snap(3, nativeCards, { surface: "browser" }) });
    assert.ok(!allRowItems(r)[0]!.children.find((c) => c.classList.contains("child-cancel")),
      "still absent on a later browser snapshot");
  });

  it("roving interleave: ArrowDown walks card → disclosure → rows → next card; exactly one tabindex=0", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { children: [crow("c1")] }),
      card("b"),
    ]) });
    const btnA = mainButton(r, "a");
    btnA.focus();
    const key = (el: FakeElement, k: string) => el.dispatch("keydown", { key: k, preventDefault: () => {} });
    key(btnA, "ArrowDown"); // → disclosure
    const chevron = cardItems(r)[0]!.find((c) => c.classList.contains("card-disclosure"))!;
    assert.strictEqual(r.document.activeElement, chevron);
    key(chevron, "ArrowDown"); // → row c1
    const rowBtn = allRowItems(r)[0]!.children.find((c) => c.classList.contains("child-row-main"))!;
    assert.strictEqual(r.document.activeElement, rowBtn);
    key(rowBtn, "ArrowDown"); // → card b
    const btnB = mainButton(r, "b");
    assert.strictEqual(r.document.activeElement, btnB);
    const chainEls = [btnA, chevron, rowBtn, btnB].map((el) => el.getAttribute("tabindex"));
    assert.deepEqual(chainEls, ["-1", "-1", "-1", "0"], "exactly one tabindex=0 in the chain");
    // menu button keeps its own tab-sequence slot (§14.3 precedent)
    assert.equal(cardItems(r)[0]!.find((c) => c.classList.contains("card-menu"))!.getAttribute("tabindex"), "0");
  });

  it("collapsing the focused row moves focus to the survivor, never activates (§14.3)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { children: [crow("c1")] }),
      card("b"),
    ]) });
    const rowBtn = allRowItems(r)[0]!.children.find((c) => c.classList.contains("child-row-main"))!;
    rowBtn.focus();
    r.receive({ t: "overview", snapshot: snap(2, [
      card("a", { children: [crow("c1", { hidden: true })] }),
      card("b"),
    ]) });
    assert.strictEqual(r.document.activeElement, mainButton(r, "b"), "next survivor takes focus");
    assert.deepEqual(intents(r), [], "focus fallback never posts an intent");
  });

  // 22-03 (IDLE-01/IDLE-02, AC-06): the per-parent idle disclosure — a real
  // tree ROW with its own chevron, count-only collapsed label carried
  // VERBATIM from the host, retained outcome labels on grouped rows.
  const idleGroupRow = () => ({
    ...crow("ig:root"),
    title: "Inactive subagents (2)",
    stateLabel: undefined,
    workStateTag: "idle",
    idleGroupId: "ig:root",
    idleGroup: { groupId: "ig:root", label: "Inactive subagents (2)", count: 2 },
  });

  /** Grouped fixture: one working row, one group row, two grouped rows with
   * retained outcome labels (idle ≠ success). Collapsed default (IDLE-02):
   * grouped rows hidden; expanded flips them host-side. */
  const groupedChildren = (collapsed: boolean) => [
    crow("c1"),
    idleGroupRow(),
    { ...crow("c2", { stateLabel: "Idle · finished", workStateTag: "idle", idleGroupId: "ig:root" }), hidden: collapsed },
    { ...crow("c3", { stateLabel: "Idle · error", errorTag: true, workStateTag: "idle", idleGroupId: "ig:root" }), hidden: collapsed },
  ];

  it("renders the idle-group row: chevron, host label verbatim, count-only — no aggregates on the group row (22-03)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: groupedChildren(true) })]) });
    const group = allRowItems(r).find((el) => el.dataset.childId === "ig:root")!;
    assert.ok(group, "group row is a real tree row (role=listitem)");
    const chevron = group.children.find((c) => c.classList.contains("child-row-disclosure"));
    assert.ok(chevron, "the group row owns its own chevron button");
    const btn = group.children.find((c) => c.classList.contains("child-row-main"))!;
    const text = texts(btn);
    assert.equal(text, "Inactive subagents (2)", "host label rendered once, never formatted");
    assert.equal(group.children.find((c) => c.classList.contains("child-state")), undefined,
      "group row has no separate state slot to duplicate the label");
    assert.ok(!text.includes("Idle ·"), "count only — no per-row outcome labels on the group row");
    assert.ok(!text.includes("new activity") && !text.includes("needs input"),
      "no unread/needs-input aggregates on the group row");
  });

  it("aria-expanded follows the host snapshot both ways; hidden-attribute collapse, identity survives (22-03)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: groupedChildren(true) })]) });
    const chevron = allRowItems(r).find((el) => el.dataset.childId === "ig:root")!
      .children.find((c) => c.classList.contains("child-row-disclosure"))!;
    assert.equal(chevron.getAttribute("aria-expanded"), "false", "collapsed by host snapshot");
    const c2Before = allRowItems(r).find((el) => el.dataset.childId === "c2")!;
    assert.ok(c2Before.hasAttribute("hidden"), "grouped row collapsed via hidden, never node removal");
    // host expands: grouped rows unhide
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { children: groupedChildren(false) })]) });
    assert.equal(chevron.getAttribute("aria-expanded"), "true", "expanded by host snapshot");
    const c2After = allRowItems(r).find((el) => el.dataset.childId === "c2")!;
    assert.strictEqual(c2After, c2Before, "same DOM node across the toggle");
    assert.ok(!c2After.hasAttribute("hidden"), "expanded grouped row visible");
  });

  it("Enter/Space on the group row posts the group-toggle intent; keyboard parity (22-03)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: groupedChildren(true) })]) });
    const group = allRowItems(r).find((el) => el.dataset.childId === "ig:root")!;
    const btn = group.children.find((c) => c.classList.contains("child-row-main")) as FakeElement;
    assert.ok(btn, "group row is focusable/selectable like any row");
    btn.dispatch("keydown", { key: "Enter", preventDefault: () => {} });
    btn.dispatch("keydown", { key: " ", preventDefault: () => {} });
    const chevron = group.children.find((c) => c.classList.contains("child-row-disclosure")) as FakeElement;
    chevron.dispatch("keydown", { key: "Enter", preventDefault: () => {} });
    assert.deepEqual(intents(r), [
      { command: "overview/toggle-idle-group", chatId: "a", childId: "ig:root" },
      { command: "overview/toggle-idle-group", chatId: "a", childId: "ig:root" },
      { command: "overview/toggle-idle-group", chatId: "a", childId: "ig:root" },
    ]);
  });

  it("261107-bpt: a live row that becomes inactive without a confirmed idle outcome drops its state slot (identity survives)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: [crow("c1"), crow("c2")] })]) });
    const stateSlot = (id: string): FakeElement | undefined => {
      const row = allRowItems(r).find((el) => el.dataset.childId === id)!;
      const btn = row.children.find((c) => c.classList.contains("child-row-main"))!;
      return btn.children.find((c) => c.classList.contains("child-state"));
    };
    assert.ok(stateSlot("c2") !== undefined, "the live row shows its Running label");
    const c2Before = allRowItems(r).find((el) => el.dataset.childId === "c2")!;
    const unlabeled = crow("c2", { idleGroupId: "ig:root" });
    delete (unlabeled as { stateLabel?: string }).stateLabel;
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { children: [
      crow("c1"),
      { ...idleGroupRow(), title: "Inactive subagents (1)",
        idleGroup: { groupId: "ig:root", label: "Inactive subagents (1)", count: 1 } },
      { ...unlabeled, hidden: true },
    ] })]) });
    const c2After = allRowItems(r).find((el) => el.dataset.childId === "c2")!;
    assert.strictEqual(c2After, c2Before, "the regrouped row keeps its DOM node");
    assert.equal(stateSlot("c2"), undefined,
      "the state slot is dropped — an inactive row with no confirmed idle outcome renders no label");
  });

  it("regroup reordering: when the wire order changes, the DOM follows (row identity survives) (CR-02)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: groupedChildren(true) })]) });
    const c2Before = allRowItems(r).find((el) => el.dataset.childId === "c2")!;
    // c2 leaves the group and the host re-emits it BEFORE the group row —
    // the renderer must move the existing node, not keep the stale order.
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { children: [
      crow("c1"),
      crow("c2", { stateLabel: "Running", workStateTag: "running" }),
      { ...idleGroupRow(), title: "Inactive subagents (1)",
        idleGroup: { groupId: "ig:root", label: "Inactive subagents (1)", count: 1 } },
      { ...crow("c3", { stateLabel: "Idle · finished", workStateTag: "idle", idleGroupId: "ig:root" }), hidden: true },
    ] })]) });
    const rows = allRowItems(r);
    assert.deepEqual(rows.map((el) => el.dataset.childId), ["c1", "c2", "ig:root", "c3"],
      "DOM order matches the wire order after the regroup");
    assert.strictEqual(rows.find((el) => el.dataset.childId === "c2"), c2Before,
      "the moved row keeps its DOM node (no rebuild)");
  });

  it("counts line gains the subagents segment; descendant summary renders as its own line (OVER-04/E4)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { children: [crow("c1", { needsInput: true })], descendantSummary: "1 subagent needs input" }),
    ], { counts: { open: 1, subagents: 1 } }) });
    assert.equal(countsText(r).textContent, "1 open · 1 subagents");
    const btn = mainButton(r, "a");
    const summary = btn.children.find((c) => c.classList.contains("card-descendant"))!;
    assert.ok(summary, "descendant summary line");
    assert.equal(summary.textContent, "1 subagent needs input");
    // omission at zero
    r.receive({ t: "overview", snapshot: snap(2, [card("a")], { counts: { open: 1 } }) });
    assert.ok(mainButton(r, "a").children.find((c) => c.classList.contains("card-descendant"))!.hasAttribute("hidden"));
  });
});

// 21-05 (OVER-04/E4): the descendant-summary detail row — additive placement,
// hidden-attribute collapse, full counts on the accessible description, and
// non-conflation with the root's own status (Task 2 rows).
describe("overview renderer descendant summary row (21-05, OVER-04/E4)", () => {
  it("the additive summary row sits AFTER the root's own status rows; the state label stays unconflated", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { primary: "ready", children: [crow("c1", { needsInput: true })], descendantSummary: "1 subagent needs input" }),
    ]) });
    const btn = mainButton(r, "a");
    const summary = btn.children.find((c) => c.classList.contains("card-descendant"))!;
    const statusRow = btn.children.find((c) => c.classList.contains("card-status"))!;
    const state = statusRow.children.find((c) => c.classList.contains("card-state"))!;
    assert.equal(state.textContent, "Ready", "the root's own state label is its own node");
    assert.equal(summary.textContent, "1 subagent needs input", "the summary is a SEPARATE node");
    assert.ok(btn.children.indexOf(summary) > btn.children.indexOf(state), "additive after the status rows");
    // Never one merged string.
    assert.ok(!state.textContent.includes("subagent"), "state label never absorbs the summary");
  });

  it("the full counts ride the aria-description when the line is ellipsized (E4 long-text)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", {
        children: [crow("c1", { needsInput: true }), crow("c2", { unread: true })],
        descendantSummary: "1 subagent needs input · 1 with new activity",
      }),
    ]) });
    const btn = mainButton(r, "a");
    const summary = btn.children.find((c) => c.classList.contains("card-descendant"))!;
    assert.equal(summary.textContent, "1 subagent needs input · 1 with new activity");
    assert.equal(summary.getAttribute("aria-description"), "1 subagent needs input · 1 with new activity",
      "the accessible description carries the full host-computed text");
  });
});

