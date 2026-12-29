// Queue-steer stages 2/3: send-now next rows and the busy-send default.

import assert from "node:assert/strict";
import { byRole, Element, pressEnter } from "./support/fakeDom.js";
import { settle } from "./support/ticks.js";
import { disposeChatMounts } from "./support/chatMountHarness.js";
import {
  chipOf, enter, frames, inputOf, ITEM_A, ITEM_B, ITEM_C, liveOf, mountChat, pushQueue, rowRemove, rowsOf, sendNowOf,
  stripOf, type, type QueuedItem,
} from "./support/composerPendingFixture.js";

afterEach(disposeChatMounts);

// queue-steer stage 2: send-now next rows, Send now control and header focus.
describe("composer send-now and next rows (queue-steer stage 2)", () => {
  const NEXT: QueuedItem = { id: "n1", preview: "next message", truncated: false, attachments: 0, state: "next" };

  const sendNowOf = (root: Element): Element | undefined => byRole(root, "composer-send-now");

  it("renders next rows as Sends next, uncounted, with show/remove and no Clear all alone", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [ITEM_A, NEXT, ITEM_B]);
    assert.equal(chipOf(mounted.root).textContent, "2 queued", "next rows never count");
    const rows = rowsOf(mounted.root);
    assert.equal(rows.length, 3);
    assert.equal(rows[1]!.dataset.state, "next");
    assert.equal(rows[1]!.find((el) => el.classList.contains("queue-item-state"))!.textContent, "Sends next");
    const nextRemove = rowRemove(rows[1]!);
    assert.equal(nextRemove.getAttribute("aria-label"), "Remove next message 1 of 1");
    assert.ok(rows[1]!.find((el) => el.classList.contains("queue-show")), "next rows keep Show full message");
    assert.equal(rowRemove(rows[0]!).getAttribute("aria-label"), "Remove queued message 1 of 2",
      "next rows are not numbered as queued positions");
    assert.equal(rowRemove(rows[2]!).getAttribute("aria-label"), "Remove queued message 2 of 2");
    nextRemove.click();
    const removes = frames(mounted, "chat/queue-remove");
    assert.equal(removes.length, 1);
    assert.equal(removes[0]!.id, "n1");

    const nextOnly = mountChat({ sharedQueue: true });
    pushQueue(nextOnly, [NEXT]);
    assert.equal(chipOf(nextOnly.root).hasAttribute("hidden"), true);
    assert.equal(stripOf(nextOnly.root).hasAttribute("hidden"), false);
    assert.equal(stripOf(nextOnly.root).find((el) => el.classList.contains("queue-clear")), undefined,
      "next rows alone never offer Clear all");
  });

  it("shared: paused next-only strip offers Send queued and Discard, and Discard sends includeNext", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [NEXT], { lastDelta: "paused", live: true, paused: true });
    const strip = stripOf(mounted.root);
    assert.equal(strip.find((el) => el.classList.contains("queue-preview-title"))!.textContent, "Queued · paused");
    const send = strip.find((el) => el.classList.contains("queue-resume"));
    const discard = strip.find((el) => el.classList.contains("queue-discard"));
    assert.ok(send, "Send queued shows with next rows alone");
    assert.ok(discard, "Discard shows with next rows alone");
    assert.equal(send!.textContent, "Send queued");
    assert.equal(discard!.textContent, "Discard");
    assert.equal(strip.find((el) => el.classList.contains("queue-clear")), undefined);
    discard!.click();
    const clears = frames(mounted, "chat/queue-clear");
    assert.equal(clears.length, 1);
    assert.equal(clears[0]!.includeNext, true, "Discard asks for next rows too");
    send!.click();
    assert.equal(frames(mounted, "chat/queue-resume").length, 1);
  });

  it("announces next-row removal and Discard sentences", () => {
    const mounted = mountChat({ sharedQueue: true });
    const live = liveOf(mounted.root);
    pushQueue(mounted, [ITEM_A, NEXT], { lastDelta: "enqueued", live: true });
    pushQueue(mounted, [ITEM_A], { lastDelta: "next-removed", live: true });
    assert.equal(live.textContent, "Removed a message that was about to send.");

    const discarded = mountChat({ sharedQueue: true });
    const liveDiscard = liveOf(discarded.root);
    pushQueue(discarded, [ITEM_A, ITEM_B, NEXT], { lastDelta: "enqueued", live: true });
    pushQueue(discarded, [], { lastDelta: "discarded", live: true });
    assert.equal(liveDiscard.textContent,
      "Cleared 2 queued messages. Cleared 1 message that was about to send.");
  });

  it("shared: Send queued and Discard move focus to a remaining row control or Clear all", () => {
    const sendMounted = mountChat({ sharedQueue: true });
    pushQueue(sendMounted, [ITEM_A, ITEM_B], { lastDelta: "paused", live: true, paused: true });
    const send = stripOf(sendMounted.root).find((el) => el.classList.contains("queue-resume"))!;
    send.focus();
    send.click();
    pushQueue(sendMounted, [ITEM_A, ITEM_B], { lastDelta: "resumed", live: true });
    const firstRowRemove = rowRemove(rowsOf(sendMounted.root)[0]!);
    assert.equal(sendMounted.document.activeElement, firstRowRemove,
      "focus moves to the first remaining row's control");

    const discardMounted = mountChat({ sharedQueue: true });
    pushQueue(discardMounted, [ITEM_A, ITEM_B], { lastDelta: "paused", live: true, paused: true });
    const discard = stripOf(discardMounted.root).find((el) => el.classList.contains("queue-discard"))!;
    discard.focus();
    discard.click();
    // Discard removed the queued rows; the handoff row remains without a row control?
    pushQueue(discardMounted, [{ id: "h1", preview: "handoff", truncated: false, attachments: 0, state: "sent" }], {
      lastDelta: "discarded", live: true,
    });
    const handoffShow = rowsOf(discardMounted.root)[0]!.find((el) => el.classList.contains("queue-show"))!;
    assert.equal(discardMounted.document.activeElement, handoffShow);

    const clearMounted = mountChat({ sharedQueue: true });
    pushQueue(clearMounted, [ITEM_A], { lastDelta: "enqueued", live: true });
    const clear = stripOf(clearMounted.root).find((el) => el.classList.contains("queue-clear"))!;
    clear.focus();
    clear.click();
    pushQueue(clearMounted, [], { lastDelta: "cleared", live: true });
    assert.equal(clearMounted.document.activeElement, inputOf(clearMounted.root));
  });

  it("shared: the send-action button appears only while offered, sends the draft with send-now and ignores an empty draft like Send", () => {
    const mounted = mountChat({ sharedQueue: true });
    const input = inputOf(mounted.root);
    assert.equal(sendNowOf(mounted.root), undefined, "hidden at rest");
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true });
    assert.equal(sendNowOf(mounted.root), undefined, "no host fact means no control (v1/unknown)");
    mounted.update({ t: "queued-prompts", chatId: "c", count: 0, items: [], sendNowOffered: false });
    assert.equal(sendNowOf(mounted.root), undefined);

    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true, sendNowOffered: true, sendNowDefault: false });
    const control = sendNowOf(mounted.root)!;
    assert.ok(control, "offered while live v2 and busy");
    assert.equal(control.tag, "button");
    assert.equal(control.textContent, "Send now");
    assert.equal(control.getAttribute("aria-label"), "Send now");
    assert.equal(control.hasAttribute("aria-pressed"), false, "send action, not a toggle");
    assert.equal(control.hasAttribute("hidden"), false);
    assert.equal(control.hasAttribute("aria-disabled"), false, "never dimmed for an empty draft, like Send");
    control.click();
    assert.equal(frames(mounted, "chat/send").length, 0, "empty draft emits nothing");

    type(input, "send now one");
    control.focus();
    assert.equal(mounted.document.activeElement, control, "keyboard reachable");
    control.click();
    const sent = frames(mounted, "chat/send").at(-1)!;
    assert.equal(sent.mode, "send-now");
    mounted.update({ t: "submission-state", chatId: "c", state: "accepted" });
    assert.equal(input.value, "", "the submit path clears the composer");
    assert.equal(control.hasAttribute("aria-disabled"), false, "still not dimmed after the send empties the draft");

    mounted.update({ t: "turn", chatId: "c", phase: "idle", ready: true, sendNowOffered: false, sendNowDefault: true });
    assert.equal(sendNowOf(mounted.root), undefined, "idle hides it regardless of the default");
  });
});

// Queue-steer stage 3 (§4.2): busySendMode sets Enter's busy-send mode; the
// send-action button and Alt+Enter send with the other mode.
describe("composer busy-send default (queue-steer stage 3)", () => {
  const sendNowOf = (root: Element): Element | undefined => byRole(root, "composer-send-now");
  const altEnter = (input: Element): void => pressEnter(input, { altKey: true });

  it("shared: labels the send-action button with the other mode and updates live when sendNowDefault changes", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true, sendNowOffered: true, sendNowDefault: false });
    let control = sendNowOf(mounted.root)!;
    assert.equal(control.textContent, "Send now", "queue default offers send-now");
    assert.equal(control.getAttribute("aria-label"), "Send now");
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true, sendNowOffered: true, sendNowDefault: true });
    control = sendNowOf(mounted.root)!;
    assert.equal(control.textContent, "Queue", "sendNow default offers queue");
    assert.equal(control.getAttribute("aria-label"), "Add to queue");
    mounted.update({ t: "queued-prompts", chatId: "c", count: 0, items: [], sendNowOffered: true, sendNowDefault: false });
    assert.equal(sendNowOf(mounted.root)!.textContent, "Send now", "the queued-prompts fact also updates the label");
  });

  for (const { sharedQueue, label } of [
    { sharedQueue: true, label: "shared" },
    { sharedQueue: false, label: "shipped" },
  ]) {
    it(`${label}: clicking the send-action button sends the draft with the other mode and clears the composer`, () => {
      const mounted = mountChat({ sharedQueue });
      const input = inputOf(mounted.root);
      const accept = (): void => {
        if (sharedQueue) mounted.update({ t: "submission-state", chatId: "c", state: "accepted" });
      };
      mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true, sendNowOffered: true, sendNowDefault: false });
      type(input, "send now one");
      sendNowOf(mounted.root)!.click();
      const sendNowFrame = frames(mounted, "chat/send").at(-1)!;
      assert.equal(sendNowFrame.mode, "send-now");
      assert.equal(input.value, sharedQueue ? "send now one" : "", "shipped clears synchronously; shared stays until accepted");
      accept();
      assert.equal(input.value, "", "clicking uses the same draft clearing path as Enter");
      assert.equal(sendNowOf(mounted.root)!.hasAttribute("aria-disabled"), false);

      mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true, sendNowOffered: true, sendNowDefault: true });
      type(input, "queue from button");
      const control = sendNowOf(mounted.root)!;
      assert.equal(control.textContent, "Queue");
      control.click();
      const queuedFrame = frames(mounted, "chat/send").at(-1)!;
      assert.equal(queuedFrame.mode ?? "queue", "queue", "the Queue action sends with queue mode");
      accept();
      assert.equal(input.value, "");

      mounted.update({ t: "chat-attachments", chatId: "c", supported: true, attachments: [{ id: "a1", name: "note.txt", size: 3 }] });
      const attachmentsOnly = sendNowOf(mounted.root)!;
      attachmentsOnly.click();
      assert.deepEqual(frames(mounted, "chat/send").at(-1)!.attachmentIds, ["a1"]);
      const sendsBefore = frames(mounted, "chat/send").length;
      accept();
      attachmentsOnly.click();
      assert.equal(frames(mounted, "chat/send").length, sendsBefore, "clearing the chips empties the draft: a click sends nothing");
    });

    it(`${label}: Enter uses the default while offered; plain queue when not offered; Alt+Enter uses the other mode`, () => {
      const mounted = mountChat({ sharedQueue });
      const input = inputOf(mounted.root);
      const accept = (): void => {
        if (sharedQueue) mounted.update({ t: "submission-state", chatId: "c", state: "accepted" });
      };
      mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true, sendNowOffered: true, sendNowDefault: false });
      type(input, "enter default queue");
      enter(input);
      assert.equal(frames(mounted, "chat/send").at(-1)!.mode ?? "queue", "queue");
      accept();

      mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true, sendNowOffered: true, sendNowDefault: true });
      type(input, "enter default send now");
      enter(input);
      assert.equal(frames(mounted, "chat/send").at(-1)!.mode, "send-now", "Enter follows the sendNow default");
      accept();

      type(input, "alt from sendNow default");
      altEnter(input);
      assert.equal(frames(mounted, "chat/send").at(-1)!.mode ?? "queue", "queue", "Alt+Enter sends with the other mode");
      accept();

      mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true, sendNowOffered: true, sendNowDefault: false });
      type(input, "alt from queue default");
      altEnter(input);
      assert.equal(frames(mounted, "chat/send").at(-1)!.mode, "send-now", "Alt+Enter sends with the other mode");
      accept();

      mounted.update({ t: "turn", chatId: "c", phase: "idle", ready: true, sendNowOffered: false, sendNowDefault: true });
      assert.equal(sendNowOf(mounted.root), undefined, "not offered");
      type(input, "not offered enter");
      enter(input);
      assert.equal(frames(mounted, "chat/send").at(-1)!.mode ?? "queue", "queue", "Enter queues when not offered even with sendNow default");
      accept();
      type(input, "not offered alt");
      altEnter(input);
      assert.equal(frames(mounted, "chat/send").at(-1)!.mode ?? "queue", "queue", "Alt+Enter has no special mode when not offered");
      accept();
    });
  }
});
