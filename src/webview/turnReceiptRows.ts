// The receipt lines between the transcript's rows. They are direct children of
// the timeline without an item id, like the first-unseen marker.

import type { TurnReceipt } from "../presentation/turnReceipt.js";
import { h } from "./dom.js";

export const TURN_RECEIPT_CLASS = "turn-receipt";

export type TurnReceiptRows = {
  /** Show exactly these; `before` answers what a receipt precedes, null for the
   * end. True when a line came, went or moved: runs of rows can differ now. */
  sync(receipts: readonly TurnReceipt[], before: (receipt: TurnReceipt) => HTMLElement | null): boolean;
};

export function createTurnReceiptRows(timeline: HTMLElement, moved: (neighbour: Element | null) => void): TurnReceiptRows {
  const shown = new Map<string, { el: HTMLElement; text: string }>();

  function build(text: string): HTMLElement {
    const el = h("div", TURN_RECEIPT_CLASS);
    el.dataset.role = "turn-receipt";
    el.textContent = text;
    return el;
  }

  function take(el: HTMLElement): void {
    const { previousElementSibling: previous, nextElementSibling: next } = el;
    el.remove();
    moved(previous);
    moved(next);
  }

  return {
    sync(receipts, before) {
      let changed = false;
      const wanted = new Set(receipts.map(receipt => receipt.rowId));
      for (const [id, { el }] of shown) {
        if (wanted.has(id)) continue;
        take(el);
        shown.delete(id);
        changed = true;
      }
      for (const receipt of receipts) {
        const { text } = receipt;
        let entry = shown.get(receipt.rowId);
        if (entry === undefined || entry.text !== text) {
          const el = build(text);
          entry?.el.replaceWith(el);
          entry = { el, text };
          shown.set(receipt.rowId, entry);
        }
        const { el } = entry;
        const ref = before(receipt);
        if (el.parentElement === timeline && (el.nextElementSibling ?? null) === ref) continue;
        if (el.parentElement === timeline) take(el);
        timeline.insertBefore(el, ref);
        moved(el);
        changed = true;
      }
      return changed;
    },
  };
}
