// 06.3-09 Task 3: the strip's per-tab ✕/Delete/rename affordances are GONE.
// The old tabsClose coverage lives on through the surfaces that replaced
// them: host-side close requests through the §10.4 guard (the same entry the
// overview card menu and the palette use), the §7.4 neighbor rule, the
// chat-scoped Stop/Keep card's new anchoring, and the overview intents'
// rename/close validation (§16.2 coverage preserved, not deleted).

import assert from "node:assert/strict";
import { validateOverviewIntent } from "../src/agentOverview/overviewIntentValidator.js";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";
import {
  activateChat,
  loadHostPanel,
  requestClose,
  startChat,
  startChatted,
} from "./support/panelHostHarness.js";

describe("rename via the overview action (D-07 equivalent, §10.2)", () => {
  it("a committed title publishes the shared snapshot; whitespace-only commits nothing meaningful", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    h.panel.overviewActions.rename(chatId, "  Mine  ");
    assert.equal(h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId)!.title, "Mine",
      "trimmed title wins the shared projection");
  });

  it("closing the chat drops its custom title (host-lifetime store, D-06)", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    h.panel.overviewActions.rename(chatId, "Mine");
    await requestClose(h, chatId);
    assert.deepEqual(h.panel.overview.snapshot().cards, []);
  });

  it("overview/rename validation: membership, non-empty trim, 1k cap (T-4-03/T-4-08)", () => {
    const state = { openChatIds: ["a"] };
    assert.ok(validateOverviewIntent({ command: "overview/rename", chatId: "a", title: "x" }, state).accepted);
    assert.ok(!validateOverviewIntent({ command: "overview/rename", chatId: "b", title: "x" }, state).accepted,
      "unknown chatId rejected");
    for (const bad of ["  ", "", 42, undefined]) {
      assert.ok(!validateOverviewIntent({ command: "overview/rename", chatId: "a", title: bad as never }, state).accepted,
        `invalid title ${JSON.stringify(bad)} rejected`);
    }
    assert.ok(!validateOverviewIntent({ command: "overview/rename", chatId: "a", title: "x".repeat(1_001) }, state).accepted);
    assert.ok(validateOverviewIntent({ command: "overview/rename", chatId: "a", title: "x".repeat(1_000) }, state).accepted);
  });
});

describe("close UX via the shared §10.4 guard (TABS-04 equivalent)", () => {
  it("an idle, draft-free chat closes immediately — no card, no confirmation", async () => {
    const h = loadHostPanel();
    const a = await startChat(h);
    const b = await startChat(h);
    await requestClose(h, a);
    assert.deepEqual(h.panel.overview.snapshot().cards.map((c) => c.chatId), [b], "a is gone, b undisturbed");
    assert.ok(!h.posts.some((p) => p.t === "close/confirm"), "no Stop/Keep card for an idle close");
  });

  it("a running turn shows the inline chat-scoped Stop/Keep card and closes nothing until answered", async () => {
    const h = loadHostPanel(() => ({
      prompt: () => new Promise<{ stopReason: "end_turn" }>(() => {}), // hung turn
    }));
    const chatId = await startChatted(h);
    await requestClose(h, chatId);
    const confirm = h.posts.find((p) => p.t === "close/confirm") as { chatId?: string } | undefined;
    assert.ok(confirm, "inline Stop/Keep card is posted");
    assert.equal(confirm!.chatId, chatId);
    assert.deepEqual(h.panel.overview.snapshot().cards.map((c) => c.chatId), [chatId], "nothing closed yet");
    // Keep dismisses; the chat survives.
    await h.receive({ command: "chat/close-keep", chatId });
    assert.deepEqual(h.panel.overview.snapshot().cards.map((c) => c.chatId), [chatId], "Keep keeps the chat");
    // A fresh request re-arms; Stop closes exactly once and repeats are no-ops.
    await requestClose(h, chatId);
    await h.receive({ command: "chat/close-stop", chatId });
    await h.receive({ command: "chat/close-stop", chatId });
    assert.deepEqual(h.panel.overview.snapshot().cards, [], "Stop & close tears down exactly once");
  });

  it("the requestClose verdicts stay host-owned: unknown chats and repeats are inert (§10.4)", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    await requestClose(h, "chat-evil"); // unknown id — zero effects
    assert.deepEqual(h.panel.overview.snapshot().cards.map((c) => c.chatId), [chatId]);
  });

  it("§7.4: closing the focused chat focuses the next survivor in creation order; the last close returns to welcome", async () => {
    const h = loadHostPanel();
    const [a, b, c] = [await startChat(h), await startChat(h), await startChat(h)];
    await activateChat(h, b);
    await requestClose(h, b);
    let shown = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as { chatId?: string };
    assert.equal(shown.chatId, c, "the NEXT chat in creation order keeps the view");
    await requestClose(h, c);
    shown = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as { chatId?: string };
    assert.equal(shown.chatId, a, "closing the last-in-order falls back to the previous survivor");
    await requestClose(h, a);
    assert.ok([...h.posts].reverse().some((p) => p.t === "view" && p.view === "welcome"),
      "the final close returns to welcome");
  });
});

describe("renderer: the Stop/Keep card anchors in the interactions slot (never a modal, never under a tab)", () => {
  const findCard = (root: FakeElement): FakeElement | undefined =>
    root.find((el) => el.classList.contains("close-confirm"));

  it("a close/confirm for the focused chat renders inside \[data-role='bottom'\]'s interaction slot with Stop & close / Keep chat", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T" });
    r.receive({ t: "close/confirm", chatId: "c" });
    const card = findCard(r.root);
    assert.ok(card, "card rendered");
    const slot = r.root.find((e) => e.dataset.role === "interaction-slot")!;
    assert.ok(slot.contains(card), "anchored in the interactions slot above the composer");
    const row = card.children.find((e) => e.classList.contains("btn-row"))!;
    assert.ok(row, "action row rendered");
    const labels = row.children.filter((e) => e.tag === "button").map((e) => e.textContent);
    assert.ok(labels.includes("Stop & close") && labels.includes("Keep chat"));
  });

  it("a confirmation for a NON-focused chat renders nothing in the Chat view — its card lives on the overview", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T" });
    r.receive({ t: "close/confirm", chatId: "other" });
    assert.equal(findCard(r.root), undefined);
  });

  it("Keep chat dismisses the card and emits close-keep for the owning chat", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T" });
    r.receive({ t: "close/confirm", chatId: "c" });
    const keep = findCard(r.root)!.children.flatMap((e) => e.children).find((e) => e.textContent === "Keep chat")!;
    keep.dispatch("click");
    assert.equal(findCard(r.root), undefined, "card dismissed");
    const keepMsg = r.sent.find((m) => m.command === "chat/close-keep") as { chatId?: string };
    assert.equal(keepMsg?.chatId, "c");
  });
});
