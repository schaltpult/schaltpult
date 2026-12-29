// Pure acknowledgment predicate for the standalone browser. No DOM, no
// storage, no transport — the shell measures and this module decides.

import type { ConnectionState } from "./reconnect.js";
import { chatChildKey } from "../util/chatChildKey.js";

export type ChatDisplay = "live" | "empty" | "launcher" | "consent" | "stopped" | "loading";

export type Rect = { left: number; top: number; width: number; height: number };

export type AckInputs = {
  documentVisible: boolean;
  display: ChatDisplay;
  drawerOpen: boolean;
  scrimOpen: boolean;
  visibleRatio: number;
  chatId: string | undefined;
  /** The child this page displays, absent on the root. */
  childId?: string;
  connection: ConnectionState;
};

const isFiniteRect = (rect: Rect): boolean =>
  Number.isFinite(rect.left) &&
  Number.isFinite(rect.top) &&
  Number.isFinite(rect.width) &&
  Number.isFinite(rect.height);

/**
 * Intersection over the rendered area in CSS px. Non-finite or
 * zero-area geometry is never visible: it reports 0.
 */
export function visibleRatio(rect: Rect, viewport: Rect): number {
  if (!isFiniteRect(rect) || !isFiniteRect(viewport)) return 0;
  const area = rect.width * rect.height;
  if (area <= 0) return 0;
  const overlapWidth =
    Math.min(rect.left + rect.width, viewport.left + viewport.width) - Math.max(rect.left, viewport.left);
  const overlapHeight =
    Math.min(rect.top + rect.height, viewport.top + viewport.height) - Math.max(rect.top, viewport.top);
  if (overlapWidth <= 0 || overlapHeight <= 0) return 0;
  return Math.min(1, (overlapWidth * overlapHeight) / area);
}

/**
 * The locked predicate: visible document, live chat display,
 * no drawer or scrim, at least half the region on screen, a selected chat and
 * a live connection (non-live acknowledges nothing).
 */
export function eligible(inputs: AckInputs): boolean {
  return (
    inputs.chatId !== undefined &&
    inputs.connection === "live" &&
    inputs.documentVisible &&
    inputs.display === "live" &&
    !inputs.drawerOpen &&
    !inputs.scrimOpen &&
    Number.isFinite(inputs.visibleRatio) &&
    inputs.visibleRatio >= 0.5
  );
}

export type Ack = { chatId: string; revision: number; childId?: string };

export type AckGate = {
  observe(inputs: AckInputs): void;
  interacted(): void;
  /** The revision the renderer installed, scoped to the child
   * this gate was observed on (absent = the root). */
  rendered(chatId: string, revision: number, childId?: string): void;
  state(): "closed" | "open";
  /** Highest revision posted for a (chat, child) pair; -1 when none. */
  postedFloor(chatId: string, childId: string | undefined): number;
};

export function createAckGate(post: (ack: Ack) => void): AckGate {
  let open = false;
  let current: AckInputs | undefined;
  let currentChatId: string | undefined;
  let currentChildId: string | undefined;
  let lastRendered: number | undefined;
  // One floor per (chat, child) pair; two children never share
  // a floor and a child floor never blocks the root's.
  const lastPosted = new Map<string, number>();

  const postLatest = (): void => {
    if (!open || currentChatId === undefined || lastRendered === undefined) return;
    const key = chatChildKey(currentChatId, currentChildId);
    const posted = lastPosted.get(key);
    if (posted !== undefined && lastRendered <= posted) return;
    lastPosted.set(key, lastRendered);
    post({
      chatId: currentChatId,
      revision: lastRendered,
      ...(currentChildId !== undefined ? { childId: currentChildId } : {}),
    });
  };

  return {
    observe(inputs) {
      current = inputs;
      if (!eligible(inputs)) open = false;
      if (inputs.chatId !== currentChatId || inputs.childId !== currentChildId) {
        currentChatId = inputs.chatId;
        currentChildId = inputs.childId;
        lastRendered = undefined;
        open = false;
      }
    },
    interacted() {
      if (current === undefined || !eligible(current)) return;
      open = true;
      postLatest();
    },
    rendered(chatId, revision, childId) {
      if (chatId !== currentChatId || childId !== currentChildId) return;
      lastRendered = revision;
      postLatest();
    },
    state() {
      return open ? "open" : "closed";
    },
    postedFloor(chatId, childId) {
      return lastPosted.get(chatChildKey(chatId, childId)) ?? -1;
    },
  };
}
