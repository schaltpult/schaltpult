// 51-06 Task 2/queue-steer: shared queue surfaces, handoff/clear controls and the paused strip.

import assert from "node:assert/strict";
import { textOf } from "./support/fakeDom.js";
import { disposeChatMounts } from "./support/chatMountHarness.js";
import {
  chipOf, enter, frames, inputOf, ITEM_A, ITEM_B, ITEM_C, liveOf, mountChat, pushQueue, rowRemove, rowsOf,
  stripOf, type, type QueuedItem,
} from "./support/composerPendingFixture.js";

afterEach(disposeChatMounts);

describe("51-06 shared queue surfaces (QUEUE-02/04)", () => {
  it("enqueued announces one sentence and names the shared controls", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [ITEM_A], { lastDelta: "enqueued", live: true });

    const live = liveOf(mounted.root);
    assert.equal(live.getAttribute("role"), "status");
    assert.equal(live.getAttribute("aria-live"), "polite");
    assert.equal(live.getAttribute("aria-atomic"), "true");
    assert.equal(live.textContent, "Added to the queue. 1 queued.");

    assert.equal(chipOf(mounted.root).textContent, "1 queued");
    assert.equal(chipOf(mounted.root).getAttribute("aria-label"), "1 message queued");

    const strip = stripOf(mounted.root);
    assert.equal(strip.getAttribute("role"), "group");
    assert.equal(strip.getAttribute("aria-label"), "Queued messages");
    const clear = strip.find((el) => el.classList.contains("queue-clear"))!;
    assert.ok(clear, "Clear all control mounted");
    assert.equal(clear.getAttribute("aria-label"), "Clear all queued messages");
    assert.ok(textOf(strip).includes("Clear all"), "the visible label stays");
  });

  it("each live delta announces exactly its own sentence", () => {
    const mounted = mountChat({ sharedQueue: true });
    const live = liveOf(mounted.root);

    pushQueue(mounted, [ITEM_A], { lastDelta: "enqueued", live: true });
    pushQueue(mounted, [], { lastDelta: "delivered", live: true });
    assert.equal(live.textContent, "Started sending the queued message.");

    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
    pushQueue(mounted, [ITEM_A], { lastDelta: "removed", live: true });
    assert.equal(live.textContent, "Removed a queued message. 1 queued.");

    pushQueue(mounted, [ITEM_A], { lastDelta: "enqueued", live: true });
    pushQueue(mounted, [], { lastDelta: "cleared", live: true });
    assert.equal(live.textContent, "Cleared 1 queued message.");

    pushQueue(mounted, [ITEM_A, ITEM_B, ITEM_C], { lastDelta: "enqueued", live: true });
    pushQueue(mounted, [], { lastDelta: "cleared", live: true });
    assert.equal(live.textContent, "Cleared 3 queued messages.");

    pushQueue(mounted, [ITEM_A], { lastDelta: "enqueued", live: true });
    pushQueue(mounted, [], { lastDelta: "failed", live: true });
    assert.equal(live.textContent, "A queued message failed to send. It is under Failed to send.");

    pushQueue(mounted, [ITEM_A], { lastDelta: "enqueued", live: true });
    pushQueue(mounted, [], { lastDelta: "uncertain", live: true });
    assert.equal(live.textContent, "A queued message's delivery is uncertain. It is under Failed to send.");
  });

  it("a snapshot frame announces nothing and resets the delta baseline", () => {
    const mounted = mountChat({ sharedQueue: true });
    const live = liveOf(mounted.root);
    pushQueue(mounted, [ITEM_A], { lastDelta: "enqueued", live: true });
    const announced = live.textContent;

    pushQueue(mounted, [ITEM_A, ITEM_B, ITEM_C]);
    assert.equal(live.textContent, announced, "a snapshot tail never announces");
    assert.equal(rowsOf(mounted.root).length, 3, "the snapshot still rehydrates the rows");

    pushQueue(mounted, [ITEM_A, ITEM_B, ITEM_C, { id: "q4", preview: "fourth", truncated: false, attachments: 0 }], { lastDelta: "enqueued", live: true });
    assert.equal(live.textContent, "Added to the queue. 4 queued.");
  });

  it("a delivering row shows Sending now and offers no remove", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [ITEM_A, { id: "q2", preview: "second", truncated: false, attachments: 0, state: "delivering" }], { lastDelta: "delivered", live: true });
    const rows = rowsOf(mounted.root);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.dataset.state, undefined);
    assert.equal(rows[1]!.dataset.state, "delivering");
    const state = rows[1]!.find((el) => el.classList.contains("queue-item-state"));
    assert.ok(state, "the handoff state is readable text");
    assert.equal(state!.textContent, "Sending now");
    assert.equal(rows[1]!.find((el) => el.classList.contains("queue-remove")), undefined,
      "a delivering row cannot be removed");
    assert.ok(rows[0]!.find((el) => el.classList.contains("queue-remove")), "other rows stay removable");
  });

  it("a cancelable sent row offers Cancel and emits chat/queue-remove for its id", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [ITEM_A, { id: "q2", preview: "second", truncated: false, attachments: 0, state: "sent", cancelable: true }], {
      lastDelta: "delivered",
      live: true,
    });
    const rows = rowsOf(mounted.root);
    assert.equal(rows[1]!.dataset.state, "sent");
    assert.equal(rows[1]!.find((el) => el.classList.contains("queue-item-state"))!.textContent,
      "Sent, waiting for the agent");
    const cancel = rowRemove(rows[1]!);
    assert.equal(cancel.textContent, "×");
    assert.equal(cancel.getAttribute("aria-label"), "Cancel sent message 2");
    cancel.click();
    const intents = frames(mounted, "chat/queue-remove");
    assert.equal(intents.length, 1);
    assert.equal(intents[0]!.id, "q2");
    assert.equal(rows[1]!.find((el) => el.classList.contains("queue-item-state"))!.textContent,
      "Sent, waiting for the agent", "no optimistic row removal");
  });

  it("remove marks the acting control busy and never mutates the local list", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
    const remove = rowRemove(rowsOf(mounted.root)[1]!);
    remove.click();
    const intents = frames(mounted, "chat/queue-remove");
    assert.equal(intents.length, 1);
    assert.equal(intents[0]!.id, "q2");
    assert.equal(remove.getAttribute("aria-busy"), "true");
    assert.equal(remove.getAttribute("aria-disabled"), "true");
    assert.equal(remove.disabled, false, "never the native disabled property");
    assert.equal(rowsOf(mounted.root).length, 2, "the row stays until the next projection");
  });

  it("user-initiated removal restores focus to the row that takes its place", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [ITEM_A, ITEM_B, ITEM_C], { lastDelta: "enqueued", live: true });
    const removeB = rowRemove(rowsOf(mounted.root)[1]!);
    removeB.focus();
    removeB.click();
    pushQueue(mounted, [ITEM_A, ITEM_C], { lastDelta: "removed", live: true });
    const next = rowRemove(rowsOf(mounted.root)[1]!);
    assert.equal(mounted.document.activeElement, next, "focus follows the row that took its place");
  });

  it("a user clear returns focus to the composer once the strip hides", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
    const clear = stripOf(mounted.root).find((el) => el.classList.contains("queue-clear"))!;
    clear.focus();
    clear.click();
    pushQueue(mounted, [], { lastDelta: "cleared", live: true });
    assert.ok(mounted.document.activeElement === inputOf(mounted.root));
  });

  it("an unrelated push never moves focus", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
    const input = inputOf(mounted.root);
    input.focus();
    pushQueue(mounted, [ITEM_A, ITEM_B, ITEM_C], { lastDelta: "enqueued", live: true });
    assert.equal(mounted.document.activeElement, input);
  });

});

describe("composer queue handoff and clear controls (queue-steer §5.3)", () => {
  const HANDOFF: QueuedItem = { id: "h1", preview: "going out", truncated: false, attachments: 0, state: "sent" };

  it("shared: a handoff-only projection hides queued badges and Clear all while the row stays visible", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [HANDOFF]);
    assert.equal(chipOf(mounted.root).hasAttribute("hidden"), true, "count 0 hides the chip");
    assert.equal(stripOf(mounted.root).hasAttribute("hidden"), false, "the handoff row stays visible");
    assert.equal(stripOf(mounted.root).find((el) => el.classList.contains("queue-clear")), undefined,
      "no Clear all with nothing queued");
    const row = rowsOf(mounted.root)[0]!;
    assert.equal(row.dataset.state, "sent");
    assert.equal(row.find((el) => el.classList.contains("queue-item-state"))!.textContent, "Sent, waiting for the agent");
    assert.equal(row.find((el) => el.classList.contains("queue-remove")), undefined,
      "an unadvertised handoff row has no remove or cancel control");

    pushQueue(mounted, [{ id: "d1", preview: "sending", truncated: false, attachments: 0, state: "delivering", cancelable: true }]);
    const delivering = rowsOf(mounted.root)[0]!;
    assert.equal(delivering.find((el) => el.classList.contains("queue-item-state"))!.textContent, "Sending now");
    const cancel = rowRemove(delivering);
    assert.equal(cancel.getAttribute("aria-label"), "Cancel message 1");
    cancel.click();
    const removes = frames(mounted, "chat/queue-remove");
    assert.equal(removes.length, 1);
    assert.equal(removes[0]!.id, "d1");
    assert.equal(chipOf(mounted.root).hasAttribute("hidden"), true, "a cancelable handoff row is still not a queued row");
    assert.equal(stripOf(mounted.root).find((el) => el.classList.contains("queue-clear")), undefined);
  });

  it("shared: Clear all appears with a queued row beside the handoff and emits clear", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [HANDOFF, ITEM_A]);
    assert.equal(chipOf(mounted.root).textContent, "1 queued");
    assert.equal(chipOf(mounted.root).getAttribute("aria-label"), "1 message queued");
    const clear = stripOf(mounted.root).find((el) => el.classList.contains("queue-clear"));
    assert.ok(clear, "Clear all is offered while a queued row exists");
    clear!.click();
    assert.equal(frames(mounted, "chat/queue-clear").length, 1);
    assert.equal(rowsOf(mounted.root).length, 2, "no optimistic local clear");
  });

  it("clearing two queued rows keeps the handoff row and never counts it", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [HANDOFF, ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
    const live = liveOf(mounted.root);
    pushQueue(mounted, [HANDOFF], { lastDelta: "cleared", live: true });
    assert.equal(live.textContent, "Cleared 2 queued messages.", "K counts only the queued rows cleared");
    assert.equal(rowsOf(mounted.root).length, 1, "the handoff row stays");
    assert.equal(stripOf(mounted.root).find((el) => el.classList.contains("queue-clear")), undefined);
    assert.equal(chipOf(mounted.root).hasAttribute("hidden"), true);
  });

  it("shared: the composer trusts the host-projected queued count (never recomputes rows)", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({
      t: "queued-prompts",
      chatId: "c",
      count: 2,
      items: [HANDOFF],
      lastDelta: "enqueued",
      live: true,
    });
    assert.equal(chipOf(mounted.root).textContent, "2 queued", "the host count is authoritative");
    assert.ok(stripOf(mounted.root).find((el) => el.classList.contains("queue-clear")),
      "Clear all follows the host count");
  });
});


// queue-steer §5.5 / §11.17: a paused strip replaces Clear all with Send queued
// and Discard in both composer modes; announcements and live gating agree.
describe("composer paused queue strip (queue-steer §5.5)", () => {
  it("paused strip shows title, Send queued and Discard, no Clear all, and keeps per-row remove", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "paused", live: true, paused: true });
    assert.equal(chipOf(mounted.root).textContent, "2 queued", "badges keep N queued");
    const strip = stripOf(mounted.root);
    assert.equal(strip.find((el) => el.classList.contains("queue-preview-title"))!.textContent, "Queued · paused");
    assert.equal(strip.find((el) => el.classList.contains("queue-clear")), undefined, "Clear all is replaced");
    const send = strip.find((el) => el.classList.contains("queue-resume"))!;
    const discard = strip.find((el) => el.classList.contains("queue-discard"))!;
    assert.equal(send.textContent, "Send queued");
    assert.equal(discard.textContent, "Discard");
    assert.equal(rowsOf(mounted.root).length, 2);
    assert.ok(rowsOf(mounted.root)[0]!.find((el) => el.classList.contains("queue-remove")), "per-row remove stays");
    send.click();
    assert.equal(frames(mounted, "chat/queue-resume").length, 1);
    assert.equal(frames(mounted, "chat/queue-resume")[0]!.chatId, "c");
    discard.click();
    assert.equal(frames(mounted, "chat/queue-clear").length, 1);
    assert.equal(frames(mounted, "chat/queue-clear")[0]!.chatId, "c");
  });

  it("announces pause, resume and Discard from the projection", () => {
    const mounted = mountChat({ sharedQueue: true });
    const live = liveOf(mounted.root);
    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "paused", live: true, paused: true });
    assert.equal(live.textContent, "Queue paused. 2 queued.");
    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "resumed", live: true });
    assert.equal(live.textContent, "Sending the queue. 2 queued.");

    const discarded = mountChat({ sharedQueue: true });
    pushQueue(discarded, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
    pushQueue(discarded, [ITEM_A, ITEM_B], { lastDelta: "paused", live: true, paused: true });
    pushQueue(discarded, [], { lastDelta: "cleared", live: true });
    assert.equal(liveOf(discarded.root).textContent, "Cleared 2 queued messages.");
  });

  it("shared: Send queued and Discard follow Clear all focus rules", () => {
    const sendMounted = mountChat({ sharedQueue: true });
    pushQueue(sendMounted, [ITEM_A, ITEM_B], { lastDelta: "paused", live: true, paused: true });
    const send = stripOf(sendMounted.root).find((el) => el.classList.contains("queue-resume"))!;
    send.focus();
    send.click();
    pushQueue(sendMounted, [], { lastDelta: "delivered", live: true });
    assert.equal(sendMounted.document.activeElement, inputOf(sendMounted.root), "Send queued focus falls to composer");

    const discardMounted = mountChat({ sharedQueue: true });
    pushQueue(discardMounted, [ITEM_A, ITEM_B], { lastDelta: "paused", live: true, paused: true });
    const discard = stripOf(discardMounted.root).find((el) => el.classList.contains("queue-discard"))!;
    discard.focus();
    discard.click();
    pushQueue(discardMounted, [], { lastDelta: "cleared", live: true });
    assert.equal(discardMounted.document.activeElement, inputOf(discardMounted.root), "Discard focus falls to composer");
  });

  it("shared paused actions are inert while the connection is not live", () => {
    const mounted = mountChat({ sharedQueue: true, connection: "reconnecting" });
    pushQueue(mounted, [ITEM_A], { lastDelta: "paused", live: true, paused: true });
    const strip = stripOf(mounted.root);
    const send = strip.find((el) => el.classList.contains("queue-resume"))!;
    const discard = strip.find((el) => el.classList.contains("queue-discard"))!;
    assert.equal(send.getAttribute("aria-disabled"), "true");
    assert.equal(discard.getAttribute("aria-disabled"), "true");
    send.click();
    discard.click();
    assert.equal(frames(mounted, "chat/queue-resume").length, 0);
    assert.equal(frames(mounted, "chat/queue-clear").length, 0);
  });
});
