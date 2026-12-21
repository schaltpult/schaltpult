// 06.3-09 Task 3: the strip's tablist a11y is GONE. The old tabsA11y coverage
// lives on as (a) the Chat timeline's labeled conversation region semantics
// (§9.3, AO-06), (b) the overview cards' a11y/keyboard equivalents (§14.3),
// (c) the attention-ranked switcher order (§5.4) and the D-05 keybinding
// freeze, and (d) the strip-intent rejection matrix.

import assert from "node:assert/strict";
import { rankByAttention } from "../src/agentOverview/projection.js";
import { overviewRenderer, renderer, type Element as FakeElement } from "./support/fakeDom.js";
import type { CardSummary, OverviewSnapshot, CardPrimaryState } from "../src/agentOverview/contract.js";

describe("conversation region semantics (§9.3, 06.3-09)", () => {
  it("the timeline is a labeled conversation region — no tablist/tab/tabpanel or aria-controls anywhere in the Chat view", () => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T",
      header: { title: "T", agent: "demo-agent", directoryLabel: "ws", directory: "/ws", stateWord: "Ready" },
    });
    const timeline = r.root.find((e) => e.dataset.role === "timeline")!;
    assert.ok(timeline, "timeline mounted");
    assert.equal(timeline.getAttribute("role"), "region");
    assert.equal(timeline.getAttribute("aria-label"), "Conversation");
    // No tab semantics survive anywhere in the rendered Chat tree.
    const walk = (el: FakeElement): void => {
      if (el.dataset.role === "message-bar") return; // the bar's own Current/Recent tabs (2C) are not a chat strip
      assert.notEqual(el.getAttribute("role"), "tablist", "no tablist");
      assert.notEqual(el.getAttribute("role"), "tab", "no tab");
      assert.notEqual(el.getAttribute("role"), "tabpanel", "no tabpanel");
      assert.equal(el.getAttribute("aria-controls"), null, "no aria-controls relationship to tabs");
      for (const child of el.children) walk(child);
    };
    walk(r.root);
  });
});

// --- overview card a11y + keyboard equivalents (§14.3) ------------------------

function card(chatId: string, extra: Partial<CardSummary> = {}): CardSummary {
  return {
    chatId,
    title: `Conversation ${chatId}`,
    agentDisplayName: "demo-agent",
    agentKey: "demo-agent",
    directoryLabel: "ws",
    directoryFull: "/home/buz/code/ws",
    primary: "ready",
    unread: false,
    draft: false,
    permittedActions: ["rename", "stop-and-close"],
    ...extra,
  };
}

function snap(rev: number, cards: readonly CardSummary[], extra: Partial<OverviewSnapshot> = {}): OverviewSnapshot {
  return { overviewRev: rev, selection: { t: "none" }, cards, counts: { open: cards.length }, ...extra };
}

type R = ReturnType<typeof overviewRenderer>;

const intents = (r: R) => r.sent.filter((m) => m.command !== "overview/ready" && m.command !== "overview/local-ui");
const items = (r: R): FakeElement[] => {
  const list = r.root.find((e) => e.dataset.role === "overview-list");
  assert.ok(list, "card list mounted");
  return list!.children.filter((c) => c.dataset.chatId !== undefined && c.dataset.chatId !== "");
};

describe("overview card a11y — the strip's tablist equivalents (§14.3)", () => {
  const mainButton = (r: R, chatId: string): FakeElement => {
    const item = items(r).find((c) => c.dataset.chatId === chatId);
    assert.ok(item, `card ${chatId} mounted`);
    const btn = item!.find((c) => c.classList.contains("card-main"));
    assert.ok(btn, `card ${chatId} activation button`);
    return btn!;
  };

  it("the card list is a labeled list; every card's accessible name carries title, agent, directory, the state word as TEXT and unread (D-08/D-10 equivalents)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [
      card("a", { title: "Refactor", primary: "crashed", unread: true }),
      card("b", { primary: "needs-input", draft: true }),
    ]) });
    const list = r.root.find((e) => e.dataset.role === "overview-list")!;
    assert.equal(list.getAttribute("role"), "list");
    assert.ok(list.getAttribute("aria-label"), "the list is labeled");
    const [a, b] = items(r);
    assert.equal(a.getAttribute("role"), "listitem");
    const labelA = mainButton(r, "a").getAttribute("aria-label") ?? "";
    assert.ok(labelA.includes("Refactor") && labelA.includes("demo-agent") && labelA.includes("Crashed"));
    assert.ok(labelA.includes("new activity"), "unread is in the accessible name (D-08 equivalent)");
    assert.ok(labelA.includes("/home/buz/code/ws"), "full directory in the accessible name");
    const labelB = mainButton(r, "b").getAttribute("aria-label") ?? "";
    assert.ok(labelB.includes("Needs input") && labelB.includes("draft"));
  });

  it("roving keyboard model: one tabbable card, ArrowDown/ArrowUp/Home/End move focus, Enter/Space activate (UI-12 equivalent)", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snap(1, [card("a"), card("b"), card("c")]) });
    const a = mainButton(r, "a"), b = mainButton(r, "b"), c = mainButton(r, "c");
    assert.equal(a.getAttribute("tabindex"), "0", "exactly one card is tabbable");
    assert.equal(b.getAttribute("tabindex"), "-1");
    assert.equal(c.getAttribute("tabindex"), "-1");
    a.dispatch("keydown", { key: "ArrowDown" });
    assert.strictEqual(r.document.activeElement, b, "ArrowDown moves DOM focus (down replaces right)");
    b.dispatch("keydown", { key: "ArrowDown" });
    assert.strictEqual(r.document.activeElement, c);
    c.dispatch("keydown", { key: "ArrowDown" });
    assert.strictEqual(r.document.activeElement, c, "focus clamps at the last card (§14.3)");
    a.focus();
    a.dispatch("keydown", { key: "ArrowUp" });
    assert.strictEqual(r.document.activeElement, a, "focus clamps at the first card");
    a.dispatch("keydown", { key: "End" });
    assert.strictEqual(r.document.activeElement, c);
    c.dispatch("keydown", { key: "Home" });
    assert.strictEqual(r.document.activeElement, a);
    // Navigation alone never activates — the strip's single-activation rule.
    assert.deepEqual(intents(r).filter((m) => m.command === "overview/activate"), []);
    a.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(intents(r).slice(-1), [{ command: "overview/activate", chatId: "a" }]);
  });
});

describe("switcher ordering (D-04 → §5.4 attention ranking, 06.3-08)", () => {
  const card = (chatId: string, primary: CardPrimaryState, unread = false) => ({ chatId, primary, unread });

  it("needs-input sorts before crash, unread, and other; creation order within groups", () => {
    const cards = [
      card("a", "ready"),
      card("b", "needs-input"),
      card("c", "crashed"),
      card("d", "needs-input"),
      card("e", "ready", true), // unread
    ];
    assert.deepEqual(rankByAttention(cards).map((c) => c.chatId), ["b", "d", "c", "e", "a"]);
  });
});
