// The "Back to last seen" link's rule: it remembers the first row that was
// unseen when the user came to a chat, says when the link is offered and where
// it leads. Each view supplies its geometry; nothing here is stored or sent.

import { COMMAND_COPY } from "./commandCopy.js";

export const BACK_TO_LAST_SEEN_LABEL = COMMAND_COPY["transcript.backToLastSeen"].label;

export type LastSeenPlace = {
  /** Viewport coordinates: 0 is the top of the viewport. */
  readonly top: number;
  readonly bottom: number;
  /** The new-text line sits directly above this shown row and scrolls with it. */
  readonly includeMarker: boolean;
};

export type LastSeenGeometry = {
  readonly viewportHeight: number;
  /** A row exists in the transcript, even while hidden or folded. */
  exists(id: string): boolean;
  /** The nearest shown row at or after `id`, as the new-text marker finds it. */
  shownFrom(id: string): string | undefined;
  /** The shown row's place in the viewport; absent without layout. */
  place(targetId: string): LastSeenPlace | undefined;
};

export type LastSeenLink = {
  readonly label: string;
  readonly targetId: string;
  readonly includeMarker: boolean;
};

export type BackToLastSeen = {
  /** The user came to a chat; its first unseen row is read from the next firstUnseen. */
  arrive(chatId: string): void;
  /** The first-unseen row changed. `away`: it arrived while the user was away.
   * A row remembered on arrival survives the marker being acknowledged. */
  firstUnseen(chatId: string, row: string | undefined, away: boolean): void;
  /** The user sent a message in this chat. */
  sent(chatId: string): void;
  /** The user left this chat. */
  leave(chatId: string): void;
  /** The row disappeared from the transcript; true when it was the remembered one. */
  removed(chatId: string, row: string): boolean;
  /** The user followed the link. */
  used(chatId: string): void;
  /** The remembered row for a chat, if any. */
  remembered(chatId: string): string | undefined;
  /** Decide whether the link is shown from the supplied geometry. */
  evaluate(chatId: string, geometry: LastSeenGeometry): LastSeenLink | undefined;
};

type Memory = { rowId: string; offered: boolean };

export function createBackToLastSeen(): BackToLastSeen {
  const memories = new Map<string, Memory>();
  const arrivals = new Set<string>();
  const forget = (chatId: string): void => { memories.delete(chatId); arrivals.delete(chatId); };

  return {
    arrive(chatId) {
      forget(chatId);
      arrivals.add(chatId);
    },
    firstUnseen(chatId, row, away) {
      if (row === undefined) {
        arrivals.delete(chatId);
        return;
      }
      if (arrivals.delete(chatId)) {
        memories.set(chatId, { rowId: row, offered: false });
        return;
      }
      if (!away || memories.get(chatId)?.rowId === row) return;
      memories.set(chatId, { rowId: row, offered: false });
    },
    sent(chatId) { forget(chatId); },
    leave(chatId) { forget(chatId); },
    removed(chatId, row) {
      if (memories.get(chatId)?.rowId !== row) return false;
      memories.delete(chatId);
      return true;
    },
    used(chatId) { forget(chatId); },
    remembered(chatId) { return memories.get(chatId)?.rowId; },
    evaluate(chatId, geometry) {
      const memory = memories.get(chatId);
      if (memory === undefined) return undefined;
      if (!geometry.exists(memory.rowId)) {
        memories.delete(chatId);
        return undefined;
      }
      if (!(geometry.viewportHeight > 0)) return undefined;
      const targetId = geometry.shownFrom(memory.rowId);
      if (targetId === undefined) return undefined;
      const place = geometry.place(targetId);
      if (place === undefined) return undefined;
      if (![place.top, place.bottom, geometry.viewportHeight].every(Number.isFinite)) return undefined;
      // The start of the place: a long row whose beginning is above the
      // viewport is still above, even when its tail is on screen.
      const inView = place.top >= 0 && place.top < geometry.viewportHeight;
      if (inView) {
        // The first view of the arrival may already show the place; only a
        // place that was offered above the view goes away when reached.
        if (memory.offered) memories.delete(chatId);
        return undefined;
      }
      if (place.top >= geometry.viewportHeight) return undefined; // below the view
      memory.offered = true;
      return { label: BACK_TO_LAST_SEEN_LABEL, targetId, includeMarker: place.includeMarker };
    },
  };
}
