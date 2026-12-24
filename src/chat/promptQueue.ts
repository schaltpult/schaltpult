// Pure host-owned FIFO prompt queue — chat-lifetime state
// consumed by the chat aggregate (imageIngress.ts purity precedent). The
// queue itself has NO delivery knowledge; the aggregate owns the settle-hook,
// the delivery gate, and hold-vs-fail-drop classification.

import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import type { QueuedPromptDelta, QueuedPromptView, ScheduledHold } from "../wire/protocol.js";

/** Bounded preview (280 chars, full text host-only). */
const QUEUED_PREVIEW_CAP = 280;
/** The same DRAFT_CAP the composer and the chat/send
 * validator enforce — truncation at queue accept is host-side defense in
 * depth (the validated intent is already capped, the aggregate API is the
 * choke point for any future enqueue site). */
const QUEUED_TEXT_CAP = 100_000;

export type QueuedPromptSettlement = "sent" | "failed" | "uncertain" | "dropped";

export type QueuedPromptSettled = (
  outcome: QueuedPromptSettlement,
  detail?: { reason?: string; failureKind?: string },
) => void;

export type QueuedPromptItem = {
  /** Host-minted id — the only identity the webview echoes back. */
  id: string;
  /** Immutable acceptance owner (51-NORMATIVE §Disposition
   * 2) — host-side only, never crosses the wire. */
  actionId?: string;
  /** v2 (D6c): the submission's idempotency key — host-side only. v1 items
   * never carry one. */
  idempotencyKey?: string;
  text: string;
  attachments: readonly AttachmentDraft[];
  /** Host-only settlement observer (retried next row); never wire data. */
  onSettled?: QueuedPromptSettled;
  /** V9 Retry: the duplicate-key acceptance may start no work. */
  settleAfterAcceptance?: true;
  /** Attachments that did not survive a restart; the text did. */
  missingAttachments?: number;
  /** A scheduled row: when to send it (epoch ms), and why the host does not. */
  sendAt?: number;
  held?: ScheduledHold;
};

/** The text of a message that was not handed to an agent yet, as it is saved. */
export type UnsentRow = {
  text: string;
  /** How many attachments it had; their content is never saved. */
  missing?: number;
  /** A scheduled row's time. */
  sendAt?: number;
};

export type QueuedPromptProjection = {
  count: number;
  items: QueuedPromptView[];
  lastDelta?: QueuedPromptDelta;
  paused?: true;
};

/** Ids of queued FIFO rows still waiting (`state === undefined`). */
export function queuedPromptIds(
  items: readonly Pick<QueuedPromptView, "id" | "state">[],
): string[] {
  return items.filter((item) => item.state === undefined).map((item) => item.id);
}

/** Ids of send-now next rows (`state === "next"`). */
export function nextPromptIds(
  items: readonly Pick<QueuedPromptView, "id" | "state">[],
): string[] {
  return items.filter((item) => item.state === "next").map((item) => item.id);
}

/** Ids of rows that wait for a time of their own (`state === "scheduled"`). */
function scheduledPromptIds(
  items: readonly Pick<QueuedPromptView, "id" | "state">[],
): string[] {
  return items.filter((item) => item.state === "scheduled").map((item) => item.id);
}

/** Ids of the waiting rows that closing the chat discards, next rows aside. */
export function waitingPromptIds(items: readonly Pick<QueuedPromptView, "id" | "state">[]): string[] {
  return [...queuedPromptIds(items), ...scheduledPromptIds(items)];
}

function excerptOf(text: string): { preview: string; truncated: boolean } {
  if (text.length <= QUEUED_PREVIEW_CAP) return { preview: text, truncated: false };
  let end = QUEUED_PREVIEW_CAP;
  // Do not split a UTF-16 surrogate pair at the cap.
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return { preview: text.slice(0, end), truncated: true };
}

/** Unbounded FIFO — no cap, no silent drop (locked CONTEXT decision); any
 * future bound must be a visible-notice rejection, never a drop. */
export function createPromptQueue(nextId: () => string) {
  /** Queued FIFO rows (`state === undefined`). */
  let items: QueuedPromptItem[] = [];
  /** Send-now rows waiting for the in-flight request (`state: "next"`). */
  let nextItems: QueuedPromptItem[] = [];
  /** Rows with a time of their own, earliest first. They are not part of the
   * queue: they block nothing, and neither pause nor clear touches them. */
  let scheduled: QueuedPromptItem[] = [];
  let lastDelta: QueuedPromptDelta | undefined;
  let pausedFlag = false;

  const waitingLength = (): number => items.length + nextItems.length;
  function endPauseIfEmpty(): void {
    if (waitingLength() === 0) pausedFlag = false;
  }
  function setScheduled(next: QueuedPromptItem[]): void {
    // A stable sort: equal times keep the order in which they were made.
    scheduled = next.sort((a, b) => a.sendAt! - b.sendAt!);
  }
  function viewOf(item: QueuedPromptItem, state?: QueuedPromptView["state"], cancelable = false): QueuedPromptView {
    return {
      id: item.id,
      ...excerptOf(item.text),
      attachments: item.attachments.length,
      ...(state !== undefined ? { state } : {}),
      ...(state === "delivering" || state === "sent" ? (cancelable ? { cancelable: true as const } : {}) : {}),
      ...(item.missingAttachments !== undefined ? { missingAttachments: item.missingAttachments } : {}),
      ...(state === "scheduled" ? { sendAt: item.sendAt!, ...(item.held !== undefined ? { held: item.held } : {}) } : {}),
    };
  }

  function projection(
    delivering?: QueuedPromptItem,
    state: "delivering" | "sent" = "delivering",
    heldCancel = false,
  ): QueuedPromptProjection {
    const items_: QueuedPromptView[] = [];
    if (delivering !== undefined) items_.push(viewOf(delivering, state, heldCancel));
    for (const item of nextItems) items_.push(viewOf(item, "next"));
    for (const item of items) items_.push(viewOf(item));
    for (const item of scheduled) items_.push(viewOf(item, "scheduled"));
    return {
      count: items.length,
      items: items_,
      lastDelta,
      ...(pausedFlag ? { paused: true as const } : {}),
    };
  }

  function removeEntry(id: string): { item: QueuedPromptItem; kind: "queued" | "next" | "scheduled" } | undefined {
    const queuedIndex = items.findIndex((i) => i.id === id);
    if (queuedIndex >= 0) {
      const item = items[queuedIndex]!;
      items = items.filter((_, index) => index !== queuedIndex);
      lastDelta = "removed";
      endPauseIfEmpty();
      return { item, kind: "queued" };
    }
    const nextIndex = nextItems.findIndex((i) => i.id === id);
    if (nextIndex >= 0) {
      const item = nextItems[nextIndex]!;
      nextItems = nextItems.filter((_, index) => index !== nextIndex);
      lastDelta = "next-removed";
      endPauseIfEmpty();
      return { item, kind: "next" };
    }
    const waiting = takeScheduled(id);
    if (waiting === undefined) return undefined;
    lastDelta = "schedule-removed";
    return { item: waiting, kind: "scheduled" };
  }

  /** Out of the scheduled rows, as an ordinary row without a time. */
  function takeScheduled(id: string): QueuedPromptItem | undefined {
    const found = scheduled.find((item) => item.id === id);
    if (found === undefined) return undefined;
    scheduled = scheduled.filter((item) => item !== found);
    const { sendAt: _sendAt, held: _held, ...item } = found;
    return item;
  }

  function capText(text: string): string {
    return text.length > QUEUED_TEXT_CAP ? text.slice(0, QUEUED_TEXT_CAP) : text;
  }

  function buildItem(
    text: string,
    attachments: readonly AttachmentDraft[],
    actionId?: string,
    idempotencyKey?: string,
  ): QueuedPromptItem {
    return {
      id: nextId(),
      // An owner-less item carries no property at all — absent stays explicit.
      ...(actionId !== undefined ? { actionId } : {}),
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      text: capText(text),
      attachments: [...attachments],
    };
  }

  return {
    enqueue(
      text: string,
      attachments: readonly AttachmentDraft[],
      actionId?: string,
      idempotencyKey?: string,
    ): QueuedPromptItem {
      if (waitingLength() === 0) pausedFlag = false;
      const item = buildItem(text, attachments, actionId, idempotencyKey);
      items = [...items, item];
      lastDelta = "enqueued";
      return item;
    },
    /** Send-now waiting for the in-flight request; never a queue membership announcement. */
    enqueueNext(
      text: string,
      attachments: readonly AttachmentDraft[],
      actionId?: string,
      idempotencyKey?: string,
      onSettled?: QueuedPromptSettled,
      settleAfterAcceptance?: true,
    ): QueuedPromptItem {
      if (waitingLength() === 0) pausedFlag = false;
      const item: QueuedPromptItem = {
        ...buildItem(text, attachments, actionId, idempotencyKey),
        ...(onSettled !== undefined ? { onSettled } : {}),
        ...(settleAfterAcceptance === true ? { settleAfterAcceptance: true as const } : {}),
      };
      nextItems = [...nextItems, item];
      lastDelta = undefined;
      return item;
    },
    /** A row that is sent at its own time. */
    schedule(
      text: string,
      attachments: readonly AttachmentDraft[],
      sendAt: number,
      actionId?: string,
      idempotencyKey?: string,
    ): QueuedPromptItem {
      const item = { ...buildItem(text, attachments, actionId, idempotencyKey), sendAt };
      setScheduled([...scheduled, item]);
      lastDelta = "scheduled";
      return item;
    },
    /** Rows of an earlier run: the queue comes back paused, scheduled rows held. */
    restore(rows: readonly (UnsentRow & { actionId?: string; idempotencyKey?: string })[]): void {
      for (const row of rows) {
        const item: QueuedPromptItem = {
          ...buildItem(row.text, [], row.actionId, row.idempotencyKey),
          ...(row.missing !== undefined ? { missingAttachments: row.missing } : {}),
        };
        if (row.sendAt === undefined) {
          items = [...items, item];
          pausedFlag = true;
        } else {
          setScheduled([...scheduled, { ...item, sendAt: row.sendAt, held: "restart" }]);
        }
      }
      lastDelta = undefined;
    },
    /** New text or a new time for a scheduled row; a new time ends a hold. */
    updateScheduled(id: string, change: { text?: string; sendAt?: number }): QueuedPromptItem | undefined {
      const found = scheduled.find((item) => item.id === id);
      if (found === undefined) return undefined;
      const { held, ...rest } = found;
      const next: QueuedPromptItem = {
        ...rest,
        ...(change.text !== undefined ? { text: capText(change.text) } : {}),
        ...(change.sendAt !== undefined ? { sendAt: change.sendAt } : held !== undefined ? { held } : {}),
      };
      setScheduled(scheduled.map((item) => (item === found ? next : item)));
      lastDelta = "schedule-changed";
      return next;
    },
    /** The time passed too long ago: the user decides. */
    holdLate(id: string): void {
      setScheduled(scheduled.map((item) => (item.id === id ? { ...item, held: "late" as const } : item)));
      lastDelta = "schedule-late";
    },
    takeScheduled,
    /** An existing row becomes an ordinary queued row, at the end. */
    append(item: QueuedPromptItem): void {
      if (waitingLength() === 0) pausedFlag = false;
      items = [...items, item];
      lastDelta = "enqueued";
    },
    /** An existing row becomes a send-now row, at the end. */
    appendNext(item: QueuedPromptItem): void {
      if (waitingLength() === 0) pausedFlag = false;
      nextItems = [...nextItems, item];
      lastDelta = undefined;
    },
    /** A teardown takes the scheduled rows too. */
    discardScheduled(): readonly QueuedPromptItem[] {
      const dropped = scheduled;
      scheduled = [];
      return dropped;
    },
    scheduledItems(): readonly QueuedPromptItem[] {
      return scheduled;
    },
    /** Pure lookup by host id — never changes queue state. */
    find(id: string): QueuedPromptItem | undefined {
      return items.find((i) => i.id === id) ?? nextItems.find((i) => i.id === id) ?? scheduled.find((i) => i.id === id);
    },
    /** Remove one queued or next row by host id; false = unknown id. */
    remove(id: string): boolean {
      return removeEntry(id) !== undefined;
    },
    removeEntry,
    /** Clear queued FIFO rows only (Clear all); next rows stay. */
    clear(): number {
      const n = items.length;
      if (n > 0) {
        items = [];
        lastDelta = "cleared";
      }
      endPauseIfEmpty();
      return n;
    },
    /** Discard: clear queued and next rows together. */
    discardAll(): { queued: number; next: number } {
      const queued = items.length;
      const next = nextItems.length;
      if (queued > 0 || next > 0) {
        items = [];
        nextItems = [];
        lastDelta = next > 0 ? "discarded" : "cleared";
        pausedFlag = false;
      }
      return { queued, next };
    },
    /** Dequeue exactly one head queued item (one per settle — locked cadence). */
    shift(): QueuedPromptItem | undefined {
      if (items.length === 0) return undefined;
      const [head, ...rest] = items;
      items = rest;
      lastDelta = "delivered";
      endPauseIfEmpty();
      return head;
    },
    /** Dequeue the head next row (sent as soon as the operation slot frees). */
    shiftNext(): QueuedPromptItem | undefined {
      if (nextItems.length === 0) return undefined;
      const [head, ...rest] = nextItems;
      nextItems = rest;
      lastDelta = undefined;
      endPauseIfEmpty();
      return head;
    },
    /** Re-insert a held queued item at the head (hold classification, never a drop). */
    unshift(item: QueuedPromptItem): void {
      items = [item, ...items];
      lastDelta = undefined; // a hold is not a membership change
    },
    /** Re-insert a held next row at the head of the next rows. */
    unshiftNext(item: QueuedPromptItem): void {
      nextItems = [item, ...nextItems];
      lastDelta = undefined;
    },
    /** A delivery settled `failed`/`uncertain` — a host cause
     * for the notice, never a membership change. */
    noteSettled(outcome: "failed" | "uncertain"): void {
      lastDelta = outcome;
    },
    /** A held-prompt cancel settles like a removal: one silent drop. */
    noteRemoved(): void {
      lastDelta = "removed";
    },
    /** Pause the non-empty store (queued or next) until an explicit resume or it empties. */
    pause(): boolean {
      if (pausedFlag || waitingLength() === 0) return false;
      pausedFlag = true;
      lastDelta = "paused";
      return true;
    },
    /** Clear the pause; false when already unpaused. */
    resume(): boolean {
      if (!pausedFlag) return false;
      pausedFlag = false;
      lastDelta = "resumed";
      return true;
    },
    paused(): boolean {
      return pausedFlag;
    },
    length(): number {
      return items.length;
    },
    waitingLength,
    /** The queued FIFO items, in FIFO order. */
    items(): readonly QueuedPromptItem[] {
      return items;
    },
    /** The send-now next rows, in submission order. */
    nextItems(): readonly QueuedPromptItem[] {
      return nextItems;
    },
    projection,
  };
}
