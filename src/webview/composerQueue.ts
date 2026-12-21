// The composer queue cluster out of createComposer: the queue surface
// renderer (shared/shipped styles), the queue-show full-text handlers and the
// renderer-local queue state. Pure DOM; reads the live composer state through
// the port getters.

import { h } from "./dom.js";
import { queuedBadgeLabel, queuedChipAriaLabel } from "../presentation/queueText.js";
import { messageText } from "../messages/catalog.js";
import type { QueuedPromptDelta, QueuedPromptView } from "../wire/protocol.js";

// Queue-surface copy —
// module constants like COMPOSER_HELP_TEXT; only {n}/{i}/{k} interpolation.
const QUEUED_STRIP_TITLE = "Queued";
const QUEUED_PAUSED_TITLE = "Queued · paused";
const QUEUED_CLEAR_ALL = "Clear all";
const QUEUED_SEND = "Send queued";
const QUEUED_DISCARD = "Discard";
const QUEUED_SENT_ANNOUNCEMENT = "Sent queued message.";
const NEXT_ROW_LABEL = "Sends next";
const NEXT_ROW_REMOVED_SENTENCE = "Removed a message that was about to send.";
const nextRemoveLabel = (i: number, n: number): string => `Remove next message ${i} of ${n}`;
const queuedRemoveLabel = (i: number, n: number): string => `Remove queued message ${i} of ${n}`;
const queuedCancelLabel = (state: "delivering" | "sent", i: number): string =>
  state === "sent" ? `Cancel sent message ${i}` : `Cancel message ${i}`;
const queuedFilesSuffix = (k: number): string => `+${k} file(s)`;

// Browser-only shared copy and
// names. Every one of these is selected by the sharedQueue capability; the
// native mount keeps the shipped strings above byte-for-byte.
const SHARED_QUEUED_STRIP_LABEL = "Queued messages";
const SHARED_QUEUED_CLEAR_LABEL = "Clear all queued messages";
const SHARED_SENDING_NOW = "Sending now";
/** V9 (D6a): a v2 prompt is on the wire, not yet inserted. */
const QUEUE_SENT_WAITING_LABEL = "Sent, waiting for the agent";

/** Which queue copy and controls the composer draws: `shared` is the sharedQueue capability. */
type QueueStyle = "shared" | "shipped";

export interface QueuedPromptsView {
  count: number;
  items: readonly QueuedPromptView[];
  /** Host-owned cause of the last membership change. */
  lastDelta?: QueuedPromptDelta;
  /** The FIFO is paused after a user Stop; rows wait until resumed or cleared. */
  paused?: true;
  /** A live membership push; absent on a snapshot/tail frame. */
  live?: true;
}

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

function sharedQueueAnnouncement(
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
  }
}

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
  };
  /** Live composer state; a getter, never a value copied at construction. */
  getState(): { sharedQueue: boolean; queued: QueuedPromptsView };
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
  };

  /** Chip + strip + live region — pure functions of the
   * pushed projection; the strip DOM is rebuilt every push (no view-local
   * queue facts, byte-identical across live/reload/replay). The capability selects the
   * shared copy behind the capability; the shipped path is untouched. */
  function updateQueueSurfaces(queued: QueuedPromptsView): void {
    const ids = new Set(queued.items.map((item) => item.id));
    if (queueState.expandedQueueId !== null && !ids.has(queueState.expandedQueueId)) queueState.expandedQueueId = null;
    if (queueState.queueShowPendingId !== null && !ids.has(queueState.queueShowPendingId)) queueState.queueShowPendingId = null;
    if (queueState.queueFullText !== null && !ids.has(queueState.queueFullText.id)) queueState.queueFullText = null;
    if (queueState.expandedQueueId === null && queueState.queueFullText !== null) queueState.queueFullText = null;
    renderQueueSurfaces(queued, stateOf().sharedQueue ? "shared" : "shipped");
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
      button.setAttribute("aria-busy", "true");
      button.setAttribute("aria-disabled", "true");
      if (document.activeElement === button) queueState.queueFocusPending = { kind: "remove", id, index };
      intents.queueRemove(id);
    });
  }

  /** Re-render list-only changes (expansion/pending) from the last push. */
  function rerenderQueue(): void {
    renderQueueSurfaces(stateOf().queued, stateOf().sharedQueue ? "shared" : "shipped");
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

  /** One renderer for both queue styles. `shared` is the browser capability (host-authoritative
   * queue: shared aria copy, live-aware controls, focus follow); `shipped` is the native mount. */
  function renderQueueSurfaces(queued: QueuedPromptsView, queueStyle: QueueStyle): void {
    const shared = queueStyle === "shared";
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

    if (shared) {
      queueLive.setAttribute("role", "status");
      queueLive.setAttribute("aria-atomic", "true");
    }

    const live = shared ? queueActionsLive() : true;
    const removeButtons: HTMLButtonElement[] = [];
    const showButtons: HTMLButtonElement[] = [];
    queueStrip.textContent = "";
    if (queueState.expandedQueueId !== null) queueStrip.dataset.expanded = "true";
    else delete queueStrip.dataset.expanded;
    if (shared) {
      queueStrip.setAttribute("role", "group");
      queueStrip.setAttribute("aria-label", SHARED_QUEUED_STRIP_LABEL);
    }
    if (queued.items.length > 0) {
      queueStrip.removeAttribute("hidden");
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
        if (shared) {
          if (ariaLabel !== undefined) button.setAttribute("aria-label", ariaLabel);
          if (!live) button.setAttribute("aria-disabled", "true");
          button.addEventListener("click", () => {
            if (isDisposed() || !queueActionsLive()) return;
            button.setAttribute("aria-busy", "true");
            button.setAttribute("aria-disabled", "true");
            if (document.activeElement === button) queueState.queueFocusPending = { kind: "header" };
            emit();
          });
        } else {
          button.addEventListener("click", () => {
            if (isDisposed()) return;
            if (document.activeElement === button) queueState.queueFocusPending = { kind: "header" };
            emit();
          });
        }
        return button;
      };
      const hasNext = queued.items.some((item) => item.state === "next");
      // A paused store with any queued or next row offers Send queued/Discard;
      // next rows alone never show Clear all.
      if (paused && (n > 0 || hasNext)) {
        head.append(
          title,
          headerAction("queue-resume", QUEUED_SEND, () => intents.queueResume()),
          headerAction("queue-discard", QUEUED_DISCARD, () => intents.queueClear(true)),
        );
      } else if (!paused && n > 0) {
        head.append(title, headerAction("queue-clear", QUEUED_CLEAR_ALL, () => intents.queueClear(false), shared ? SHARED_QUEUED_CLEAR_LABEL : undefined));
      } else {
        head.append(title);
      }
      queueStrip.appendChild(head);
      let position = 0;
      let nextPosition = 0;
      const total = queued.items.length;
      const nextTotal = queued.items.filter((item) => item.state === "next").length;
      queued.items.forEach((item, index) => {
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
        if (item.attachments > 0) {
          const files = h("span", "queue-files");
          files.textContent = queuedFilesSuffix(item.attachments);
          row.appendChild(files);
        }
        const isNext = item.state === "next";
        const handoff = item.state === "delivering" || item.state === "sent";
        if (handoff || isNext) {
          // A fact, not a delivery claim.
          // V9 (D6a): a v2 delivery keeps its row until the agent inserts it;
          // `sent` is the v2 request awaiting insertion; the agent
          // may still hold it, so its cancel is advertised per row.
          row.dataset.state = item.state!;
          const stateText = h("span", "queue-item-state");
          stateText.textContent = isNext
            ? NEXT_ROW_LABEL
            : item.state === "sent" ? QUEUE_SENT_WAITING_LABEL : SHARED_SENDING_NOW;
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
        } else if (shared && !live) {
          show.setAttribute("aria-disabled", "true");
        }
        if (shared) {
          show.addEventListener("click", () => {
            if (isDisposed() || !queueActionsLive()) return;
            toggleQueueShow(item, index);
          });
        } else {
          show.addEventListener("click", () => { if (!isDisposed()) toggleQueueShow(item, index); });
        }
        row.appendChild(show);
        showButtons.push(show);

        const appendRemove = (): void => {
          if (handoff && item.state !== undefined) {
            if (item.cancelable !== true) return;
            const cancel = h("button", "queue-remove") as HTMLButtonElement;
            cancel.type = "button";
            cancel.textContent = "×";
            cancel.setAttribute("aria-label", queuedCancelLabel(item.state === "sent" ? "sent" : "delivering", index + 1));
            if (shared) {
              if (!live) cancel.setAttribute("aria-disabled", "true");
              const cancelIndex = removeButtons.length;
              bindQueueRemove(cancel, cancelIndex, item.id);
              row.appendChild(cancel);
              removeButtons.push(cancel);
            } else {
              cancel.addEventListener("click", () => { if (!isDisposed()) intents.queueRemove(item.id); });
              row.appendChild(cancel);
              removeButtons.push(cancel);
            }
            return;
          }
          const remove = h("button", "queue-remove") as HTMLButtonElement;
          remove.type = "button";
          remove.textContent = "×";
          remove.setAttribute("aria-label", isNext ? nextRemoveLabel(nextPosition, nextTotal) : queuedRemoveLabel(position, n));
          if (shared) {
            // `removeButtons` follows DOM order across waiting and cancel controls;
            // `position` numbers only waiting rows.
            const removeIndex = removeButtons.length;
            if (!live) remove.setAttribute("aria-disabled", "true");
            bindQueueRemove(remove, removeIndex, item.id);
            row.appendChild(remove);
            removeButtons.push(remove);
          } else {
            remove.addEventListener("click", () => { if (!isDisposed()) intents.queueRemove(item.id); });
            row.appendChild(remove);
            removeButtons.push(remove);
          }
        };
        appendRemove();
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
    } else {
      queueStrip.setAttribute("hidden", "");
    }

    if (shared) {
      // One sentence per LIVE delta, never from a count
      // comparison; a snapshot/tail frame only resets the baseline.
      if (queued.live === true && queued.lastDelta !== undefined) {
        queueLive.textContent = sharedQueueAnnouncement(queued.lastDelta, n, queueState.lastQueued);
      }
      resolveQueueFocus(queued, removeButtons, showButtons);
      return;
    }
    resolveQueueFocus(queued, removeButtons, showButtons);
    // Live region: membership changes announced from snapshot deltas only.
    if (queueState.lastQueued !== null) {
      const prev = queueState.lastQueued;
      if (queued.lastDelta === "next-removed") {
        queueLive.textContent = NEXT_ROW_REMOVED_SENTENCE;
      } else if (queued.lastDelta === "discarded") {
        queueLive.textContent = discardedAnnouncement(prev);
      } else if (queued.paused === true && prev.paused !== true) {
        queueLive.textContent = `Queue paused. ${n} queued.`;
      } else if (queued.paused !== true && prev.paused === true && queued.lastDelta === "resumed") {
        queueLive.textContent = `Sending the queue. ${n} queued.`;
      } else if (queued.lastDelta === "cleared" && prev.count > 0) {
        queueLive.textContent = clearedQueuedSentence(prev.count);
      } else if (n > prev.count) {
        queueLive.textContent = `Queued message ${n}.`;
      } else if (n < prev.count) {
        // The host names the cause (delivery vs remove/clear)
        // — a 1→0 delivery is indistinguishable from a removal via the delta
        // alone. The head heuristic stays only as a fallback for pushes that
        // predate the lastDelta field.
        const headDeliveredFallback =
          prev.count - n === 1 &&
          prev.items.length > 0 &&
          n > 0 &&
          prev.items.slice(1).every((it, k) => queued.items[k]?.id === it.id);
        const delivered = queued.lastDelta === "delivered" ||
          (queued.lastDelta === undefined && headDeliveredFallback);
        queueLive.textContent = delivered
          ? QUEUED_SENT_ANNOUNCEMENT
          : `Removed queued message. ${n} queued.`;
      }
    }
  }

  function dispose(): void {
    queueState.expandedQueueId = null;
    queueState.queueFullText = null;
    queueState.queueShowPendingId = null;
  }

  return { update: updateQueueSurfaces, queuedTextResult, dispose };
}
