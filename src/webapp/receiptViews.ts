// The delivery-uncertain notice. Presence and a
// count only — never the text, a draft, a form value or an action id.
// The notice is not a live region and carries no control.
//
// The tab-private rejected-work slot. One row per
// rejected submission, labelled by the conversation title and an ordinal; the
// action id lives in a private closure, never in the DOM.
import { messageText } from "../messages/catalog.js";

/** UI-SPEC §13 #12/#13: the exact sentence for a count; empty means no notice. */
function deliverySentence(count: number): string {
  if (count <= 0) return "";
  return messageText("delivery.uncertain", { count });
}

/** UI-SPEC §10.3/§13 #15/#16: the one-line visible label. */
function rejectedLabel(title: string, sequence: number, count: number): string {
  return count > 1 ? `Not sent in ${title} (${sequence} of ${count}).` : `Not sent in ${title}.`;
}

/** UI-SPEC §10.3/§13 #18/#19: the target-bearing accessible name. */
function rejectedActionName(title: string, sequence: number, count: number): string {
  return count > 1
    ? `Restore unsent message ${sequence} of ${count} from ${title}`
    : `Restore unsent message from ${title}`;
}

/** One slot row. The action id is behavior, the title and ordinal are copy. */
export type RejectedRow = { chatId: string; actionId: string; title: string; sequence: number; count: number };

export type ReceiptViews = {
  /** 0 hides the notice with no placeholder and no reserved space. */
  renderDelivery(count: number): void;
  /** The whole slot, in acceptance order; ordinals and count are per chat. */
  renderRejected(rows: readonly RejectedRow[]): void;
  /** Back to a plain row after a refusal or a cancelled presentation. */
  clearRestoring(): void;
};

export type ReceiptViewsOptions = {
  deliveryNotice: HTMLElement;
  deliveryText: HTMLElement;
  rejectedWork: HTMLElement;
  rejectedList: HTMLElement;
  rejectedOverflow: HTMLElement;
  /** The only frame a Restore may produce (plus the present-first
   * activation the composition root owns). */
  onRestore(chatId: string, actionId: string): void;
};

/** Three 40px rows are visible before the list scrolls. */
const VISIBLE_REJECTED_ROWS = 3;

export function createReceiptViews(opts: ReceiptViewsOptions): ReceiptViews {
  /** The rows currently rendered, with their stable identity, in order. */
  let rendered: { key: string; item: HTMLElement; label: HTMLElement; button: HTMLButtonElement }[] = [];

  const rowKey = (chatId: string, actionId: string): string => `${chatId}\u0000${actionId}`;

  const patchRow = (row: RejectedRow, item: HTMLElement, label: HTMLElement, button: HTMLButtonElement): void => {
    label.textContent = rejectedLabel(row.title, row.sequence, row.count);
    label.title = row.title;
    button.setAttribute("aria-label", rejectedActionName(row.title, row.sequence, row.count));
    button.dataset.sequence = String(row.sequence);
    item.dataset.sequence = String(row.sequence);
    item.dataset.chatCount = String(row.count);
  };

  return {
    renderDelivery(count) {
      const shown = count > 0 ? count : 0;
      const text = deliverySentence(shown);
      if (opts.deliveryText.textContent !== text) opts.deliveryText.textContent = text;
      opts.deliveryNotice.dataset.count = String(shown);
      opts.deliveryNotice.hidden = shown === 0;
    },
    renderRejected(list) {
      const keys = list.map(row => rowKey(row.chatId, row.actionId));
      const sameOrder = keys.length === rendered.length && keys.every((key, index) => rendered[index]!.key === key);
      if (sameOrder) {
        // A rename or an ordinal change updates the existing nodes —
        // the row (and the focus on its Restore) is never re-created.
        list.forEach((row, index) => {
          const node = rendered[index]!;
          patchRow(row, node.item, node.label, node.button);
        });
      } else {
        rendered = [];
        opts.rejectedList.replaceChildren();
        for (const row of list) {
          const item = document.createElement("li");
          item.className = "rejected-work-row";
          item.dataset.chatId = row.chatId;
          const label = document.createElement("span");
          label.className = "rejected-work-label";
          const restore = document.createElement("button");
          restore.type = "button";
          restore.className = "rejected-work-restore";
          restore.dataset.chatId = row.chatId;
          restore.textContent = "Restore";
          restore.addEventListener("click", () => {
            // One activation per restore; a repeated click or Enter
            // while the row is busy would emit a second frame the host refuses.
            if (item.getAttribute("aria-busy") === "true") return;
            // §10.4 step 1: busy is presentation, never `disabled`; focus stays.
            item.setAttribute("aria-busy", "true");
            item.setAttribute("aria-disabled", "true");
            opts.onRestore(row.chatId, row.actionId);
          });
          patchRow(row, item, label, restore);
          item.append(label, restore);
          opts.rejectedList.append(item);
          rendered.push({ key: rowKey(row.chatId, row.actionId), item, label, button: restore });
        }
      }
      opts.rejectedWork.dataset.count = String(list.length);
      opts.rejectedWork.dataset.overflow = String(list.length > VISIBLE_REJECTED_ROWS);
      opts.rejectedOverflow.hidden = list.length <= VISIBLE_REJECTED_ROWS;
      opts.rejectedWork.hidden = list.length === 0;
    },
    clearRestoring() {
      for (const node of rendered) {
        node.item.removeAttribute("aria-busy");
        node.item.removeAttribute("aria-disabled");
      }
    },
  };
}
