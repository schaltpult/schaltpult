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
// 56-18 (SUB-01/SUB-04, UI-SPEC §5/§6.2/§6.3/§14.1): browser-only selection
// and ARIA structure. Every new DOM fact is gated on the additive browser
// surface fact (56-17); the native mount (fact absent) stays byte-identical.
describe("overview renderer browser selection and ARIA (56-18)", () => {
  function childrenList(r: R, chatId: string): FakeElement {
    const item = cardItems(r).find((c) => c.dataset.chatId === chatId);
    assert.ok(item, `card ${chatId} mounted`);
    const el = item!.find((c) => c.classList.contains("card-children"));
    assert.ok(el, `card ${chatId} children container`);
    return el!;
  }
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

  it("browser surface: the displayed child carries the selected class and aria-current; the sibling carries neither", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: [crow("c1"), crow("c2")] })], {
      surface: "browser",
      selection: { t: "child", chatId: "a", childId: "c2" },
    }) });
    const selected = rowByChild(r, "c2");
    const sibling = rowByChild(r, "c1");
    assert.ok(selected.classList.contains("selected"), "the displayed child row is marked selected");
    assert.equal(rowMainOf(selected).getAttribute("aria-current"), "true");
    assert.ok(!sibling.classList.contains("selected"), "every other row carries neither");
    assert.equal(rowMainOf(sibling).getAttribute("aria-current"), null);
  });

  it("a selection move removes the old row's class and aria-current in the same pass", () => {
    const r = overviewRenderer();
    const cards = [card("a", { children: [crow("c1"), crow("c2")] })];
    r.receive({ t: "overview", snapshot: snap(1, cards, {
      surface: "browser", selection: { t: "child", chatId: "a", childId: "c1" },
    }) });
    assert.ok(rowByChild(r, "c1").classList.contains("selected"));
    r.receive({ t: "overview", snapshot: snap(2, cards, {
      surface: "browser", selection: { t: "child", chatId: "a", childId: "c2" },
    }) });
    const oldRow = rowByChild(r, "c1");
    assert.ok(!oldRow.classList.contains("selected"), "the stale selection class is gone");
    assert.equal(rowMainOf(oldRow).getAttribute("aria-current"), null, "and so is its aria-current");
    assert.ok(rowByChild(r, "c2").classList.contains("selected"));
    assert.equal(rowMainOf(rowByChild(r, "c2")).getAttribute("aria-current"), "true");
  });

  it("a selection naming no announced row selects nothing and throws nothing", () => {
    const r = overviewRenderer();
    const cards = [card("a", { children: [crow("c1")] })];
    r.receive({ t: "overview", snapshot: snap(1, cards, {
      surface: "browser", selection: { t: "child", chatId: "a", childId: "ghost" },
    }) });
    assert.ok(allRowItems(r).every((row) => !row.classList.contains("selected")), "unknown selection selects no row");
    assert.ok(allRowItems(r).every((row) => rowMainOf(row).getAttribute("aria-current") === null));
    r.receive({ t: "overview", snapshot: snap(2, cards, { surface: "browser", selection: { t: "none" } }) });
    assert.ok(allRowItems(r).every((row) => !row.classList.contains("selected")), "empty selection selects no row");
  });

  it("card children expose the list role; disclosures reference an existing container; a childless card has neither", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { children: [crow("c1"), idleGroupRow("ig1")] }),
      card("b"),
    ], { surface: "browser" }) });
    const listA = childrenList(r, "a");
    assert.equal(listA.getAttribute("role"), "list", "the children container is a list");
    const cardA = cardItems(r).find((c) => c.dataset.chatId === "a")!;
    const cardDisclosure = cardA.find((c) => c.classList.contains("card-disclosure"));
    assert.ok(cardDisclosure, "card disclosure rendered");
    const cardTarget = cardDisclosure!.getAttribute("aria-controls");
    assert.ok(cardTarget, "card disclosure names its rows container");
    assert.strictEqual(r.document.getElementById(cardTarget!), listA, "card aria-controls resolves to the container");
    const groupDisclosure = rowByChild(r, "ig1").find((c) => c.classList.contains("child-row-disclosure"));
    assert.ok(groupDisclosure, "idle-group disclosure rendered");
    const groupTarget = groupDisclosure!.getAttribute("aria-controls");
    assert.ok(groupTarget, "idle-group disclosure names its rows container");
    assert.ok(r.document.getElementById(groupTarget!) !== undefined, "idle-group aria-controls resolves");
    // Childless card: no disclosure, empty children list.
    const cardB = cardItems(r).find((c) => c.dataset.chatId === "b")!;
    assert.equal(cardB.find((c) => c.classList.contains("card-disclosure")), undefined, "no disclosure without children");
    assert.equal(childrenList(r, "b").children.length, 0, "empty children list");
  });

  it("native surface (fact absent): no selected class, aria-current, list role or aria-controls", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: [crow("c1"), idleGroupRow("ig1")] })], {
      selection: { t: "child", chatId: "a", childId: "c1" },
    }) });
    for (const row of allRowItems(r)) {
      assert.ok(!row.classList.contains("selected"), "no browser selection class on the native mount");
      assert.equal(rowMainOf(row).getAttribute("aria-current"), null);
    }
    assert.equal(childrenList(r, "a").getAttribute("role"), null, "no list role on the native mount");
    const cardA = cardItems(r).find((c) => c.dataset.chatId === "a")!;
    assert.equal(cardA.find((c) => c.classList.contains("card-disclosure"))!.getAttribute("aria-controls"), null);
    assert.equal(rowByChild(r, "ig1").find((c) => c.classList.contains("child-row-disclosure"))!.getAttribute("aria-controls"), null);
  });
});

