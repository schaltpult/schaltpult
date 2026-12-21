// 06.3-04 Task 2 (AO-08/AO-10): the overview renderer — keyed in-place card
// patching (§11.4), roving focus + §14.3 keyboard model, rename (§10.2),
// card-local close confirmation (§10.4), counts line (§6.4), §13 states —
// through the shared fakeDom harness booting the compiled overview bundle.

import assert from "node:assert/strict";
import { overviewRenderer, type Element as FakeElement } from "./support/fakeDom.js";
import type { CardSummary, OverviewSnapshot } from "../src/agentOverview/contract.js";

function card(chatId: string, extra: Partial<CardSummary> = {}): CardSummary {
  return {
    chatId,
    title: `Conversation ${chatId}`,
    agentDisplayName: "demo-agent",
    agentKey: "demo-agent",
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

  it("unread marker and Draft badge render independently of the primary state (§5.1)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { primary: "ready", unread: true, draft: true }),
      card("b", { primary: "ready" }),
    ]) });
    const a = texts(cardItems(r)[0]);
    assert.ok(a.includes("New activity") && a.includes("Draft"));
    const b = texts(cardItems(r)[1]);
    assert.ok(!b.includes("New activity") && !b.includes("Draft"));
    // State change does not remove the markers and vice versa.
    r.receive({ t: "overview", snapshot: snap(2, [
      card("a", { primary: "needs-input", unread: true, draft: false }),
    ]) });
    const a2 = texts(cardItems(r)[0]);
    assert.ok(a2.includes("New activity") && a2.includes("Needs input") && !a2.includes("Draft"));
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
    assert.ok(texts(r.root).includes("Loading open conversations"), "loading state on boot");
    r.receive({ t: "overview", snapshot: snap(1, [], { counts: { open: 0 } }) });
    assert.ok(texts(r.root).includes("No open conversations"));
    const start = r.root.find((e) => e.classList.contains("overview-start"));
    assert.ok(start, "Start action in the empty state");
    start!.click();
    assert.deepEqual(r.sent.filter((m) => m.command === "overview/start"), [{ command: "overview/start" }]);
    // Non-empty snapshot removes the empty state.
    r.receive({ t: "overview", snapshot: snap(2, [card("a")]) });
    assert.ok(!texts(r.root).includes("No open conversations"));
  });

  it("renders the host-carried empty body when the snapshot provides one (WR-01)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [], { counts: { open: 0 }, emptyBody: "Open conversations appear here." }) });
    const body = r.root.find((e) => e.classList.contains("overview-empty-body"));
    assert.equal(body?.textContent, "Open conversations appear here.");
  });

  it("counts next-input action is hidden at zero, visible at one, and posts the untargeted intent (§1)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a")], { counts: { open: 5, working: 2, needsInput: 1 } }) });
    const button = nextInputButton(r);
    assert.equal(button.tag, "button");
    assert.equal(button.getAttribute("type"), "button");
    assert.equal(button.textContent, "Next needing input");
    assert.equal(button.getAttribute("aria-label"), "Next needing input — go to the next conversation needing input");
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
    popup.children.find((e) => e.textContent === "Go to next conversation needing input")!.click();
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

  it("reveal: a none selection clears the request without scrolling", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("c1"), card("c2")]) });
    nextInputButton(r).click();
    r.receive({ t: "overview", snapshot: snap(2, [card("c1"), card("c2")], { selection: { t: "none" } }) });
    r.receive({ t: "overview", snapshot: snap(3, [card("c1"), card("c2")], { selection: { t: "conversation", chatId: "c2" } }) });
    assert.deepEqual(cardItems(r).flatMap((c) => c.scrollCalls), [], "none clears, later snapshots do not scroll");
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

  it("reveal: a byte-equal snapshot clears the armed request exactly once", () => {
    const r = overviewRenderer();
    const before = snap(1, [card("c1", { primary: "working" }), card("c2")], {
      selection: { t: "conversation", chatId: "c1" },
      counts: { open: 2, needsInput: 1 },
    });
    r.receive({ t: "overview", snapshot: before });
    nextInputButton(r).click();
    r.receive({ t: "overview", snapshot: before }); // byte-equal re-delivery
    assert.deepEqual(cardItems(r).flatMap((c) => c.scrollCalls), [], "byte-equal snapshot clears without scrolling");
    r.receive({ t: "overview", snapshot: snap(2, [card("c1", { primary: "working" }), card("c2", { primary: "needs-input" })], {
      selection: { t: "conversation", chatId: "c2" },
      counts: { open: 2, needsInput: 1 },
    }) });
    assert.deepEqual(cardItems(r).flatMap((c) => c.scrollCalls), [], "the request was cleared, not serviced twice");
  });

  it("reveal: after an immediate reveal the same selection clears, a different one scrolls once", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("c1", { primary: "needs-input" })], {
      selection: { t: "conversation", chatId: "c1" }, counts: { open: 1, needsInput: 1 },
    }) });
    nextInputButton(r).click();
    const c1 = () => cardItems(r).find((c) => c.dataset.chatId === "c1")!;
    assert.deepEqual(c1().scrollCalls, [{ block: "nearest" }]);
    r.receive({ t: "overview", snapshot: snap(2, [card("c1", { primary: "needs-input" })], {
      selection: { t: "conversation", chatId: "c1" }, counts: { open: 1, needsInput: 0 },
    }) });
    assert.deepEqual(c1().scrollCalls, [{ block: "nearest" }], "same selection clears without a second scroll");

    const r2 = overviewRenderer();
    r2.receive({ t: "overview", snapshot: snap(1, [
      card("c1", { primary: "needs-input" }),
      card("c2"),
      card("c3"),
    ], { selection: { t: "conversation", chatId: "c1" }, counts: { open: 3, needsInput: 1 } }) });
    nextInputButton(r2).click();
    r2.receive({ t: "overview", snapshot: snap(2, [
      card("c1", { primary: "needs-input" }),
      card("c2"),
      card("c3"),
    ], { selection: { t: "conversation", chatId: "c2" }, counts: { open: 3, needsInput: 1 } }) });
    const byId = (id: string) => cardItems(r2).find((c) => c.dataset.chatId === id)!;
    assert.deepEqual(byId("c2").scrollCalls, [{ block: "nearest" }], "different selection scrolls once");
    r2.receive({ t: "overview", snapshot: snap(3, [
      card("c1", { primary: "needs-input" }),
      card("c2"),
      card("c3"),
    ], { selection: { t: "conversation", chatId: "c3" } }) });
    assert.deepEqual(byId("c3").scrollCalls, [], "request consumed");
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

  it("reveal: a target first introduced by the selection snapshot still scrolls", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("c1")]) });
    nextInputButton(r).click();
    r.receive({ t: "overview", snapshot: snap(2, [card("c1"), card("fresh", { primary: "needs-input" })], {
      selection: { t: "conversation", chatId: "fresh" },
      counts: { open: 2, needsInput: 1 },
    }) });
    const fresh = cardItems(r).find((c) => c.dataset.chatId === "fresh")!;
    assert.deepEqual(fresh.scrollCalls, [{ block: "nearest" }], "service happens after the patch");
  });

  it("reveal: the card-menu next-input action never sets a reveal request", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { primary: "needs-input" }), card("b")]) });
    cardItems(r)[0]!.find((e) => e.classList.contains("card-menu"))!.click();
    const popup = cardItems(r)[0]!.find((e) => e.classList.contains("card-menu-popup"))!;
    popup.children.find((e) => e.textContent === "Go to next conversation needing input")!.click();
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
    assert.ok(texts(conf!).includes("draft"), "draft loss mentioned only when a draft exists");
    conf!.children.find((e) => e.classList.contains("card-confirm-stop"))!.click();
    assert.deepEqual(intents(r).filter((m) => m.command === "overview/close-confirm"), [{ command: "overview/close-confirm", chatId: "b" }]);
    // Keep open + Escape both emit close-cancel; selection in Chat is untouched.
    r.receive({ t: "overview", snapshot: snap(2, [card("a"), card("b")], {
      selection: { t: "conversation", chatId: "a" },
      confirmations: [{ chatId: "b", hasDraft: false }],
    }) });
    const conf2 = cardItems(r).find((c) => c.dataset.chatId === "b")!.find((e) => e.classList.contains("card-confirm"))!;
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
    assert.ok(labels.includes("Rename conversation"));
    assert.ok(labels.includes("Stop and close conversation"));
    assert.ok(!labels.includes("Cancel turn"), "unpermitted action hidden");
    // Stop and close requests host confirmation.
    popup!.children.find((c) => c.textContent === "Stop and close conversation")!.click();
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
});

describe("agentOverviewRenderer actions (06.3-08 §5.1/§10.1/§10.3/§10.4)", () => {
  it("More menu offers New conversation with this agent, prefilled from that card (§10.1)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { permittedActions: ["rename", "stop-and-close", "new-with-agent"] }),
    ]) });
    const item = cardItems(r)[0];
    const menuButton = item.find((c) => c.classList.contains("card-menu"))!;
    menuButton.click();
    const popup = item.find((c) => c.classList.contains("card-menu-popup"))!;
    const withAgent = popup.children.find((c) => c.textContent === "New conversation with this agent");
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

  it("Cancel turn appears only when permittedActions includes it and targets that card (§10.3)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { permittedActions: ["rename", "cancel-turn", "stop-and-close"] }),
      card("b", { permittedActions: ["rename", "stop-and-close"] }),
    ]) });
    const item = cardItems(r)[0];
    (item.find((c) => c.classList.contains("card-menu"))!).click();
    const popup = item.find((c) => c.classList.contains("card-menu-popup"))!;
    popup.children.find((c) => c.textContent === "Cancel turn")!.click();
    assert.deepEqual(intents(r).filter((m) => m.command === "overview/cancel-turn"), [
      { command: "overview/cancel-turn", chatId: "a" },
    ]);
    const itemB = cardItems(r)[1];
    (itemB.find((c) => c.classList.contains("card-menu"))!).click();
    const popupB = itemB.find((c) => c.classList.contains("card-menu-popup"))!;
    assert.ok(!popupB.children.some((c) => c.textContent === "Cancel turn"), "hidden when unpermitted");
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

  it("background snapshot during an open menu keeps the menu and its expanded state (AO-08 carry-over)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a"), card("b")]) });
    const menuButton = cardItems(r)[0].find((c) => c.classList.contains("card-menu"))!;
    menuButton.focus();
    menuButton.click();
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { primary: "ready" }), card("b", { unread: true })]) });
    assert.ok(cardItems(r)[0].find((c) => c.classList.contains("card-menu-popup")), "menu survives the snapshot");
    assert.equal(menuButton.getAttribute("aria-expanded"), "true", "menu still expanded");
    // items keep their activation wiring after the snapshot
    const popup = cardItems(r)[0].find((c) => c.classList.contains("card-menu-popup"))!;
    popup.children.find((c) => c.textContent === "Rename conversation")!.click();
    assert.ok(cardItems(r)[0].find((c) => c.classList.contains("card-rename")), "post-snapshot item still acts");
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

  it("indent caps at 3 rungs; deeper rows stay at 48px class (E1 overflow)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", {
      children: [
        crow("c1", { depth: 1 }),
        crow("c2", { depth: 2 }),
        crow("c3", { depth: 3 }),
        crow("c4", { depth: 5, ancestorTitles: ["t1", "t2", "t3", "t4"] }),
      ],
    })]) });
    const cls = allRowItems(r).map((el) => el.className);
    assert.ok(cls[0]!.includes("indent-1") && cls[1]!.includes("indent-2") && cls[2]!.includes("indent-3"));
    assert.ok(cls[3]!.includes("indent-3"), "depth 5 caps at the 48px rung");
    assert.ok(allRowItems(r)[3]!.title.includes("t1") && allRowItems(r)[3]!.title.includes("t4"),
      "full path rides the tooltip");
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

  it("grouped rows retain their per-row outcome labels when expanded (idle ≠ success, 22-03)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: groupedChildren(false) })]) });
    const rows = allRowItems(r);
    const c2 = rows.find((el) => el.dataset.childId === "c2")!;
    const c3 = rows.find((el) => el.dataset.childId === "c3")!;
    assert.ok(texts(c2).includes("Idle · finished"), "retained outcome label on grouped row");
    assert.ok(texts(c3).includes("Idle · error"), "retained error outcome label");
    assert.ok(c3.classList.contains("error"), "error tag class retained");
  });

  it("regroup patch: a child leaving the group patches in place — no duplicate node, no key collision (22-03)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", { children: groupedChildren(true) })]) });
    const c2Before = allRowItems(r).find((el) => el.dataset.childId === "c2")!;
    // c2 leaves the group (idle→running): main-partition row again, group shrinks
    r.receive({ t: "overview", snapshot: snap(2, [card("a", { children: [
      crow("c1"),
      { ...idleGroupRow(), title: "Inactive subagents (1)",
        idleGroup: { groupId: "ig:root", label: "Inactive subagents (1)", count: 1 } },
      crow("c2"),
      { ...crow("c3", { stateLabel: "Idle · finished", workStateTag: "idle", idleGroupId: "ig:root" }), hidden: true },
    ] })]) });
    const rows = allRowItems(r);
    const ids = rows.map((el) => el.dataset.childId);
    assert.equal(new Set(ids).size, ids.length, "no childId key collision");
    const c2After = rows.find((el) => el.dataset.childId === "c2")!;
    assert.strictEqual(c2After, c2Before, "the regrouped child keeps its DOM node (patch in place)");
    const group = rows.find((el) => el.dataset.childId === "ig:root")!;
    assert.ok(texts(group).includes("Inactive subagents (1)"), "group label follows the new host count");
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

  it("an empty group (count 0) never renders a row — the host simply omits it (22-03 backstop)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a", {
      children: [crow("c1"), crow("c2", { stateLabel: "Running", workStateTag: "running" })],
    })]) });
    assert.equal(allRowItems(r).find((el) => el.dataset.childId?.startsWith("ig:")), undefined,
      "no group row when the host omits the group");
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
