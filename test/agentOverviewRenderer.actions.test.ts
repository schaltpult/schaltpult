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
describe("agentOverviewRenderer (06.3-04)", () => {
  it("renders two cards with the same agent but different chatIds with distinct accessible names (§5.1)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { title: "Refactor", primary: "working", unread: true }),
      card("b", { title: "Docs", primary: "needs-input", draft: true, detail: "1 question" }),
    ]) });
    const items = cardItems(r);
    assert.equal(items.length, 2);
    const labelA = mainButton(r, "a").getAttribute("aria-label") ?? "";
    const labelB = mainButton(r, "b").getAttribute("aria-label") ?? "";
    assert.notEqual(labelA, labelB);
    assert.ok(labelA.includes("Refactor") && labelA.includes("demo-agent") && labelA.includes("Working"));
    assert.ok(labelA.includes("new activity"), "unread in accessible name");
    assert.ok(labelB.includes("Needs input") && labelB.includes("draft"), "state + draft in accessible name");
    assert.ok(labelA.includes("/home/buz/code/ws"), "full directory in accessible name");
  });

  it("patches one card's state in place — other cards keep DOM identity and order (§11.4/§5.4)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a"), card("b"), card("c")]) });
    const before = cardItems(r);
    r.receive({ t: "overview", snapshot: snap(2, [
      card("a"), card("b", { primary: "crashed" }), card("c"),
    ]) });
    const after = cardItems(r);
    assert.equal(after.length, 3);
    assert.deepEqual(after.map((el) => el.dataset.chatId), ["a", "b", "c"]);
    assert.strictEqual(after[0], before[0], "card a identity preserved");
    assert.strictEqual(after[1], before[1], "card b identity preserved");
    assert.strictEqual(after[2], before[2], "card c identity preserved");
    assert.ok(texts(after[1]).includes("Crashed"), "patched state text");
  });

  it("selection highlight follows snapshot.selection only; a click emits overview/activate and does not select locally (§11.4)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a"), card("b")], { selection: { t: "conversation", chatId: "a" } }) });
    const itemB = cardItems(r).find((c) => c.dataset.chatId === "b")!;
    assert.ok(cardItems(r).find((c) => c.dataset.chatId === "a")!.classList.contains("selected"));
    assert.ok(!itemB.classList.contains("selected"));
    itemB.find((c) => c.classList.contains("card-main"))!.click();
    assert.deepEqual(intents(r), [{ command: "overview/activate", chatId: "b" }]);
    assert.ok(!itemB.classList.contains("selected"), "no renderer-side selection speculation");
    // The host commits selection in a later snapshot.
    r.receive({ t: "overview", snapshot: snap(2, [card("a"), card("b")], { selection: { t: "conversation", chatId: "b" } }) });
    assert.ok(itemB.classList.contains("selected"));
  });

  it("keeps the rename input focused with its value across a background snapshot; Enter/Escape/empty rules (§10.2, AO-08)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { title: "Old title" }), card("b")]) });
    const btn = mainButton(r, "a");
    btn.dispatch("keydown", { key: "F2" });
    const input = cardItems(r)[0].find((c) => c.classList.contains("card-rename"))!;
    assert.ok(input, "rename input mounted");
    assert.equal(input.value, "Old title");
    assert.strictEqual(r.document.activeElement, input, "rename input focused");
    input.value = "New title";
    // Background snapshot must not replace the input or steal its focus.
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { title: "Old title", primary: "needs-input" }), card("b", { primary: "ready" })]) });
    const inputAfter = cardItems(r)[0].find((c) => c.classList.contains("card-rename"));
    assert.ok(inputAfter, "rename input survives the snapshot");
    assert.strictEqual(inputAfter, input, "rename input identity preserved");
    assert.equal(inputAfter!.value, "New title");
    assert.strictEqual(r.document.activeElement, input, "focus stays in the rename input");
    input.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(intents(r), [{ command: "overview/rename", chatId: "a", title: "New title" }]);
    assert.equal(cardItems(r)[0].find((c) => c.classList.contains("card-rename")), undefined, "input closed on commit");

    // Escape cancels without an intent.
    mainButton(r, "a").dispatch("keydown", { key: "F2" });
    const input2 = cardItems(r)[0].find((c) => c.classList.contains("card-rename"))!;
    const sentBefore = intents(r).length;
    input2.dispatch("keydown", { key: "Escape" });
    assert.equal(intents(r).length, sentBefore, "Escape sends nothing");
    assert.equal(cardItems(r)[0].find((c) => c.classList.contains("card-rename")), undefined);

    // Empty/whitespace input preserves the old title (no intent).
    mainButton(r, "a").dispatch("keydown", { key: "F2" });
    const input3 = cardItems(r)[0].find((c) => c.classList.contains("card-rename"))!;
    input3.value = "   ";
    const sentBeforeEmpty = intents(r).length;
    input3.dispatch("keydown", { key: "Enter" });
    assert.equal(intents(r).length, sentBeforeEmpty, "empty rename sends no intent");
    assert.ok(texts(cardItems(r)[0]).includes("Old title"), "old title preserved");
  });

  it("roving keyboard model: arrows/Home/End move tabindex, Enter/Space activate, F2 renames, Delete/Backspace inert (§14.3)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a"), card("b"), card("c")]) });
    const a = mainButton(r, "a"), b = mainButton(r, "b"), c = mainButton(r, "c");
    assert.equal(a.getAttribute("tabindex"), "0", "first card owns the roving tabindex");
    assert.equal(b.getAttribute("tabindex"), "-1");
    a.dispatch("keydown", { key: "ArrowDown" });
    assert.strictEqual(r.document.activeElement, b, "ArrowDown moves focus");
    assert.equal(b.getAttribute("tabindex"), "0");
    assert.equal(a.getAttribute("tabindex"), "-1");
    b.dispatch("keydown", { key: "ArrowUp" });
    assert.strictEqual(r.document.activeElement, a);
    a.dispatch("keydown", { key: "End" });
    assert.strictEqual(r.document.activeElement, c);
    c.dispatch("keydown", { key: "Home" });
    assert.strictEqual(r.document.activeElement, a);
    // Navigation alone does not activate.
    assert.deepEqual(intents(r).filter((m) => m.command === "overview/activate"), []);
    a.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(intents(r), [{ command: "overview/activate", chatId: "a" }]);
    b.focus();
    b.dispatch("keydown", { key: " " });
    assert.deepEqual(intents(r).slice(1), [{ command: "overview/activate", chatId: "b" }]);
    // Delete/Backspace never close.
    const before = cardItems(r).length;
    b.dispatch("keydown", { key: "Delete" });
    b.dispatch("keydown", { key: "Backspace" });
    assert.equal(cardItems(r).length, before);
    assert.equal(intents(r).filter((m) => String(m.command).includes("close")).length, 0);
    // F2 opens rename for the focused card.
    b.dispatch("keydown", { key: "F2" });
    assert.ok(cardItems(r)[1].find((el) => el.classList.contains("card-rename")), "F2 opens rename");
  });

  it("removing the keyboard-focused card moves focus to the next surviving card without activating (§14.3)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a"), card("b"), card("c")]) });
    const b = mainButton(r, "b");
    b.focus();
    r.receive({ t: "overview", snapshot: snap(2, [card("a"), card("c")]) });
    assert.equal(cardItems(r).length, 2);
    assert.strictEqual(r.document.activeElement, mainButton(r, "c"), "focus falls to the next survivor");
    assert.deepEqual(intents(r), [], "focus fallback never activates");
    // Last survivor removed while focused → previous card.
    mainButton(r, "c").focus();
    r.receive({ t: "overview", snapshot: snap(3, [card("a")]) });
    assert.strictEqual(r.document.activeElement, mainButton(r, "a"));
  });

  it("ignores stale overviewRev snapshots and byte-equal duplicates (§11.4)", () => {
    const r = overviewRenderer();
    const s1 = snap(5, [card("a", { primary: "working" })]);
    r.receive({ t: "overview", snapshot: s1 });
    const before = texts(cardItems(r)[0]);
    // Lower rev: ignored entirely.
    r.receive({ t: "overview", snapshot: snap(4, [card("a", { primary: "crashed" })]) });
    assert.equal(texts(cardItems(r)[0]), before, "older rev leaves DOM unchanged");
    // Equal snapshot content: dedup — DOM untouched (identity check).
    const item = cardItems(r)[0];
    r.receive({ t: "overview", snapshot: snap(5, [card("a", { primary: "working" })]) });
    assert.strictEqual(cardItems(r)[0], item, "equal snapshot does not rebuild");
  });

  it("summary counts line omits zero optional categories and appends present ones (§6.4)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a")], {
      counts: { open: 5, working: 2, needsInput: 1 },
    }) });
    assert.equal(countsText(r).textContent, "5 open · 2 working · 1 needs input");
    r.receive({ t: "overview", snapshot: snap(2, [card("a")], {
      counts: { open: 3, errors: 1, closing: 1 },
    }) });
    assert.equal(countsText(r).textContent, "3 open · 1 errors · 1 closing");
    r.receive({ t: "overview", snapshot: snap(3, [card("a")], { counts: { open: 1 } }) });
    assert.equal(countsText(r).textContent, "1 open");
  });

  it("§13 states: Loading before the first snapshot; No open conversations with a Start action", () => {
    const r = overviewRenderer();
    assert.ok(texts(r.root).includes("Loading open chats"), "loading state on boot");
    r.receive({ t: "overview", snapshot: snap(1, [], { counts: { open: 0 } }) });
    assert.ok(texts(r.root).includes("No open chats"));
    const start = r.root.find((e) => e.classList.contains("overview-start"));
    assert.ok(start, "Start action in the empty state");
    start!.click();
    assert.deepEqual(r.sent.filter((m) => m.command === "overview/start"), [{ command: "overview/start" }]);
    // Non-empty snapshot removes the empty state.
    r.receive({ t: "overview", snapshot: snap(2, [card("a")]) });
    assert.ok(!texts(r.root).includes("No open chats"));
  });

  it("counts next-input action is hidden at zero, visible at one, and posts the untargeted intent (§1)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a")], { counts: { open: 5, working: 2, needsInput: 1 } }) });
    const button = nextInputButton(r);
    assert.equal(button.tag, "button");
    assert.equal(button.getAttribute("type"), "button");
    assert.equal(button.textContent, "Next needing input");
    assert.equal(button.getAttribute("aria-label"), "Next needing input: go to the next chat needing input");
    assert.ok(
      button.getAttribute("aria-label")!.includes(button.textContent ?? ""),
      "accessible name contains the visible label (WCAG 2.5.3)",
    );
    assert.equal(button.hasAttribute("hidden"), false);
    r.receive({ t: "overview", snapshot: snap(2, [card("a")], { counts: { open: 3 } }) });
    assert.equal(nextInputButton(r).hasAttribute("hidden"), true);
    r.receive({ t: "overview", snapshot: snap(3, [card("a")], { counts: { open: 3, needsInput: 1 } }) });
    nextInputButton(r).click();
    const posted = intents(r).at(-1)!;
    assert.deepEqual(posted, { command: "overview/next-input" });
    assert.ok(!("chatId" in posted), "counts action never names a target");
    // The card-menu variant keeps its named intent.
    cardItems(r)[0]!.find((e) => e.classList.contains("card-menu"))!.click();
    const popup = cardItems(r)[0]!.find((e) => e.classList.contains("card-menu-popup"))!;
    popup.children.find((e) => e.textContent === "Go to next chat needing input")!.click();
    assert.deepEqual(intents(r).at(-1), { command: "overview/next-input", chatId: "a" });
  });

  it("reveal: an already-selected needs-input card scrolls at click time and keeps button focus", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("c1", { primary: "needs-input" }),
      card("c2"),
    ], { selection: { t: "conversation", chatId: "c1" }, counts: { open: 2, needsInput: 1 } }) });
    const button = nextInputButton(r);
    button.focus();
    button.click();
    const c1 = cardItems(r).find((c) => c.dataset.chatId === "c1")!;
    const c2 = cardItems(r).find((c) => c.dataset.chatId === "c2")!;
    assert.deepEqual(c1.scrollCalls, [{ block: "nearest" }], "immediate reveal on the selected card");
    assert.deepEqual(c2.scrollCalls, [], "no other card is touched");
    assert.strictEqual(r.document.activeElement, button, "focus never moves");
    assert.equal(c1.getAttribute("tabindex"), null, "reveal writes no tabindex");
  });

  it("reveal: a pending request is serviced by the next selection snapshot exactly once", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("c1", { primary: "working" }),
      card("c2"),
      card("c3"),
    ], { selection: { t: "conversation", chatId: "c1" } }) });
    nextInputButton(r).click();
    const byId = (id: string) => cardItems(r).find((c) => c.dataset.chatId === id)!;
    assert.deepEqual(byId("c1").scrollCalls, [], "working card is not revealed immediately");
    r.receive({ t: "overview", snapshot: snap(2, [
      card("c1", { primary: "working" }),
      card("c2"),
      card("c3"),
    ], { selection: { t: "conversation", chatId: "c2" }, counts: { open: 3, needsInput: 1 } }) });
    assert.deepEqual(byId("c2").scrollCalls, [{ block: "nearest" }], "new selection is revealed");
    r.receive({ t: "overview", snapshot: snap(3, [
      card("c1", { primary: "working" }),
      card("c2"),
      card("c3"),
    ], { selection: { t: "conversation", chatId: "c3" } }) });
    assert.deepEqual(byId("c3").scrollCalls, [], "the request never survives past one snapshot");
  });

  it("reveal: a failed activation followed by an unrelated selection snapshot does not scroll", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("c1", { primary: "working" }), card("c2")], {
      selection: { t: "conversation", chatId: "c1" },
      counts: { open: 2, needsInput: 1 },
    }) });
    nextInputButton(r).click(); // coordinator finds no owner → no snapshot published
    // An unrelated snapshot arrives later with no input target left.
    r.receive({ t: "overview", snapshot: snap(2, [card("c1", { primary: "working" }), card("c2")], {
      selection: { t: "conversation", chatId: "c2" },
      counts: { open: 2 },
    }) });
    assert.deepEqual(cardItems(r).flatMap((c) => c.scrollCalls), [], "no target → the stale request never scrolls");
    // Even if input reappears later, the request was already bounded away.
    r.receive({ t: "overview", snapshot: snap(3, [card("c1", { primary: "working" }), card("c2", { primary: "needs-input" })], {
      selection: { t: "conversation", chatId: "c2" },
      counts: { open: 2, needsInput: 1 },
    }) });
    assert.deepEqual(cardItems(r).flatMap((c) => c.scrollCalls), [], "the request does not survive the bounded snapshot");
  });

  it("reveal: a child selection scrolls the owning card then the child row", () => {
    const r = overviewRenderer();
    const root = card("root", { children: [crow("deep")] });
    r.receive({ t: "overview", snapshot: snap(1, [root]) });
    nextInputButton(r).click();
    r.receive({ t: "overview", snapshot: snap(2, [root], {
      selection: { t: "child", chatId: "root", childId: "deep" },
      counts: { open: 1, needsInput: 1 },
    }) });
    const cardItem = cardItems(r).find((c) => c.dataset.chatId === "root")!;
    const row = rowItems(r, "root").find((e) => e.dataset.childId === "deep")!;
    assert.deepEqual(cardItem.scrollCalls, [{ block: "nearest" }], "owning card scrolls");
    assert.deepEqual(row.scrollCalls, [{ block: "nearest" }], "child row scrolls");
    assert.equal(row.getAttribute("tabindex"), null, "no tabindex written on the row");
  });

  it("reveal: the card-menu next-input action never sets a reveal request", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { primary: "needs-input" }), card("b")]) });
    cardItems(r)[0]!.find((e) => e.classList.contains("card-menu"))!.click();
    const popup = cardItems(r)[0]!.find((e) => e.classList.contains("card-menu-popup"))!;
    popup.children.find((e) => e.textContent === "Go to next chat needing input")!.click();
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { primary: "needs-input" }), card("b")], {
      selection: { t: "conversation", chatId: "b" },
    }) });
    assert.deepEqual(cardItems(r).flatMap((c) => c.scrollCalls), [], "menu action reveals nothing");
  });

  it("card-local close confirmation renders inside the affected card with Stop and close / Keep open and dismisses on Escape (§10.4)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a"), card("b")], {
      selection: { t: "conversation", chatId: "a" },
      confirmations: [{ chatId: "b", hasDraft: true }],
    }) });
    const itemB = cardItems(r).find((c) => c.dataset.chatId === "b")!;
    const conf = itemB.find((e) => e.classList.contains("card-confirm"));
    assert.ok(conf, "confirmation inside the affected card");
    assert.equal(
      conf!.find((e) => e.classList.contains("card-confirm-text"))!.textContent,
      "Stop and close Conversation b (demo-agent)? The unsent draft will be lost.",
    );
    assert.ok(texts(conf!).includes("draft"), "draft loss mentioned only when a draft exists");
    conf!.children.find((e) => e.classList.contains("card-confirm-stop"))!.click();
    assert.deepEqual(intents(r).filter((m) => m.command === "overview/close-confirm"), [{ command: "overview/close-confirm", chatId: "b" }]);
    // Keep open + Escape both emit close-cancel; selection in Chat is untouched.
    r.receive({ t: "overview", snapshot: snap(2, [card("a"), card("b")], {
      selection: { t: "conversation", chatId: "a" },
      confirmations: [{ chatId: "b", hasDraft: false }],
    }) });
    const conf2 = cardItems(r).find((c) => c.dataset.chatId === "b")!.find((e) => e.classList.contains("card-confirm"))!;
    assert.equal(
      conf2.find((e) => e.classList.contains("card-confirm-text"))!.textContent,
      "Stop and close Conversation b (demo-agent)? The agent process will be terminated.",
    );
    assert.ok(!texts(conf2).includes("draft"), "no draft mention without a draft");
    conf2.dispatch("keydown", { key: "Escape" });
    assert.deepEqual(intents(r).filter((m) => m.command === "overview/close-cancel"), [{ command: "overview/close-cancel", chatId: "b" }]);
  });

  it("no tablist/tab roles; the card list is a labeled list and cards use separate menu controls (§14.3/§5.3)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a")]) });
    const list = listEl(r);
    assert.equal(list.getAttribute("role"), "list");
    assert.ok(list.getAttribute("aria-label"));
    assert.equal(list.querySelectorAll('[role="tablist"]').length, 0);
    assert.equal(list.querySelectorAll('[role="tab"]').length, 0);
    assert.equal(list.querySelectorAll('[role="listitem"]').length, 1);
    const item = cardItems(r)[0];
    const menu = item.find((c) => c.classList.contains("card-menu"));
    assert.ok(menu, "sibling More menu button");
    assert.notStrictEqual(item.find((c) => c.classList.contains("card-main"))!.parent, undefined);
    const main = item.find((c) => c.classList.contains("card-main"))!;
    assert.ok(menu!.parent === main.parent, "menu button is a sibling of the activation control, not nested");
  });

  it("More menu opens with permitted actions, closes on Escape and restores focus to its opener (§5.1/§14.3)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { permittedActions: ["rename", "stop-and-close"] })]) });
    const menuButton = cardItems(r)[0].find((c) => c.classList.contains("card-menu"))!;
    menuButton.focus();
    menuButton.click();
    const popup = cardItems(r)[0].find((c) => c.classList.contains("card-menu-popup"));
    assert.ok(popup, "menu opens");
    const labels = popup!.children.filter((c) => c.tag === "button").map((c) => c.textContent);
    assert.ok(labels.includes("Rename chat…"));
    assert.ok(labels.includes("Stop and close chat"));
    assert.ok(!labels.includes("Stop turn"), "unpermitted action hidden");
    // Stop and close requests host confirmation.
    popup!.children.find((c) => c.textContent === "Stop and close chat")!.click();
    assert.deepEqual(intents(r).filter((m) => m.command === "overview/close-request"), [{ command: "overview/close-request", chatId: "a" }]);
    assert.equal(cardItems(r)[0].find((c) => c.classList.contains("card-menu-popup")), undefined, "action closes the menu");
    // Escape closes and restores focus to the opener.
    menuButton.click();
    const popup2 = cardItems(r)[0].find((c) => c.classList.contains("card-menu-popup"))!;
    popup2.dispatch("keydown", { key: "Escape" });
    assert.equal(cardItems(r)[0].find((c) => c.classList.contains("card-menu-popup")), undefined);
    assert.strictEqual(r.document.activeElement, menuButton, "focus returns to the opener");
    // An open menu survives a background snapshot (§11.4).
    menuButton.click();
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { primary: "ready" })]) });
    assert.ok(cardItems(r)[0].find((c) => c.classList.contains("card-menu-popup")), "open menu preserved across snapshots");
  });

  it("§14.4/AO-16: Escape while the rename input is focused dismisses the rename and never emits cancel-turn; the local-UI belt-2 signal rides open/close", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a")]) });
    mainButton(r, "a").dispatch("keydown", { key: "F2" });
    const input = cardItems(r)[0].find((c) => c.classList.contains("card-rename"))!;
    assert.ok(input, "rename input mounted");
    assert.deepEqual(localUiSignals(r), [true], "local-UI open reaches the host (context-key belt 2)");
    // schaltpult.turnInProgress may be true in the workbench — Escape still only
    // dismisses the local UI and is consumed renderer-side.
    input.dispatch("keydown", { key: "Escape" });
    assert.equal(cardItems(r)[0].find((c) => c.classList.contains("card-rename")), undefined, "rename dismissed");
    assert.equal(intents(r).filter((m) => m.command === "overview/cancel-turn").length, 0, "no cancel-turn intent");
    assert.deepEqual(localUiSignals(r), [true, false], "local-UI closed reaches the host");
  });

  it("a card that goes away takes its open menu or rename field with it, and says so", () => {
    for (const open of ["menu", "rename"]) {
      const r = overviewRenderer();
      r.receive({ t: "overview", snapshot: snap(1, [card("a"), card("b")]) });
      if (open === "rename") mainButton(r, "a").dispatch("keydown", { key: "F2" });
      else cardItems(r)[0]!.find((c) => c.classList.contains("card-menu"))!.click();
      assert.deepEqual(localUiSignals(r), [true], open);
      r.receive({ t: "overview", snapshot: snap(2, [card("b")]) });
      assert.deepEqual(localUiSignals(r), [true, false], open);
      assert.ok(r.document.activeElement === mainButton(r, "b"), `${open}: the focus goes to the card that is left`);
    }
  });
});

describe("agentOverviewRenderer actions (06.3-08 §5.1/§10.1/§10.3/§10.4)", () => {
  it("More menu offers New chat with this agent, prefilled from that card (§10.1)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { permittedActions: ["rename", "stop-and-close", "new-with-agent"] }),
    ]) });
    const item = cardItems(r)[0];
    const menuButton = item.find((c) => c.classList.contains("card-menu"))!;
    menuButton.click();
    const popup = item.find((c) => c.classList.contains("card-menu-popup"))!;
    const withAgent = popup.children.find((c) => c.textContent === "New chat with this agent");
    assert.ok(withAgent, "with-agent action offered");
    assert.equal(withAgent!.tag, "button", "menu items are buttons (native Enter/Space activation)");
    assert.equal(menuButton.getAttribute("tabindex"), "0", "menu follows the card in the tab sequence");
    withAgent!.click();
    assert.deepEqual(
      intents(r).filter((m) => m.command === "overview/start"),
      [{ command: "overview/start", chatId: "a" }],
      "start names its card as the prefill source",
    );
  });

  it("Stop turn appears only when permittedActions includes it and targets that card (§10.3)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { permittedActions: ["rename", "cancel-turn", "stop-and-close"] }),
      card("b", { permittedActions: ["rename", "stop-and-close"] }),
    ]) });
    const item = cardItems(r)[0];
    (item.find((c) => c.classList.contains("card-menu"))!).click();
    const popup = item.find((c) => c.classList.contains("card-menu-popup"))!;
    popup.children.find((c) => c.textContent === "Stop turn")!.click();
    assert.deepEqual(intents(r).filter((m) => m.command === "overview/cancel-turn"), [
      { command: "overview/cancel-turn", chatId: "a" },
    ]);
    const itemB = cardItems(r)[1];
    (itemB.find((c) => c.classList.contains("card-menu"))!).click();
    const popupB = itemB.find((c) => c.classList.contains("card-menu-popup"))!;
    assert.ok(!popupB.children.some((c) => c.textContent === "Stop turn"), "hidden when unpermitted");
  });

  it("inline confirmation disables repeat destructive clicks until the host settles it (§10.4)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a")], {
      confirmations: [{ chatId: "a", hasDraft: false }],
    }) });
    const conf = cardItems(r)[0].find((e) => e.classList.contains("card-confirm"))!;
    const stop = conf.children.find((e) => e.classList.contains("card-confirm-stop"))! as FakeElement & { disabled: boolean };
    assert.equal(stop.disabled, false);
    stop.click();
    assert.deepEqual(intents(r).filter((m) => m.command === "overview/close-confirm"), [
      { command: "overview/close-confirm", chatId: "a" },
    ]);
    // The confirmation is still open (teardown pending) — the repeat is disabled.
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { primary: "stopping" })], {
      confirmations: [{ chatId: "a", hasDraft: false }],
    }) });
    const conf2 = cardItems(r)[0].find((e) => e.classList.contains("card-confirm"))!;
    const stop2 = conf2.children.find((e) => e.classList.contains("card-confirm-stop"))! as FakeElement & { disabled: boolean };
    assert.equal(stop2.disabled, true, "repeat Stop and close disabled while pending");
    stop2.click();
    assert.equal(intents(r).filter((m) => m.command === "overview/close-confirm").length, 1, "no second confirm intent");
    // Host settles (kept open) — the next confirmation starts enabled again.
    r.receive({ t: "overview", snapshot: snap(3, [card("a")]) });
    r.receive({ t: "overview", snapshot: snap(4, [card("a")], { confirmations: [{ chatId: "a", hasDraft: false }] }) });
    const conf3 = cardItems(r)[0].find((e) => e.classList.contains("card-confirm"))!;
    const stop3 = conf3.children.find((e) => e.classList.contains("card-confirm-stop"))! as FakeElement & { disabled: boolean };
    assert.equal(stop3.disabled, false, "re-armed after the host settled the previous confirmation");
  });

  it("a renewed close confirmation re-arms Stop and close while repeated snapshots of the same question stay disabled (§10.4)", () => {
    const r = overviewRenderer();
    const stopButton = (): FakeElement & { disabled: boolean } =>
      cardItems(r)[0].find((e) => e.classList.contains("card-confirm"))!
        .children.find((e) => e.classList.contains("card-confirm-stop"))! as FakeElement & { disabled: boolean };
    const confirmCount = (): number => intents(r).filter((m) => m.command === "overview/close-confirm").length;
    r.receive({ t: "overview", snapshot: snap(1, [card("a")], {
      confirmations: [{ chatId: "a", hasDraft: false }],
    }) });
    stopButton().click();
    assert.equal(confirmCount(), 1);
    // The same question repeated with a changed card state stays disabled.
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { primary: "stopping" })], {
      confirmations: [{ chatId: "a", hasDraft: false }],
    }) });
    assert.equal(stopButton().disabled, true, "same question stays disabled");
    stopButton().click();
    assert.equal(confirmCount(), 1, "no second approval for the same question");
    // The host renews the question (changed consequences): usable again.
    r.receive({ t: "overview", snapshot: snap(3, [card("a", { primary: "stopping" })], {
      confirmations: [{ chatId: "a", hasDraft: false, queued: 1 }],
    }) });
    assert.equal(stopButton().disabled, false, "changed confirmation re-arms the button");
    stopButton().click();
    assert.equal(confirmCount(), 2, "the renewed question can be approved");
    // Repeated snapshots of the renewed question stay disabled.
    r.receive({ t: "overview", snapshot: snap(4, [card("a", { primary: "stopping" })], {
      confirmations: [{ chatId: "a", hasDraft: false, queued: 1 }],
    }) });
    assert.equal(stopButton().disabled, true, "renewed question stays disabled after approval");
  });

  it("compares the host question number across count changes and re-arms on a new number (§10.4)", () => {
    const r = overviewRenderer();
    const stopButton = (): FakeElement & { disabled: boolean } =>
      cardItems(r)[0].find((e) => e.classList.contains("card-confirm"))!
        .children.find((e) => e.classList.contains("card-confirm-stop"))! as FakeElement & { disabled: boolean };
    const confirmText = (): string =>
      texts(cardItems(r)[0].find((e) => e.classList.contains("card-confirm-text"))!);
    const confirmCount = (): number => intents(r).filter((m) => m.command === "overview/close-confirm").length;
    r.receive({ t: "overview", snapshot: snap(1, [card("a")], {
      confirmations: [{ chatId: "a", hasDraft: false, question: 1 }],
    }) });
    stopButton().click();
    assert.equal(confirmCount(), 1);
    // Same question number, changed counts: redraw the text, keep the approval disabled.
    r.receive({ t: "overview", snapshot: snap(2, [card("a")], {
      confirmations: [{ chatId: "a", hasDraft: false, question: 1, queued: 1 }],
    }) });
    assert.ok(confirmText().includes("1 queued prompt"), "changed counts redraw the text");
    assert.equal(stopButton().disabled, true, "the same question number stays disabled");
    stopButton().click();
    assert.equal(confirmCount(), 1, "no repeat approval while the current number is in flight");
    // Equal counts, new question number: usable again.
    r.receive({ t: "overview", snapshot: snap(3, [card("a")], {
      confirmations: [{ chatId: "a", hasDraft: false, question: 2, queued: 1 }],
    }) });
    assert.equal(stopButton().disabled, false, "a new question number re-arms the button");
    stopButton().click();
    assert.equal(confirmCount(), 2);
    // The renewed question keeps its approval disabled through another count change.
    r.receive({ t: "overview", snapshot: snap(4, [card("a")], {
      confirmations: [{ chatId: "a", hasDraft: false, question: 2, queued: 2 }],
    }) });
    assert.ok(confirmText().includes("2 queued prompts"));
    assert.equal(stopButton().disabled, true, "the renewed number stays disabled after approval");
  });

  it("removing a card confirmation restores focus to the card only when focus was inside it (§10.4)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a"), card("b")], {
      confirmations: [{ chatId: "a", hasDraft: false }],
    }) });
    cardItems(r)[0].find((e) => e.classList.contains("card-confirm"))!
      .children.find((e) => e.classList.contains("card-confirm-stop"))!.focus();
    r.receive({ t: "overview", snapshot: snap(2, [card("a"), card("b")]) });
    assert.strictEqual(r.document.activeElement, mainButton(r, "a"), "focus returns to the card that held the confirmation");
    // Focus elsewhere: a background snapshot removing the confirmation leaves focus alone.
    r.receive({ t: "overview", snapshot: snap(3, [card("a"), card("b")], {
      confirmations: [{ chatId: "a", hasDraft: false }],
    }) });
    const b = mainButton(r, "b");
    b.focus();
    r.receive({ t: "overview", snapshot: snap(4, [card("a"), card("b")]) });
    assert.strictEqual(r.document.activeElement, b, "focus outside the removed confirmation stays put");
  });

  it("AO-08 (12): Draft badge and detail/health rows toggle the hidden attribute exactly with their data", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { draft: true, detail: "running", health: { state: "possibly-stalled", secondsSinceProgress: 45, thresholdSeconds: 30, dismissed: false, generation: 1, turnToken: 1 } })]) });
    const btn = mainButton(r, "a");
    const badge = btn.find((e) => e.classList.contains("card-draft"))!;
    const detail = btn.find((e) => e.classList.contains("card-detail"))!;
    const health = btn.find((e) => e.classList.contains("card-health"))!;
    assert.ok(!badge.hasAttribute("hidden"));
    assert.ok(!detail.hasAttribute("hidden"));
    assert.ok(!health.hasAttribute("hidden"));
    r.receive({ t: "overview", snapshot: snap(2, [card("a")]) });
    assert.ok(badge.hasAttribute("hidden"), "badge hidden without draft");
    assert.ok(detail.hasAttribute("hidden"), "empty detail hidden");
    assert.ok(health.hasAttribute("hidden"), "healthy card hides the health row");
    // Identity survives the flips — attribute toggles only, never rebuilds.
    assert.strictEqual(btn.find((e) => e.classList.contains("card-draft")), badge);
    assert.strictEqual(btn.find((e) => e.classList.contains("card-detail")), detail);
    assert.strictEqual(btn.find((e) => e.classList.contains("card-health")), health);
    // sr-only "New activity" still toggles inside the status row.
    r.receive({ t: "overview", snapshot: snap(3, [card("a", { unread: true })]) });
    const sr = btn.find((e) => e.classList.contains("sr-only"))!;
    assert.equal(sr.textContent, "New activity");
    assert.ok(!sr.hasAttribute("hidden"), "sr-only text stays in the row");
  });
});

// 17-03 Task 2 (QUEUE-06, UI-SPEC §4): the `Queued {n}` badge — appended
// after the [Draft] badge in .card-status, host-computed card.queued count,
// hidden at 0, identity-stable across pushes.
describe("agentOverviewRenderer Queued badge (17-03 QUEUE-06)", () => {
  it("renders '3 queued' after [Draft] in the status row and hides at 0 with identity preserved", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [{ ...card("a", { draft: true }), queued: 3 } as CardSummary]) });
    const btn = mainButton(r, "a");
    const status = btn.children.find((c) => c.classList.contains("card-status"))!;
    assert.ok(status, "status row mounted");
    const draft = status.children.find((c) => c.classList.contains("card-draft"))!;
    const queued = status.children.find((c) => c.classList.contains("card-queued"));
    assert.ok(queued, "queued badge mounted");
    assert.ok(
      status.children.indexOf(draft) < status.children.indexOf(queued!),
      "badge sits AFTER the [Draft] slot (UI-SPEC §4)",
    );
    assert.equal(queued!.textContent, "3 queued");
    assert.equal(queued!.hasAttribute("hidden"), false);

    r.receive({ t: "overview", snapshot: snap(2, [{ ...card("a"), queued: 0 } as CardSummary]) });
    assert.equal(queued!.hasAttribute("hidden"), true, "badge hidden at 0");
    assert.equal(queued!.textContent, "");
    assert.strictEqual(
      btn.find((e) => e.classList.contains("card-queued")),
      queued,
      "identity survives the flip — patch, never rebuild",
    );
    // [Draft] unchanged by the queued badge's presence/absence.
    const draftAfter = status.children.find((c) => c.classList.contains("card-draft"))!;
    assert.equal(draftAfter.hasAttribute("hidden"), true, "no draft in this push — [Draft] hidden");
  });
});

