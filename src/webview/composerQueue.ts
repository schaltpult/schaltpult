// The composer queue cluster out of createComposer: the queue surface
// renderer, the queue-show full-text handlers and the
// renderer-local queue state. Pure DOM; reads the live composer state through
// the port getters.

import { h } from "./dom.js";
import { canSendQueued, ON_ITS_WAY_TEXT, queuedBadgeLabel, queuedChipAriaLabel } from "../presentation/queueText.js";
import { missingAttachmentsText, SEND_LATER_COPY, scheduledText } from "../presentation/sendLater.js";
import { createSendLaterForm, type SendLaterForm } from "./sendLaterForm.js";
import { QUEUE_COPY } from "../presentation/queueActions.js";
import { continueLabel, USAGE_LIMIT_COPY, usageLimitText } from "../presentation/usageLimit.js";
import { messageText } from "../messages/catalog.js";
import type { QueuedPromptsView } from "../client/chatModel.js";
import type { QueuedPromptView, UsageLimitView } from "../wire/protocol.js";

// Queue-surface copy —
// module constants like COMPOSER_HELP_TEXT; only {n}/{i}/{k} interpolation.
const QUEUED_STRIP_TITLE = "Queued";
const QUEUED_PAUSED_TITLE = "Queued · paused";
const NEXT_ROW_REMOVED_SENTENCE = "Removed a message that was about to send.";
const nextRemoveLabel = (i: number, n: number): string => `Remove next message ${i} of ${n}`;
const queuedRemoveLabel = (i: number, n: number): string => `Remove queued message ${i} of ${n}`;
const queuedCancelLabel = (state: "delivering" | "sent", i: number): string =>
  state === "sent" ? `Cancel sent message ${i}` : `Cancel message ${i}`;
const queuedFilesSuffix = (k: number): string => `+${k} file(s)`;

const QUEUED_STRIP_LABEL = "Queued messages";
const QUEUED_CLEAR_LABEL = "Clear all queued messages";

export const EMPTY_QUEUED_VIEW: QueuedPromptsView = { count: 0, items: [] };

/** The sentence for one live membership change. `<n>` is
 * the post-change count, except for `cleared`, which counts what was cleared
 * (§13 #4/#5: "user clear of exactly one" reads 1). A `hold` is not a
 * membership change and has no sentence. */
function clearedQueuedSentence(count: number): string {
  return count === 1 ? "Cleared 1 queued message." : `Cleared ${count} queued messages.`;
}

function discardedAnnouncement(previous: QueuedPromptsView | null): string {
  const clearedQueued = previous?.count ?? 0;
  const clearedNext = previous?.items.filter((item) => item.state === "next").length ?? 0;
  const parts: string[] = [];
  if (clearedQueued > 0) parts.push(clearedQueuedSentence(clearedQueued));
  if (clearedNext > 0) parts.push(messageText("queue.cleared-next", { count: clearedNext }));
  return parts.join(" ");
}

function queueAnnouncement(
  delta: NonNullable<QueuedPromptsView["lastDelta"]>,
  n: number,
  previous: QueuedPromptsView | null,
): string {
  switch (delta) {
    case "enqueued": return `Added to the queue. ${n} queued.`;
    case "delivered": return "Started sending the queued message.";
    case "removed": return `Removed a queued message. ${n} queued.`;
    case "next-removed": return NEXT_ROW_REMOVED_SENTENCE;
    case "cleared": return clearedQueuedSentence(previous?.count ?? n);
    case "discarded": return discardedAnnouncement(previous);
    case "failed": return "A queued message failed to send. It is under Failed to send.";
    case "uncertain": return "A queued message's delivery is uncertain. It is under Failed to send.";
    case "paused": return `Queue paused. ${n} queued.`;
    case "resumed": return `Sending the queue. ${n} queued.`;
    case "scheduled":
    case "schedule-changed":
    case "schedule-late":
    case "schedule-removed": return SCHEDULE_ANNOUNCEMENTS[delta];
  }
}

const SCHEDULE_ANNOUNCEMENTS = {
  "scheduled": "Scheduled a message.",
  "schedule-changed": "Changed a scheduled message.",
  "schedule-late": "The time of a scheduled message has passed. It was not sent.",
  "schedule-removed": "Removed a scheduled message.",
} as const;

/** The one pending focus restoration, user-initiated only. */
type QueueFocusIntent =
  | { kind: "remove"; id: string; index: number }
  | { kind: "header" }
  | { kind: "show"; id: string; index: number };

/** Renderer-local queue view state; never a host queue fact. */
type ComposerQueueState = {
  /** Previous pushed queue projection (live-region deltas). */
  lastQueued: QueuedPromptsView | null;
  /** Focus moves only after the user's own remove/clear/show. */
  queueFocusPending: QueueFocusIntent | null;
  /** Renderer-local expansion state. */
  expandedQueueId: string | null;
  /** Single cached full text (bounded by the host enqueue cap). */
  queueFullText: { id: string; text: string } | null;
  /** The one row whose `chat/queue-show` request is in flight. */
  queueShowPendingId: string | null;
  /** The scheduled row being edited; its form keeps the typed text over every push. */
  editor: { id: string; form: SendLaterForm } | null;
  /** The row whose full text the editor waits for. */
  editPendingId: string | null;
  /** The question for a time after a usage limit without one. */
  limitForm: SendLaterForm | null;
};

export type ComposerQueuePort = {
  readonly queueStrip: HTMLElement;
  readonly queueLive: HTMLElement;
  readonly queueChip: HTMLElement;
  readonly input: HTMLTextAreaElement;
  readonly intents: {
    queueRemove(id: string): void;
    queueClear(includeNext?: boolean): void;
    queueResume(): void;
    queueShow(id: string): void;
    queueUpdate(id: string, change: { text?: string; sendAt?: number }): void;
    queueSend(id: string): void;
    limitContinue(sendAt?: number): void;
    limitDismiss(): void;
  };
  /** Live composer state; a getter, never a value copied at construction. */
  getState(): { sendNowOffered: boolean; queued: QueuedPromptsView };
  /** Live disposed flag; a getter, never a value copied at construction. */
  isDisposed(): boolean;
  connectionLive?: () => boolean;
};

export type ComposerQueue = {
  update(queued: QueuedPromptsView): void;
  queuedTextResult(id: string, result: { status: "present"; text: string } | { status: "absent" }): void;
  dispose(): void;
};

export function createComposerQueue(port: ComposerQueuePort): ComposerQueue {
  const { queueStrip, queueLive, queueChip, input, intents, connectionLive } = port;
  const stateOf = port.getState;
  const isDisposed = port.isDisposed;
  const queueState: ComposerQueueState = {
    lastQueued: null,
    queueFocusPending: null,
    expandedQueueId: null,
    queueFullText: null,
    queueShowPendingId: null,
    editor: null,
    editPendingId: null,
    limitForm: null,
  };

  /** What the strip shows, and its controls. A strip that would come out the same
   * is not rebuilt: that would swallow a click under way and drop the focus. */
  let strip: { key: string; form: SendLaterForm | undefined; removeButtons: HTMLButtonElement[]; showButtons: HTMLButtonElement[] } | undefined;
  /** A pressed control is marked busy in place; the next answer draws it anew. */
  function markBusy(button: HTMLButtonElement): void {
    button.setAttribute("aria-busy", "true");
    button.setAttribute("aria-disabled", "true");
    strip = undefined;
  }

  /** Chip + strip + live region — pure functions of the
   * pushed projection (no view-local
   * queue facts, byte-identical across live/reload/replay). */
  function updateQueueSurfaces(queued: QueuedPromptsView): void {
    const ids = new Set(queued.items.map((item) => item.id));
    if (queueState.expandedQueueId !== null && !ids.has(queueState.expandedQueueId)) queueState.expandedQueueId = null;
    if (queueState.queueShowPendingId !== null && !ids.has(queueState.queueShowPendingId)) queueState.queueShowPendingId = null;
    if (queueState.queueFullText !== null && !ids.has(queueState.queueFullText.id)) queueState.queueFullText = null;
    if (queueState.editPendingId !== null && !ids.has(queueState.editPendingId)) queueState.editPendingId = null;
    if (queueState.editor !== null && !queued.items.some((item) => item.id === queueState.editor!.id && item.state === "scheduled")) queueState.editor = null;
    if (queued.limit === undefined) queueState.limitForm = null;
    if (queueState.expandedQueueId === null && queueState.queueFullText !== null) queueState.queueFullText = null;
    renderQueueSurfaces(queued);
    queueState.lastQueued = {
      count: queued.count,
      items: [...queued.items],
      ...(queued.paused === true ? { paused: true as const } : {}),
    };
  }

  /** The shell's live connection fact, read at activation
   * so a stale render can never emit a queue intent. */
  function queueActionsLive(): boolean {
    return connectionLive === undefined || connectionLive();
  }

  /** Focus follows only a user-initiated removal/clear/show. */
  function resolveQueueFocus(
    queued: QueuedPromptsView,
    removeButtons: HTMLButtonElement[],
    showButtons: HTMLButtonElement[],
  ): void {
    const pending = queueState.queueFocusPending;
    if (pending === null) return;
    queueState.queueFocusPending = null;
    if (pending.kind === "header") {
      const clearControl = queueStrip.querySelector<HTMLButtonElement>(".queue-clear");
      (removeButtons[0] ?? showButtons[0] ?? clearControl ?? input).focus();
      return;
    }
    if (pending.kind === "show") {
      const target = showButtons.find((b) => b.dataset.queueId === pending.id)
        ?? showButtons[pending.index]
        ?? showButtons[pending.index - 1]
        ?? queueStrip.querySelector<HTMLButtonElement>(".queue-clear")
        ?? input;
      target.focus();
      return;
    }
    if (queued.items.some((item) => item.id === pending.id)) return; // refused or stale
    const next = removeButtons[pending.index] ?? removeButtons[pending.index - 1];
    const clearControl = queueStrip.querySelector<HTMLButtonElement>(".queue-clear");
    (next ?? clearControl ?? input).focus();
  }

  /** Both queue remove controls confirm, busy-lock and restore focus the same way. */
  function bindQueueRemove(button: HTMLButtonElement, index: number, id: string): void {
    button.addEventListener("click", () => {
      if (isDisposed() || !queueActionsLive()) return;
      markBusy(button);
      if (document.activeElement === button) queueState.queueFocusPending = { kind: "remove", id, index };
      intents.queueRemove(id);
    });
  }

  /** Re-render list-only changes (expansion/pending) from the last push. */
  function rerenderQueue(): void {
    renderQueueSurfaces(stateOf().queued);
  }

  /** Disclosure click for one row: untruncated rows expand locally from the
   * exact preview; truncated rows ask the host once. */
  function toggleQueueShow(item: QueuedPromptView, index: number): void {
    if (isDisposed()) return;
    if (queueState.queueShowPendingId === item.id) return;
    if (queueState.expandedQueueId === item.id) {
      queueState.expandedQueueId = null;
      queueState.queueFullText = null;
      queueState.queueFocusPending = { kind: "show", id: item.id, index };
      rerenderQueue();
      return;
    }
    if (queueState.expandedQueueId !== null) {
      queueState.expandedQueueId = null;
      if (queueState.queueFullText !== null && queueState.queueFullText.id !== item.id) queueState.queueFullText = null;
    }
    if (!item.truncated || (queueState.queueFullText !== null && queueState.queueFullText.id === item.id)) {
      queueState.expandedQueueId = item.id;
      queueState.queueFocusPending = { kind: "show", id: item.id, index };
      rerenderQueue();
      return;
    }
    queueState.queueShowPendingId = item.id;
    queueState.queueFocusPending = { kind: "show", id: item.id, index };
    rerenderQueue();
    intents.queueShow(item.id);
  }

  /** The host answered `chat/queue-show` for the one pending request. */
  function queuedTextResult(id: string, result: { status: "present"; text: string } | { status: "absent" }): void {
    if (!isDisposed() && id === queueState.editPendingId) {
      queueState.editPendingId = null;
      const item = stateOf().queued.items.find((entry) => entry.id === id);
      if (result.status === "present" && item?.state === "scheduled") openEditor(item, result.text);
      return;
    }
    if (isDisposed() || id !== queueState.queueShowPendingId) return;
    queueState.queueShowPendingId = null;
    const index = stateOf().queued.items.findIndex((item) => item.id === id);
    if (result.status === "present") {
      queueState.queueFullText = { id, text: result.text };
      queueState.expandedQueueId = id;
      if (index >= 0) queueState.queueFocusPending = { kind: "show", id, index };
      rerenderQueue();
      return;
    }
    if (queueState.expandedQueueId === id) queueState.expandedQueueId = null;
    if (queueState.queueFullText !== null && queueState.queueFullText.id === id) queueState.queueFullText = null;
    rerenderQueue();
    const active = document.activeElement;
    if (active === null || !active.isConnected) input.focus();
  }

  function openEditor(item: QueuedPromptView, text: string): void {
    const close = (): void => {
      queueState.editor = null;
      rerenderQueue();
      (queueStrip.querySelector<HTMLElement>(`.queue-edit[data-queue-id="${item.id}"]`) ?? input).focus();
    };
    const form = createSendLaterForm({
      confirm: SEND_LATER_COPY.save, text,
      ...(item.sendAt !== undefined ? { at: item.sendAt } : {}),
      submit({ at, text: changed }) {
        if (!queueActionsLive()) return "Not connected to the server.";
        if (at !== undefined || changed !== undefined) {
          intents.queueUpdate(item.id, { ...(changed !== undefined ? { text: changed } : {}), ...(at !== undefined ? { sendAt: at } : {}) });
        }
        close();
        return undefined;
      },
      close,
    });
    queueState.editor = { id: item.id, form };
    rerenderQueue();
    form.focus();
  }

  function openLimitForm(): void {
    const close = (): void => {
      queueState.limitForm = null;
      rerenderQueue();
      (queueStrip.querySelector<HTMLElement>(".limit-continue") ?? input).focus();
    };
    const form = createSendLaterForm({
      confirm: USAGE_LIMIT_COPY.confirm,
      submit({ at }) {
        if (!queueActionsLive()) return "Not connected to the server.";
        if (at !== undefined) intents.limitContinue(at);
        close();
        return undefined;
      },
      close,
    });
    queueState.limitForm = form;
    rerenderQueue();
    form.focus();
  }

  /** The agent stopped at a usage limit: go on after the reset, or not. */
  function limitRow(limit: UsageLimitView, live: boolean): HTMLElement {
    const row = h("div", "queue-item");
    row.dataset.role = "usage-limit";
    row.dataset.state = "limit";
    const text = h("span", "queue-text");
    text.textContent = usageLimitText(limit, Date.now());
    row.append(text);
    if (queueState.limitForm !== null) {
      row.append(queueState.limitForm.el);
      return row;
    }
    const action = (className: string, label: string, run: () => void): HTMLButtonElement => {
      const button = h("button", `queue-action ${className}`) as HTMLButtonElement;
      button.type = "button";
      button.textContent = label;
      if (!live) button.setAttribute("aria-disabled", "true");
      button.addEventListener("click", () => { if (!isDisposed() && queueActionsLive()) run(); });
      return button;
    };
    /** The answer takes the row away; the focus goes to the next control. */
    const leave = (run: () => void): void => {
      queueState.queueFocusPending = { kind: "header" };
      run();
    };
    row.append(
      action("limit-continue", continueLabel(limit, Date.now()), () => {
        if (limit.continueAt === undefined) openLimitForm();
        else leave(() => intents.limitContinue());
      }),
      action("limit-dismiss", USAGE_LIMIT_COPY.dismiss, () => leave(() => intents.limitDismiss())),
    );
    return row;
  }

  /** A row with a time of its own: when, Send now, Edit and remove. */
  function scheduledRow(item: QueuedPromptView, position: number, total: number, removeButtons: HTMLButtonElement[], live: boolean): HTMLElement {
    const row = h("div", "queue-item");
    row.dataset.queueId = item.id;
    row.dataset.state = "scheduled";
    if (item.held !== undefined) row.dataset.held = item.held;
    const editor = queueState.editor?.id === item.id ? queueState.editor.form : undefined;
    if (editor !== undefined) {
      row.append(editor.el);
      return row;
    }
    const text = h("span", "queue-text");
    text.textContent = item.preview;
    row.append(text, ...noteElements(item));
    const when = h("span", "queue-item-state");
    when.textContent = scheduledText(item, Date.now());
    const action = (className: string, label: string, run: () => void): HTMLButtonElement => {
      const button = h("button", className) as HTMLButtonElement;
      button.type = "button";
      button.dataset.queueId = item.id;
      button.textContent = label;
      button.setAttribute("aria-label", `${label}: scheduled message ${position} of ${total}`);
      if (!live) button.setAttribute("aria-disabled", "true");
      button.addEventListener("click", () => { if (!isDisposed() && queueActionsLive()) run(); });
      return button;
    };
    const remove = action("queue-remove", "×", () => {
      queueState.queueFocusPending = { kind: "remove", id: item.id, index: removeButtons.indexOf(remove) };
      intents.queueRemove(item.id);
    });
    remove.setAttribute("aria-label", `Remove scheduled message ${position} of ${total}`);
    row.append(
      when,
      action("queue-action queue-send", SEND_LATER_COPY.sendNow, () => intents.queueSend(item.id)),
      action("queue-action queue-edit", SEND_LATER_COPY.edit, () => {
        if (!item.truncated) return openEditor(item, item.preview);
        queueState.editPendingId = item.id;
        intents.queueShow(item.id);
      }),
      remove,
    );
    removeButtons.push(remove);
    return row;
  }

  /** Pull a queued row out of the queue and into the running turn. */
  function sendNowButton(item: QueuedPromptView, position: number, total: number, index: number, live: boolean): HTMLButtonElement {
    const button = h("button", "queue-action queue-send") as HTMLButtonElement;
    button.type = "button";
    button.dataset.queueId = item.id;
    button.textContent = SEND_LATER_COPY.sendNow;
    button.setAttribute("aria-label", `${SEND_LATER_COPY.sendNow}: queued message ${position} of ${total}`);
    if (!live) button.setAttribute("aria-disabled", "true");
    button.addEventListener("click", () => {
      if (isDisposed() || !queueActionsLive()) return;
      markBusy(button);
      if (document.activeElement === button) queueState.queueFocusPending = { kind: "remove", id: item.id, index };
      intents.queueSend(item.id);
    });
    return button;
  }

  function noteElements(item: QueuedPromptView): HTMLElement[] {
    const note = (text: string): HTMLElement => {
      const el = h("span", "queue-files");
      el.textContent = text;
      return el;
    };
    return [
      ...(item.attachments > 0 ? [note(queuedFilesSuffix(item.attachments))] : []),
      ...(item.missingAttachments !== undefined ? [note(missingAttachmentsText(item.missingAttachments))] : []),
    ];
  }

  /** The strip for these facts: the one on screen when it is the same. */
  function drawStrip(queued: QueuedPromptsView, live: boolean): { removeButtons: HTMLButtonElement[]; showButtons: HTMLButtonElement[] } {
    const form = queueState.editor?.form ?? queueState.limitForm ?? undefined;
    const key = JSON.stringify([
      live, stateOf().sendNowOffered, queued.count, queued.paused, queued.items,
      queued.limit === undefined ? "" : [usageLimitText(queued.limit, Date.now()), continueLabel(queued.limit, Date.now())], queueState.limitForm !== null,
      queueState.expandedQueueId, queueState.queueFullText, queueState.queueShowPendingId, queueState.editor?.id,
      queued.items.map(item => item.state === "scheduled" ? scheduledText(item, Date.now()) : ""),
    ]);
    if (strip !== undefined && strip.key === key && strip.form === form) return strip;
    const n = queued.count;
    const removeButtons: HTMLButtonElement[] = [];
    const showButtons: HTMLButtonElement[] = [];
    const focused = focusedControl();
    const scheduled = queued.items.filter((item) => item.state === "scheduled");
    const rows = queued.items.filter((item) => item.state !== "scheduled");
    // A rebuild takes the editor out of the page for a moment.
    const editing = form?.el.contains?.(document.activeElement) === true ? document.activeElement as HTMLElement : null;
    queueStrip.textContent = "";
    if (queueState.expandedQueueId !== null || queueState.editor !== null || queueState.limitForm !== null) queueStrip.dataset.expanded = "true";
    else delete queueStrip.dataset.expanded;
    queueStrip.setAttribute("role", "group");
    queueStrip.setAttribute("aria-label", QUEUED_STRIP_LABEL);
    if (queued.items.length > 0 || queued.limit !== undefined) queueStrip.removeAttribute("hidden");
    else queueStrip.setAttribute("hidden", "");
    if (queued.limit !== undefined) queueStrip.append(limitRow(queued.limit, live));
    if (rows.length > 0) {
      const head = h("div", "queue-preview-head");
      const title = h("span", "queue-preview-title");
      const paused = queued.paused === true;
      title.textContent = paused ? QUEUED_PAUSED_TITLE : QUEUED_STRIP_TITLE;
      const headerAction = (
        className: string,
        text: string,
        emit: () => void,
        ariaLabel?: string,
      ): HTMLButtonElement => {
        const button = h("button", className) as HTMLButtonElement;
        button.type = "button";
        button.textContent = text;
        if (ariaLabel !== undefined) button.setAttribute("aria-label", ariaLabel);
        if (!live) button.setAttribute("aria-disabled", "true");
        button.addEventListener("click", () => {
          if (isDisposed() || !queueActionsLive()) return;
          markBusy(button);
          if (document.activeElement === button) queueState.queueFocusPending = { kind: "header" };
          emit();
        });
        return button;
      };
      const hasNext = queued.items.some((item) => item.state === "next");
      // A paused store with any queued or next row offers Send queued/Discard;
      // next rows alone never show Clear all.
      if (paused && (n > 0 || hasNext)) {
        head.append(
          title,
          headerAction("queue-resume", QUEUE_COPY.send, () => intents.queueResume()),
          headerAction("queue-discard", QUEUE_COPY.discard, () => intents.queueClear(true)),
        );
      } else if (!paused && n > 0) {
        head.append(title, headerAction("queue-clear", QUEUE_COPY.clearAll, () => intents.queueClear(false), QUEUED_CLEAR_LABEL));
      } else {
        head.append(title);
      }
      queueStrip.appendChild(head);
      let position = 0;
      let nextPosition = 0;
      const total = rows.length;
      const nextTotal = queued.items.filter((item) => item.state === "next").length;
      rows.forEach((item, index) => {
        const expanded = queueState.expandedQueueId === item.id;
        const pending = queueState.queueShowPendingId === item.id;
        const row = h("div", "queue-item");
        row.dataset.queueId = item.id;
        if (expanded) row.dataset.expanded = "true";
        // While expanded, the full-text region is the only copy of the message.
        if (!expanded) {
          const text = h("span", "queue-text");
          text.textContent = item.preview; // host-bounded ≤280 chars; CSS 2-line clamp
          row.appendChild(text);
        }
        for (const note of noteElements(item)) row.appendChild(note);
        const isNext = item.state === "next";
        const handoff = item.state === "delivering" || item.state === "sent";
        if (handoff || isNext) {
          // A fact, not a delivery claim.
          // V9 (D6a): a v2 delivery keeps its row until the agent inserts it;
          // `sent` is the v2 request awaiting insertion; the agent
          // may still hold it, so its cancel is advertised per row.
          row.dataset.state = item.state!;
          const stateText = h("span", "queue-item-state");
          stateText.textContent = ON_ITS_WAY_TEXT[item.state as keyof typeof ON_ITS_WAY_TEXT];
          row.appendChild(stateText);
          if (isNext) nextPosition += 1;
        } else {
          position += 1;
        }
        const show = h("button", "queue-show") as HTMLButtonElement;
        show.type = "button";
        show.dataset.queueId = item.id;
        show.textContent = expanded ? "Hide full message" : "Show full message";
        const regionId = `queue-full-${item.id}`;
        show.setAttribute("aria-controls", regionId);
        show.setAttribute("aria-expanded", expanded ? "true" : "false");
        show.setAttribute("aria-label", `${expanded ? "Hide full message" : "Show full message"} ${index + 1} of ${total}`);
        if (pending) {
          show.setAttribute("aria-busy", "true");
          show.setAttribute("aria-disabled", "true");
        } else if (!live) {
          show.setAttribute("aria-disabled", "true");
        }
        show.addEventListener("click", () => {
          if (isDisposed() || !queueActionsLive()) return;
          toggleQueueShow(item, index);
        });
        row.appendChild(show);
        showButtons.push(show);
        if (canSendQueued(item, stateOf())) row.appendChild(sendNowButton(item, position, n, removeButtons.length, live));

        // `removeButtons` follows DOM order across waiting and cancel controls;
        // `position` numbers only waiting rows.
        if (!handoff || item.cancelable === true) {
          const remove = h("button", "queue-remove") as HTMLButtonElement;
          remove.type = "button";
          remove.textContent = "×";
          remove.setAttribute("aria-label", handoff ? queuedCancelLabel(item.state === "sent" ? "sent" : "delivering", index + 1)
            : isNext ? nextRemoveLabel(nextPosition, nextTotal) : queuedRemoveLabel(position, n));
          if (!live) remove.setAttribute("aria-disabled", "true");
          bindQueueRemove(remove, removeButtons.length, item.id);
          row.appendChild(remove);
          removeButtons.push(remove);
        }
        queueStrip.appendChild(row);

        if (expanded) {
          const full = h("div", "queue-full-text");
          full.id = regionId;
          full.setAttribute("role", "region");
          full.setAttribute("aria-label", `Full message for ${isNext ? "next" : "queued"} item ${index + 1} of ${total}`);
          full.textContent = item.truncated
            ? (queueState.queueFullText !== null && queueState.queueFullText.id === item.id ? queueState.queueFullText.text : item.preview)
            : item.preview;
          queueStrip.appendChild(full);
        }
      });
    }
    if (scheduled.length > 0) {
      const head = h("div", "queue-preview-head");
      const title = h("span", "queue-preview-title");
      title.textContent = SEND_LATER_COPY.rowsTitle;
      head.append(title);
      queueStrip.append(head, ...scheduled.map((item, index) => scheduledRow(item, index + 1, scheduled.length, removeButtons, live)));
    }
    editing?.focus();
    if (focused !== undefined && queueState.queueFocusPending === null) controlLike(focused)?.focus();
    strip = { key, form, removeButtons, showButtons };
    return strip;
  }

  /** The control of the strip with the focus, by its row and its kind. */
  function focusedControl(): { row: string | undefined; kind: string } | undefined {
    const active = document.activeElement as HTMLElement | null;
    if (active === null || active.tagName !== "BUTTON" || !queueStrip.contains(active)) return undefined;
    const kind = active.className.split(" ").at(-1);
    if (kind === undefined || kind === "" || active.closest("form") !== null) return undefined;
    return { row: (active.closest(".queue-item") as HTMLElement | null)?.dataset.queueId, kind };
  }

  function controlLike({ row, kind }: { row: string | undefined; kind: string }): HTMLElement | undefined {
    return Array.from(queueStrip.querySelectorAll<HTMLElement>(`.${kind}`))
      .find(button => (button.closest(".queue-item") as HTMLElement | null)?.dataset.queueId === row);
  }

  function renderQueueSurfaces(queued: QueuedPromptsView): void {
    // The host-projected count is the one queued (waiting) count — never
    // recomputed from rows. A handoff row stays visible but is not counted.
    const n = queued.count;
    queueChip.textContent = queuedBadgeLabel(n) ?? "";
    // Hidden never carries a "0 messages queued" name.
    if (n > 0) {
      queueChip.setAttribute("aria-label", queuedChipAriaLabel(n));
      queueChip.removeAttribute("hidden");
    } else {
      queueChip.setAttribute("hidden", "");
      queueChip.removeAttribute?.("aria-label");
    }

    queueLive.setAttribute("role", "status");
    queueLive.setAttribute("aria-atomic", "true");

    const { removeButtons, showButtons } = drawStrip(queued, queueActionsLive());

    // One sentence per LIVE delta, never from a count
    // comparison; a snapshot/tail frame only resets the baseline.
    if (queued.live === true && queued.lastDelta !== undefined) {
      queueLive.textContent = queueAnnouncement(queued.lastDelta, n, queueState.lastQueued);
    }
    resolveQueueFocus(queued, removeButtons, showButtons);
  }

  function dispose(): void {
    queueState.expandedQueueId = null;
    queueState.queueFullText = null;
    queueState.queueShowPendingId = null;
    queueState.editor = null;
    queueState.editPendingId = null;
  }

  return { update: updateQueueSurfaces, queuedTextResult, dispose };
}
