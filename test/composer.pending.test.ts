// 51-06 (COMP-01, QUEUE-02/04): the browser-only acceptance boundary and the
// shared, host-authoritative queue. Direct mount of the compiled chatMount with
// `capabilities: { sharedQueue: true }` — the native VSIX mount passes nothing
// and must stay byte-identical (each gate-off case re-asserts that).

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext, textOf } from "./support/fakeDom.js";
import type { InteractionCapabilities } from "../src/webview/interactionForms.js";

interface Mounted {
  sent: Record<string, unknown>[];
  root: Element;
  document: { activeElement: Element | null };
  update(message: unknown): void;
  dispose(): void;
}

interface QueuedItem {
  id: string;
  preview: string;
  truncated: boolean;
  attachments: number;
  state?: "delivering" | "sent" | "next";
  cancelable?: true;
}

const SHOW_CHAT = { t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent" } as const;

function mountChat(options: { sharedQueue: boolean; connection?: string }): Mounted {
  const env = minimalContext();
  if (options.connection !== undefined) env.root.dataset.connection = options.connection;
  const module = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "chatMount.js"));
  const mount = module.mountChatView as (input: {
    root: HTMLElement;
    bridge: { post(message: Record<string, unknown>): void; subscribe(listener: (message: unknown) => void): () => void; ready(): void };
    capabilities?: InteractionCapabilities;
  }) => { update(message: unknown): void; dispose(): void };
  const sent: Record<string, unknown>[] = [];
  const view = mount({
    root: env.root as unknown as HTMLElement,
    bridge: {
      post: (message) => sent.push(JSON.parse(JSON.stringify(message)) as Record<string, unknown>),
      subscribe: () => () => undefined,
      ready: () => undefined,
    },
    // TDD RED: `sharedQueue` is the capability this plan adds to the shared mount.
    capabilities: { sharedQueue: options.sharedQueue } as unknown as InteractionCapabilities,
  });
  view.update(SHOW_CHAT);
  return { sent, root: env.root, document: env.document, update: (message) => view.update(message), dispose: () => view.dispose() };
}

const findRole = (root: Element, role: string): Element | undefined =>
  root.find((el) => el.dataset.role === role);

const inputOf = (root: Element): Element => {
  const el = findRole(root, "composer-input");
  assert.ok(el, "composer input mounted");
  return el!;
};

const sendButton = (root: Element): Element => {
  const el = findRole(root, "composer-btn");
  assert.ok(el, "composer action button mounted");
  return el!;
};

const composerEl = (root: Element): Element => {
  const el = root.find((e) => e.classList.contains("composer"));
  assert.ok(el, ".composer root mounted");
  return el!;
};

const type = (input: Element, text: string): void => {
  input.value = text;
  input.dispatch("input");
};

const enter = (input: Element): void => { input.dispatch("keydown", { key: "Enter" }); };

const frames = (mounted: Mounted, command: string): Record<string, unknown>[] =>
  mounted.sent.filter((message) => message.command === command);

describe("51-06 shared acceptance boundary (COMP-01)", () => {
  it("a busy Enter keeps the text pending until the host accepts it", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true });
    const input = inputOf(mounted.root);
    type(input, "second");
    enter(input);

    const sends = frames(mounted, "chat/send");
    assert.equal(sends.length, 1, "one chat/send at emit");
    assert.equal(sends[0]!.text, "second");
    assert.equal(input.value, "second", "the captured text stays until acceptance");
    assert.equal(composerEl(mounted.root).dataset.submission, "pending");
    assert.equal(input.readOnly, true, "the captured text cannot drift while pending");
    assert.equal(input.getAttribute("aria-readonly"), "true");
    const button = sendButton(mounted.root);
    assert.equal(button.getAttribute("aria-busy"), "true");
    assert.equal(button.getAttribute("aria-disabled"), "true");
    assert.equal(button.disabled, false, "never the native disabled property");
  });

  it("a second activation while pending sends nothing", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true });
    const input = inputOf(mounted.root);
    type(input, "second");
    enter(input);
    enter(input);
    sendButton(mounted.root).click();
    assert.equal(frames(mounted, "chat/send").length, 1, "repeat Enter and Send add no frame");
    assert.equal(frames(mounted, "chat/cancel-turn").length, 0, "the pending control is inert");
  });

  it("accepted clears the captured text and chips once and restores editability", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "chat-attachments", chatId: "c", supported: true, attachments: [{ id: "a1", name: "shot.png", image: true }] });
    assert.ok(findRole(mounted.root, "attachment-row"), "a chip is present before the send");
    const input = inputOf(mounted.root);
    type(input, "second");
    enter(input);

    mounted.update({ t: "submission-state", chatId: "c", state: "accepted" });
    assert.equal(input.value, "", "text clears only on the accepted frame");
    assert.equal(findRole(mounted.root, "attachment-row"), undefined, "chips clear with the text");
    assert.equal(composerEl(mounted.root).dataset.submission, undefined);
    assert.equal(input.readOnly, false);
    assert.equal(input.hasAttribute("aria-readonly"), false);
    assert.equal(sendButton(mounted.root).getAttribute("aria-busy"), null);
    assert.equal(frames(mounted, "chat/draft").filter((m) => m.text === "").length, 1, "one draft reset");
    assert.equal(frames(mounted, "chat/send").length, 1, "acceptance never re-emits the send");
  });

  it("refused keeps the text and restores editability", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true });
    const input = inputOf(mounted.root);
    type(input, "second");
    enter(input);
    mounted.update({ t: "submission-state", chatId: "c", state: "refused" });
    assert.equal(input.value, "second");
    assert.equal(composerEl(mounted.root).dataset.submission, undefined);
    assert.equal(input.readOnly, false);
    assert.equal(frames(mounted, "chat/send").length, 1);
    enter(input);
    assert.equal(frames(mounted, "chat/send").length, 2, "editability is real: the next Enter sends");
  });

  it("unconfirmed keeps the text and lets a newer draft win", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true });
    const input = inputOf(mounted.root);
    type(input, "second");
    enter(input);
    mounted.update({ t: "submission-state", chatId: "c", state: "unconfirmed" });
    assert.equal(input.value, "second");
    assert.equal(composerEl(mounted.root).dataset.submission, "unconfirmed");
    assert.equal(input.readOnly, false, "a newer local draft is allowed to win");
    type(input, "newer");
    mounted.update({ t: "submission-state", chatId: "c", state: "confirmed" });
    assert.equal(input.value, "newer", "a confirmation never overwrites the newer draft");
  });

  it("gate off: the shipped boundary clears at emit and never marks a submission", () => {
    const mounted = mountChat({ sharedQueue: false });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true });
    const input = inputOf(mounted.root);
    type(input, "shipped");
    enter(input);
    assert.equal(frames(mounted, "chat/send").length, 1);
    assert.equal(input.value, "", "the native mount still clears at the accepted-send boundary");
    assert.equal(composerEl(mounted.root).dataset.submission, undefined);
    assert.equal(input.readOnly, false);
  });

  it("a not-ready chat refuses Enter and paste before emit", async () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: false });
    const input = inputOf(mounted.root);
    type(input, "held");
    enter(input);
    input.dispatch("paste", {
      clipboardData: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "s.png", arrayBuffer: async () => new Uint8Array([1]) }) }],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(frames(mounted, "chat/send").length, 0);
    assert.equal(frames(mounted, "chat/attach-paste-image").length, 0);
    assert.equal(input.value, "held");
    assert.equal(composerEl(mounted.root).dataset.submission, undefined);
  });
});

// --- 51-06 Task 2 (QUEUE-02/04, UI-SPEC §6.2-§6.4): the shared queue --------

const stripOf = (root: Element): Element => {
  const strip = findRole(root, "queue-preview");
  assert.ok(strip, "queue strip mounted");
  return strip!;
};

const liveOf = (root: Element): Element => {
  const live = findRole(root, "queue-live");
  assert.ok(live, "queue live region mounted");
  return live!;
};

const chipOf = (root: Element): Element => {
  const chip = root.find((el) => el.classList.contains("composer-pending-chip"));
  assert.ok(chip, "queue chip mounted");
  return chip!;
};

const rowsOf = (root: Element): Element[] =>
  stripOf(root).children.filter((el) => el.classList.contains("queue-item"));

const rowRemove = (row: Element): Element => {
  const remove = row.find((el) => el.classList.contains("queue-remove"));
  assert.ok(remove, "row remove control mounted");
  return remove!;
};

const pushQueue = (
  mounted: Mounted,
  items: QueuedItem[],
  options: { lastDelta?: string; live?: boolean; paused?: boolean } = {},
): void => {
  mounted.update({
    t: "queued-prompts",
    chatId: "c",
    count: items.filter((item) => item.state === undefined).length,
    items,
    ...(options.lastDelta !== undefined ? { lastDelta: options.lastDelta } : {}),
    ...(options.paused === true ? { paused: true } : {}),
    ...(options.live === true ? { live: true } : {}),
  });
};

const ITEM_A: QueuedItem = { id: "q1", preview: "first", truncated: false, attachments: 0 };
const ITEM_B: QueuedItem = { id: "q2", preview: "second", truncated: false, attachments: 2 };
const ITEM_C: QueuedItem = { id: "q3", preview: "third", truncated: false, attachments: 0 };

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

  it("gate off keeps every shipped sentence byte-for-byte", () => {
    const mounted = mountChat({ sharedQueue: false });
    const live = liveOf(mounted.root);
    pushQueue(mounted, [ITEM_A, ITEM_B]);
    assert.equal(live.textContent, "Queued message 2.");
    pushQueue(mounted, [ITEM_A], { lastDelta: "delivered" });
    assert.equal(live.textContent, "Sent queued message.");
    assert.equal(chipOf(mounted.root).getAttribute("aria-label"), "1 message queued",
      "the shipped one-item chip name is unchanged for the native mount");
    pushQueue(mounted, [], { lastDelta: "removed" });
    assert.equal(live.textContent, "Removed queued message. 0 queued.");
    // The deltas this phase adds fall back to the shipped removal sentence.
    pushQueue(mounted, [ITEM_A], { lastDelta: "enqueued" });
    pushQueue(mounted, [], { lastDelta: "failed" });
    assert.equal(live.textContent, "Removed queued message. 0 queued.");
    pushQueue(mounted, [ITEM_A], { lastDelta: "enqueued" });
    pushQueue(mounted, [], { lastDelta: "uncertain" });
    assert.equal(live.textContent, "Removed queued message. 0 queued.");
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
    assert.equal(mounted.document.activeElement, inputOf(mounted.root));
  });

  it("an unrelated push never moves focus", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
    const input = inputOf(mounted.root);
    input.focus();
    pushQueue(mounted, [ITEM_A, ITEM_B, ITEM_C], { lastDelta: "enqueued", live: true });
    assert.equal(mounted.document.activeElement, input);
  });

  it("an untruncated row expands locally in the shared composer without emitting an intent", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
    const show = rowsOf(mounted.root)[0]!.find((el) => el.classList.contains("queue-show"))!;
    assert.ok(show, "every row has a disclosure control");
    assert.equal(show.getAttribute("aria-label"), "Show full message 1 of 2");
    show.click();
    assert.equal(frames(mounted, "chat/queue-show").length, 0, "exact preview needs no host fetch");
    const strip = stripOf(mounted.root);
    assert.equal(strip.dataset.expanded, "true");
    const full = strip.children.find((el) => el.classList.contains("queue-full-text"))!;
    assert.equal(full.textContent, ITEM_A.preview);
    assert.equal(full.getAttribute("aria-label"), "Full message for queued item 1 of 2");
    const rebuilt = rowsOf(mounted.root)[0]!.find((el) => el.classList.contains("queue-show"))!;
    assert.equal(rebuilt.getAttribute("aria-expanded"), "true");
    assert.equal(mounted.document.activeElement, rebuilt, "focus stays on the disclosure");
    assert.equal(rowsOf(mounted.root)[0]!.find((el) => el.classList.contains("queue-text")), undefined,
      "the preview is omitted while the full text is the only copy");
  });

  it("a truncated row requests the host text once, shows it on present, and restores focus", () => {
    const mounted = mountChat({ sharedQueue: true });
    const truncated: QueuedItem = { id: "q-long", preview: "p".repeat(280), truncated: true, attachments: 0 };
    pushQueue(mounted, [ITEM_A, truncated], { lastDelta: "enqueued", live: true });
    const show = rowsOf(mounted.root)[1]!.find((el) => el.classList.contains("queue-show"))!;
    show.click();
    assert.equal(frames(mounted, "chat/queue-show").length, 1);
    assert.equal(frames(mounted, "chat/queue-show")[0]!.id, "q-long");
    const busy = rowsOf(mounted.root)[1]!.find((el) => el.classList.contains("queue-show"))!;
    assert.equal(busy.getAttribute("aria-busy"), "true");
    busy.click();
    assert.equal(frames(mounted, "chat/queue-show").length, 1, "pending clicks are inert");

    const exact = `p`.repeat(280) + " tail that is long";
    mounted.update({ t: "queued-prompt-text", chatId: "c", id: "q-long", status: "present", text: exact });
    const strip = stripOf(mounted.root);
    assert.equal(strip.dataset.expanded, "true");
    const full = strip.children.find((el) => el.classList.contains("queue-full-text"))!;
    assert.equal(full.textContent, exact, "exact host full text rendered");
    const answerShow = rowsOf(mounted.root)[1]!.find((el) => el.classList.contains("queue-show"))!;
    assert.equal(answerShow.getAttribute("aria-expanded"), "true");
    assert.equal(answerShow.textContent, "Hide full message");
    assert.equal(mounted.document.activeElement, answerShow, "focus returns to the row disclosure");
    assert.equal(rowsOf(mounted.root)[1]!.find((el) => el.classList.contains("queue-text")), undefined,
      "the truncated preview is not shown beside the host full text");
    answerShow.click();
    assert.equal(stripOf(mounted.root).children.some((el) => el.classList.contains("queue-full-text")), false);
    assert.equal(stripOf(mounted.root).dataset.expanded, undefined);
  });

  it("an absent answer clears pending and drops the expansion for that id", () => {
    const mounted = mountChat({ sharedQueue: true });
    const truncated: QueuedItem = { id: "q-long", preview: "p".repeat(280), truncated: true, attachments: 0 };
    pushQueue(mounted, [truncated], { lastDelta: "enqueued", live: true });
    const show = rowsOf(mounted.root)[0]!.find((el) => el.classList.contains("queue-show"))!;
    show.focus();
    show.click();
    mounted.update({ t: "queued-prompt-text", chatId: "c", id: "q-long", status: "absent" });
    const rebuilt = rowsOf(mounted.root)[0]!.find((el) => el.classList.contains("queue-show"))!;
    assert.equal(rebuilt.getAttribute("aria-busy"), null);
    assert.equal(stripOf(mounted.root).dataset.expanded, undefined);
    assert.equal(mounted.document.activeElement, inputOf(mounted.root), "lost focus returns to the composer input");
  });

  it("projection drops clear expansion and cached text while retained ids keep it", () => {
    const mounted = mountChat({ sharedQueue: true });
    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
    rowsOf(mounted.root)[0]!.find((el) => el.classList.contains("queue-show"))!.click();
    assert.equal(stripOf(mounted.root).dataset.expanded, "true");
    pushQueue(mounted, [ITEM_A, ITEM_B, ITEM_C], { lastDelta: "enqueued", live: true });
    assert.equal(stripOf(mounted.root).dataset.expanded, "true", "retained id keeps expansion");
    pushQueue(mounted, [ITEM_B, ITEM_C], { lastDelta: "removed", live: true });
    assert.equal(stripOf(mounted.root).dataset.expanded, undefined);
    assert.equal(stripOf(mounted.root).children.some((el) => el.classList.contains("queue-full-text")), false);
  });
});

// --- 51-06 Task 3 (UI-SPEC §11): reconnect and the inert gating -------------

describe("51-06 reconnect reconciliation (QUEUE-04)", () => {
  it("a not-live connection leaves the queue visible and inert", () => {
    const mounted = mountChat({ sharedQueue: true, connection: "reconnecting" });
    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
    const rows = rowsOf(mounted.root);
    assert.equal(rows.length, 2, "the installed rows stay visible");
    const remove = rowRemove(rows[0]!);
    assert.equal(remove.getAttribute("aria-disabled"), "true");
    const show = rows[0]!.find((el) => el.classList.contains("queue-show"))!;
    assert.equal(show.getAttribute("aria-disabled"), "true", "host-fetch disclosure is inert offline");
    show.click();
    assert.equal(stripOf(mounted.root).children.some((el) => el.classList.contains("queue-full-text")), false,
      "offline row never expands");
    assert.equal(stripOf(mounted.root).dataset.expanded, undefined);
    assert.equal(frames(mounted, "chat/queue-show").length, 0, "offline disclosure emits nothing");
    remove.click();
    const clear = stripOf(mounted.root).find((el) => el.classList.contains("queue-clear"))!;
    assert.equal(clear.getAttribute("aria-disabled"), "true");
    assert.ok(textOf(stripOf(mounted.root)).includes("Clear all"), "the label stays readable");
    clear.click();
    assert.equal(frames(mounted, "chat/queue-remove").length, 0, "an inert remove emits nothing");
    assert.equal(frames(mounted, "chat/queue-clear").length, 0, "an inert clear emits nothing");
    assert.equal(rowsOf(mounted.root).length, 2, "nothing was removed locally");
  });

  it("a snapshot rehydrates silently and never clears a typed draft", () => {
    const mounted = mountChat({ sharedQueue: true });
    const live = liveOf(mounted.root);
    pushQueue(mounted, [ITEM_A], { lastDelta: "enqueued", live: true });
    const announced = live.textContent;
    const input = inputOf(mounted.root);
    type(input, "typed while away");
    pushQueue(mounted, [ITEM_A, ITEM_B, ITEM_C]);
    assert.equal(live.textContent, announced, "a snapshot install announces nothing");
    assert.equal(rowsOf(mounted.root).length, 3, "the rows equal the snapshot");
    assert.equal(input.value, "typed while away", "the newer draft survives the install");
  });

  it("typing and paste stay usable while a turn runs", async () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true });
    const input = inputOf(mounted.root);
    type(input, "still editing");
    assert.ok(frames(mounted, "chat/draft").some((frame) => frame.text === "still editing"));
    input.dispatch("paste", {
      clipboardData: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "s.png", arrayBuffer: async () => new Uint8Array([1]) }) }],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(frames(mounted, "chat/attach-paste-image").length, 1, "paste stays usable during a turn");
  });
});


// queue-steer stage 1 (§5.3/§5.4/§11.5/§11.6): handoff rows are never queued
// rows; Clear all exposes only waiting rows and both composer modes agree.
describe("composer queue handoff and clear controls (queue-steer §5.3)", () => {
  const HANDOFF: QueuedItem = { id: "h1", preview: "going out", truncated: false, attachments: 0, state: "sent" };

  for (const sharedQueue of [true, false]) {
    const label = sharedQueue ? "shared" : "shipped";

    it(`${label}: a handoff-only projection hides queued badges and Clear all while the row stays visible`, () => {
      const mounted = mountChat({ sharedQueue });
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

    it(`${label}: Clear all appears with a queued row beside the handoff and emits clear`, () => {
      const mounted = mountChat({ sharedQueue });
      pushQueue(mounted, [HANDOFF, ITEM_A]);
      assert.equal(chipOf(mounted.root).textContent, "1 queued");
      assert.equal(chipOf(mounted.root).getAttribute("aria-label"), "1 message queued");
      const clear = stripOf(mounted.root).find((el) => el.classList.contains("queue-clear"));
      assert.ok(clear, "Clear all is offered while a queued row exists");
      clear!.click();
      assert.equal(frames(mounted, "chat/queue-clear").length, 1);
      assert.equal(rowsOf(mounted.root).length, 2, "no optimistic local clear");
    });

    it(`${label}: clearing two queued rows keeps the handoff row and never counts it`, () => {
      const mounted = mountChat({ sharedQueue });
      pushQueue(mounted, [HANDOFF, ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
      const live = liveOf(mounted.root);
      pushQueue(mounted, [HANDOFF], { lastDelta: "cleared", live: true });
      if (sharedQueue) {
        assert.equal(live.textContent, "Cleared 2 queued messages.", "K counts only the queued rows cleared");
      } else {
        assert.equal(live.textContent.includes("3 queued"), false, "the handoff row is never counted");
      }
      assert.equal(rowsOf(mounted.root).length, 1, "the handoff row stays");
      assert.equal(stripOf(mounted.root).find((el) => el.classList.contains("queue-clear")), undefined);
      assert.equal(chipOf(mounted.root).hasAttribute("hidden"), true);
    });

    it(`${label}: the composer trusts the host-projected queued count (never recomputes rows)`, () => {
      const mounted = mountChat({ sharedQueue });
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
  }
});


// queue-steer §5.5 / §11.17: a paused strip replaces Clear all with Send queued
// and Discard in both composer modes; announcements and live gating agree.
describe("composer paused queue strip (queue-steer §5.5)", () => {
  for (const sharedQueue of [true, false]) {
    const label = sharedQueue ? "shared" : "shipped";

    it(`${label}: paused strip shows title, Send queued and Discard, no Clear all, and keeps per-row remove`, () => {
      const mounted = mountChat({ sharedQueue });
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

    it(`${label}: announces pause, resume and Discard from the projection`, () => {
      const mounted = mountChat({ sharedQueue });
      const live = liveOf(mounted.root);
      pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
      pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "paused", live: true, paused: true });
      assert.equal(live.textContent, "Queue paused. 2 queued.");
      pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "resumed", live: true });
      assert.equal(live.textContent, "Sending the queue. 2 queued.");

      const discarded = mountChat({ sharedQueue });
      pushQueue(discarded, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
      pushQueue(discarded, [ITEM_A, ITEM_B], { lastDelta: "paused", live: true, paused: true });
      pushQueue(discarded, [], { lastDelta: "cleared", live: true });
      assert.equal(liveOf(discarded.root).textContent, "Cleared 2 queued messages.");
    });

    it(`${label}: Send queued and Discard follow Clear all focus rules`, () => {
      const sendMounted = mountChat({ sharedQueue });
      pushQueue(sendMounted, [ITEM_A, ITEM_B], { lastDelta: "paused", live: true, paused: true });
      const send = stripOf(sendMounted.root).find((el) => el.classList.contains("queue-resume"))!;
      send.focus();
      send.click();
      pushQueue(sendMounted, [], { lastDelta: "delivered", live: true });
      assert.equal(sendMounted.document.activeElement, inputOf(sendMounted.root), "Send queued focus falls to composer");

      const discardMounted = mountChat({ sharedQueue });
      pushQueue(discardMounted, [ITEM_A, ITEM_B], { lastDelta: "paused", live: true, paused: true });
      const discard = stripOf(discardMounted.root).find((el) => el.classList.contains("queue-discard"))!;
      discard.focus();
      discard.click();
      pushQueue(discardMounted, [], { lastDelta: "cleared", live: true });
      assert.equal(discardMounted.document.activeElement, inputOf(discardMounted.root), "Discard focus falls to composer");
    });
  }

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

// queue-steer stage 2: send-now next rows, Send now control and header focus.
describe("composer send-now and next rows (queue-steer stage 2)", () => {
  const NEXT: QueuedItem = { id: "n1", preview: "next message", truncated: false, attachments: 0, state: "next" };

  const sendNowOf = (root: Element): Element | undefined =>
    root.find((el) => el.dataset.role === "composer-send-now");

  for (const sharedQueue of [true, false]) {
    const label = sharedQueue ? "shared" : "shipped";

    it(`${label}: renders next rows as Sends next, uncounted, with show/remove and no Clear all alone`, () => {
      const mounted = mountChat({ sharedQueue });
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

      const nextOnly = mountChat({ sharedQueue });
      pushQueue(nextOnly, [NEXT]);
      assert.equal(chipOf(nextOnly.root).hasAttribute("hidden"), true);
      assert.equal(stripOf(nextOnly.root).hasAttribute("hidden"), false);
      assert.equal(stripOf(nextOnly.root).find((el) => el.classList.contains("queue-clear")), undefined,
        "next rows alone never offer Clear all");
    });

    it(`${label}: paused next-only strip offers Send queued and Discard, and Discard sends includeNext`, () => {
      const mounted = mountChat({ sharedQueue });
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

    it(`${label}: announces next-row removal and Discard sentences`, () => {
      const mounted = mountChat({ sharedQueue });
      const live = liveOf(mounted.root);
      pushQueue(mounted, [ITEM_A, NEXT], { lastDelta: "enqueued", live: true });
      pushQueue(mounted, [ITEM_A], { lastDelta: "next-removed", live: true });
      assert.equal(live.textContent, "Removed a message that was about to send.");

      const discarded = mountChat({ sharedQueue });
      const liveDiscard = liveOf(discarded.root);
      pushQueue(discarded, [ITEM_A, ITEM_B, NEXT], { lastDelta: "enqueued", live: true });
      pushQueue(discarded, [], { lastDelta: "discarded", live: true });
      assert.equal(liveDiscard.textContent,
        "Cleared 2 queued messages. Cleared 1 message that was about to send.");
    });

    it(`${label}: Send queued and Discard move focus to a remaining row control or Clear all`, () => {
      const sendMounted = mountChat({ sharedQueue });
      pushQueue(sendMounted, [ITEM_A, ITEM_B], { lastDelta: "paused", live: true, paused: true });
      const send = stripOf(sendMounted.root).find((el) => el.classList.contains("queue-resume"))!;
      send.focus();
      send.click();
      pushQueue(sendMounted, [ITEM_A, ITEM_B], { lastDelta: "resumed", live: true });
      const firstRowRemove = rowRemove(rowsOf(sendMounted.root)[0]!);
      assert.equal(sendMounted.document.activeElement, firstRowRemove,
        "focus moves to the first remaining row's control");

      const discardMounted = mountChat({ sharedQueue });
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

      const clearMounted = mountChat({ sharedQueue });
      pushQueue(clearMounted, [ITEM_A], { lastDelta: "enqueued", live: true });
      const clear = stripOf(clearMounted.root).find((el) => el.classList.contains("queue-clear"))!;
      clear.focus();
      clear.click();
      pushQueue(clearMounted, [], { lastDelta: "cleared", live: true });
      assert.equal(clearMounted.document.activeElement, inputOf(clearMounted.root));
    });

    it(`${label}: the send-action button appears only while offered, sends the draft with send-now and ignores an empty draft like Send`, () => {
      const mounted = mountChat({ sharedQueue });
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
      if (sharedQueue) mounted.update({ t: "submission-state", chatId: "c", state: "accepted" });
      assert.equal(input.value, "", "the submit path clears the composer");
      assert.equal(control.hasAttribute("aria-disabled"), false, "still not dimmed after the send empties the draft");

      mounted.update({ t: "turn", chatId: "c", phase: "idle", ready: true, sendNowOffered: false, sendNowDefault: true });
      assert.equal(sendNowOf(mounted.root), undefined, "idle hides it regardless of the default");
    });
  }
});

// Queue-steer stage 3 (§4.2): busySendMode sets Enter's busy-send mode; the
// send-action button and Alt+Enter send with the other mode.
describe("composer busy-send default (queue-steer stage 3)", () => {
  const sendNowOf = (root: Element): Element | undefined =>
    root.find((el) => el.dataset.role === "composer-send-now");
  const altEnter = (input: Element): void => { input.dispatch("keydown", { key: "Enter", altKey: true }); };

  for (const sharedQueue of [true, false]) {
    const label = sharedQueue ? "shared" : "shipped";

    it(`${label}: labels the send-action button with the other mode and updates live when sendNowDefault changes`, () => {
      const mounted = mountChat({ sharedQueue });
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

describe("shared composer input-less slash commands", () => {
  function mountWithCommand(): Mounted {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({
      t: "session-meta",
      chatId: "c",
      bannerTitle: "demo-agent",
      usage: null,
      availableCommands: [{ name: "run", description: "Run it" }],
    });
    mounted.update({
      t: "chat-attachments",
      chatId: "c",
      supported: true,
      attachments: [{ id: "a1", name: "shot.png", image: true }],
    });
    return mounted;
  }

  it("a refused popup command keeps its text and attached chips in the composer", () => {
    const mounted = mountWithCommand();
    const input = inputOf(mounted.root);
    type(input, "/r");
    assert.ok(findRole(mounted.root, "slash-popup"), "popup opens for the typed command");
    enter(input);
    const sends = frames(mounted, "chat/send");
    assert.equal(sends.length, 1);
    assert.equal(sends[0]!.text, "/run", "the whole command is sent");
    assert.equal(sends[0]!.attachmentIds, undefined, "a text-only command sends no attachments");
    assert.equal(input.value, "/run", "the command stays in the composer while pending");
    assert.equal(composerEl(mounted.root).dataset.submission, "pending");
    mounted.update({ t: "submission-state", chatId: "c", state: "refused" });
    assert.equal(input.value, "/run", "the refused command is kept like a refused prompt");
    assert.equal(composerEl(mounted.root).dataset.submission, undefined);
    assert.ok(findRole(mounted.root, "attachment-row"), "attached chips stay attached");
    assert.equal(frames(mounted, "chat/draft").at(-1)?.text, "/run", "the host draft matches the kept text");
  });

  it("an accepted popup command clears its text and keeps attached chips", () => {
    const mounted = mountWithCommand();
    const input = inputOf(mounted.root);
    type(input, "/r");
    enter(input);
    mounted.update({ t: "submission-state", chatId: "c", state: "accepted" });
    assert.equal(input.value, "", "accepted clears the command text");
    assert.ok(findRole(mounted.root, "attachment-row"), "attached chips stay attached");
  });
});
