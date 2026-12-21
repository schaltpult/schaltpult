// Extracted from ./agentOverviewRenderer.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.3-04 Task 2 (AO-08/AO-10): the overview renderer — keyed in-place card
// patching (§11.4), roving focus + §14.3 keyboard model, rename (§10.2),
// card-local close confirmation (§10.4), counts line (§6.4), §13 states —
// through the shared fakeDom harness booting the compiled overview bundle.

import assert from "node:assert/strict";
import { overviewRenderer, serializeTree, type Element as FakeElement } from "./support/fakeDom.js";
import type { CardSummary, OverviewSnapshot } from "../src/agentOverview/contract.js";

function card(chatId: string, extra: Partial<CardSummary> = {}): CardSummary {
  return {
    chatId,
    title: `Conversation ${chatId}`,
    agentDisplayName: "nobs",
    agentKey: "nobs",
    directoryLabel: "ws",
    directoryFull: "/home/buz/code/ws",
    primary: "working",
    unread: false,
    draft: false,
    permittedActions: ["rename", "cancel-turn", "stop-and-close"],
    ...extra,
  };
}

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

function texts(el: FakeElement): string {
  // concatenated visible text (skip aria-hidden dots have no text anyway)
  const walk = (e: FakeElement): string =>
    (e.textContent ?? "") + e.children.map(walk).join("");
  return walk(el);
}

describe("agentOverviewRenderer (06.3-04)", () => {

  it("empty overview renders the heading, the locked body and the Start action in order (§4)", () => {
    const r = overviewRenderer();
    assert.ok(texts(r.root).includes("Loading open conversations"), "loading text unchanged on boot");
    r.receive({ t: "overview", snapshot: snap(1, [], { counts: { open: 0 } }) });
    const empty = r.root.find((e) => e.dataset.role === "overview-empty")!;
    assert.equal(empty.children.length, 3);
    const [title, body, start] = empty.children;
    assert.equal(title!.classList.contains("overview-empty-title"), true);
    assert.equal(title!.textContent, "No open conversations");
    assert.equal(body!.classList.contains("overview-empty-body"), true);
    assert.equal(body!.textContent, "Open conversations appear here. Earlier sessions live in Agents.");
    assert.equal(start!.classList.contains("overview-start"), true);
    assert.equal(start!.textContent, "New conversation");
    start!.click();
    assert.deepEqual(intents(r), [{ command: "overview/start" }]);
    r.receive({ t: "overview", snapshot: snap(2, [card("a")]) });
    assert.ok(!texts(r.root).includes("No open conversations"));
    assert.ok(!texts(r.root).includes("Open conversations appear here."));
    assert.equal(r.root.find((e) => e.classList.contains("overview-start")), undefined);
  });

  it("§14.4/AO-16: Escape with the card menu open closes the menu, restores focus to the opener, and emits no cancel-turn", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { permittedActions: ["rename", "cancel-turn"] })]) });
    const menuButton = cardItems(r)[0].find((c) => c.classList.contains("card-menu"))!;
    menuButton.focus();
    menuButton.click();
    const popup = cardItems(r)[0].find((c) => c.classList.contains("card-menu-popup"))!;
    assert.deepEqual(localUiSignals(r), [true]);
    popup.dispatch("keydown", { key: "Escape" });
    assert.equal(cardItems(r)[0].find((c) => c.classList.contains("card-menu-popup")), undefined, "menu closed");
    assert.strictEqual(r.document.activeElement, menuButton, "focus restored to the opener");
    assert.equal(intents(r).filter((m) => m.command === "overview/cancel-turn").length, 0, "no cancel-turn intent");
    assert.deepEqual(localUiSignals(r), [true, false]);
  });

  it("§14.4/AO-16: Escape with an inline close confirmation open dismisses the confirmation only — never cancel-turn", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a")], { confirmations: [{ chatId: "a", hasDraft: false }] }) });
    const conf = cardItems(r)[0].find((e) => e.classList.contains("card-confirm"))!;
    assert.deepEqual(localUiSignals(r), [true], "snapshot-driven confirmation counts as local UI");
    conf.dispatch("keydown", { key: "Escape" });
    assert.deepEqual(
      intents(r).filter((m) => m.command === "overview/close-cancel"),
      [{ command: "overview/close-cancel", chatId: "a" }],
      "Escape settles the one host-owned confirmation decision",
    );
    assert.equal(intents(r).filter((m) => m.command === "overview/cancel-turn").length, 0, "no cancel-turn intent");
    // the confirmation leaves the snapshot → local-UI signal returns to closed
    r.receive({ t: "overview", snapshot: snap(2, [card("a")]) });
    assert.deepEqual(localUiSignals(r), [true, false]);
  });
});

describe("agentOverviewRenderer actions (06.3-08 §5.1/§10.1/§10.3/§10.4)", () => {

  it("AO-08 (12): card-main children are title, agentLine, card-status row, detail, health in order", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { unread: true, draft: true, detail: "x" })]) });
    const btn = mainButton(r, "a");
    assert.deepEqual(btn.children.map((c) => c.classList.contains("card-title") ? "title"
      : c.classList.contains("card-agent") ? "agent"
      : c.classList.contains("card-status") ? "status"
      : c.classList.contains("card-detail") ? "detail"
      : c.classList.contains("card-health") ? "health"
      : c.classList.contains("card-descendant") ? "descendant" : "?"),
      // 21-02: the additive descendant-summary line joins last (E4).
      ["title", "agent", "status", "detail", "health", "descendant"]);
    const statusRow = btn.children.find((c) => c.classList.contains("card-status"))!;
    assert.equal(statusRow.tag, "span", "status row is a span (card-main is a button)");
    assert.deepEqual(statusRow.children.map((c) => c.className),
      // 17-03 (QUEUE-06): the Queued badge joins after [Draft] (UI-SPEC §4).
      ["unread-dot", "sr-only", "card-state", "card-draft", "card-queued"], "DOM order: dot, sr-only, state, badges");
    assert.equal(statusRow.children[0].getAttribute("aria-hidden"), "true");
  });

  it("AO-08 (12): unread dot hidden iff !unread across true→false→true flips, identity preserved", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { unread: true })]) });
    const statusRow = mainButton(r, "a").children.find((c) => c.classList.contains("card-status"))!;
    const dot = statusRow.children[0];
    const dotHidden = () => statusRow.children[0].hasAttribute("hidden");
    assert.ok(!dotHidden(), "visible while unread");
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { unread: false })]) });
    assert.ok(dotHidden(), "hidden when not unread");
    assert.strictEqual(statusRow.children[0], dot, "dot identity preserved (never rebuilt)");
    r.receive({ t: "overview", snapshot: snap(3, [card("a", { unread: true })]) });
    assert.ok(!dotHidden(), "visible again on unread");
    assert.strictEqual(statusRow.children[0], dot, "dot identity still preserved");
  });
});

// 17-03 Task 3 (QUEUE-08): badge determinism — identical snapshots render
// byte-identical cards (serializeTree), the same construction as the chat view.
describe("agentOverviewRenderer queued badge determinism (17-03 QUEUE-08)", () => {
  it("the Queued badge subtree is byte-identical across re-presented snapshots", () => {
    const r = overviewRenderer();
    const snapshot = snap(1, [{ ...card("a"), queued: 2 } as CardSummary]);
    r.receive({ t: "overview", snapshot });
    const first = serializeTree(mainButton(r, "a").find((e) => e.classList.contains("card-queued"))!);
    r.receive({ t: "overview", snapshot: { ...snapshot, overviewRev: 2 } });
    assert.equal(
      serializeTree(mainButton(r, "a").find((e) => e.classList.contains("card-queued"))!),
      first,
      "same pushed state → same badge DOM (no view-local queue facts)",
    );
  });
});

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

function allRowItems(r: R): FakeElement[] {
  return cardItems(r).flatMap((c) => descendants(c, "child-row"));
}

describe("agentOverviewRenderer nested child rows (21-02)", () => {

  it("Escape inside the child cancel confirmation closes it without posting child-cancel (dm5)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: [crow("c1", { cancelPermitted: true })] })]) });
    const row = allRowItems(r)[0]!;
    row.children.find((c) => c.classList.contains("child-cancel"))!.click();
    const confirm = row.children.find((c) => c.classList.contains("child-cancel-confirm"))!;
    confirm.dispatch("keydown", { key: "Escape" });
    assert.deepEqual(intents(r), [], "Escape posts nothing");
    assert.ok(!row.children.find((c) => c.classList.contains("child-cancel-confirm")), "confirmation closed");
    assert.ok(row.children.find((c) => c.classList.contains("child-cancel")), "cancel button restored");
    assert.deepEqual(localUiSignals(r), [true, false]);
  });

  it("collapse hides rows via the hidden attribute — identity survives; chevron flips aria-expanded", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: [crow("c1"), crow("c2", { hidden: true, depth: 2, ancestorIds: ["c1"], ancestorTitles: ["Child c1"] })] })]) });
    const rows = allRowItems(r);
    assert.ok(!rows[0]!.hasAttribute("hidden"), "expanded branch visible");
    assert.ok(rows[1]!.hasAttribute("hidden"), "descendant of a collapsed branch hides in place");
    // collapse c1 host-side
    const before = rows.map((el) => el);
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { children: [crow("c1", { hidden: true }), crow("c2", { hidden: true, depth: 2, ancestorIds: ["c1"], ancestorTitles: ["Child c1"] })] })]) });
    const after = allRowItems(r);
    assert.strictEqual(after[0], before[0], "row identity survives (never node removal)");
    assert.ok(after[0]!.hasAttribute("hidden"));
    const chevron = cardItems(r)[0]!.find((c) => c.classList.contains("card-disclosure"))!;
    assert.equal(chevron.getAttribute("aria-expanded"), "false");
    // re-expand restores visibility with the SAME nodes
    r.receive({ t: "overview", snapshot: snap(3, [card("a", { children: [crow("c1"), crow("c2", { depth: 2, ancestorIds: ["c1"], ancestorTitles: ["Child c1"] })] })]) });
    const reopened = allRowItems(r);
    assert.strictEqual(reopened[0], before[0]);
    assert.ok(!reopened[0]!.hasAttribute("hidden"));
  });

  it("an equal snapshot leaves the rows untouched (identity + zero intents)", () => {
    const r = overviewRenderer();
    const s = snap(1, [card("a", { children: [crow("c1")] })]);
    r.receive({ t: "overview", snapshot: s });
    const before = allRowItems(r)[0]!;
    r.receive({ t: "overview", snapshot: { ...s } });
    assert.strictEqual(allRowItems(r)[0], before, "byte-equal snapshot rebuilds nothing");
    assert.deepEqual(intents(r), []);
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
});

// 21-05 (OVER-04/E4): the descendant-summary detail row — additive placement,
// hidden-attribute collapse, full counts on the accessible description, and
// non-conflation with the root's own status (Task 2 rows).
describe("overview renderer descendant summary row (21-05, OVER-04/E4)", () => {

  it("the summary row's node identity survives a populate→empty→populate cycle (hidden collapse, never rebuilds)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { children: [crow("c1", { unread: true })], descendantSummary: "1 with new activity" }),
    ]) });
    const first = mainButton(r, "a").children.find((c) => c.classList.contains("card-descendant"))!;
    assert.ok(!first.hasAttribute("hidden"), "populated");
    // Empty: collapsed via the hidden attribute — the SAME node.
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { children: [crow("c1")] })]) });
    const same = mainButton(r, "a").children.find((c) => c.classList.contains("card-descendant"))!;
    assert.strictEqual(same, first, "identity survives the toggle");
    assert.ok(same.hasAttribute("hidden"), "collapsed at absence");
    assert.equal(same.getAttribute("aria-description"), null, "no stale description while collapsed");
    // Repopulate: back in place, same node.
    r.receive({ t: "overview", snapshot: snap(3, [
      card("a", { children: [crow("c1", { needsInput: true })], descendantSummary: "1 subagent needs input" }),
    ]) });
    const again = mainButton(r, "a").children.find((c) => c.classList.contains("card-descendant"))!;
    assert.strictEqual(again, first, "still the same node");
    assert.ok(!again.hasAttribute("hidden"));
    assert.equal(again.getAttribute("aria-description"), "1 subagent needs input");
  });
});

// 56-18 (SUB-01/SUB-04, UI-SPEC §5/§6.2/§6.3/§14.1): browser-only selection
// and ARIA structure. Every new DOM fact is gated on the additive browser
// surface fact (56-17); the native mount (fact absent) stays byte-identical.
describe("overview renderer browser selection and ARIA (56-18)", () => {
  function rowMainOf(row: FakeElement): FakeElement {
    const btn = row.children.find((c) => c.classList.contains("child-row-main"));
    assert.ok(btn, "row main button");
    return btn!;
  }
  function rowByChild(r: R, childId: string): FakeElement {
    const row = allRowItems(r).find((el) => el.dataset.childId === childId);
    assert.ok(row, `row ${childId} mounted`);
    return row!;
  }
  const idleGroupRow = (childId: string) => crow(childId, {
    title: "Inactive subagents (2)",
    stateLabel: undefined,
    workStateTag: "idle",
    idleGroupId: "g1",
    idleGroup: { groupId: "g1", label: "Inactive subagents (2)", count: 2 },
  });

  it("browser surface keeps the host error word in the accessible name while applying selection", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", {
      children: [crow("c1", { title: "Deep", stateLabel: "Idle · error", errorTag: true })],
    })], { surface: "browser", selection: { t: "child", chatId: "a", childId: "c1" } }) });
    const row = rowByChild(r, "c1");
    const label = rowMainOf(row).getAttribute("aria-label") ?? "";
    assert.ok(label.includes("Idle · error"), "the host error word stays in the accessible name");
    assert.ok(row.classList.contains("selected"), "selection applies at the same time");
  });
});
