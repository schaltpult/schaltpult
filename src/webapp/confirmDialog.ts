// A question with two answers, over the page.

import { isImeComposing } from "../webview/ime.js";
import { createModal } from "./modal.js";

type ConfirmCopy = { readonly title: string; readonly paragraphs: readonly string[]; readonly confirm: string };

/** Resolves true only for the confirming button; Escape and a click beside the
 * dialog are "no". The focus goes back to where it was. */
export function confirmDialog(copy: ConfirmCopy): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false;
    let cancel: HTMLButtonElement;
    let confirm: HTMLButtonElement;
    const modal = createModal({
      role: "alertdialog",
      backdropClassName: "reset-backdrop",
      backdropRole: "confirm-dialog",
      dialogClassName: "reset-dialog",
      labelledBy: "confirm-heading",
      describedBy: "confirm-body",
      onRequestClose: () => answer(false),
      tabStops: () => [cancel, confirm],
    });
    const dialog = modal.dialog;
    const answer = (yes: boolean): void => {
      if (settled) return;
      settled = true;
      modal.close(true);
      resolve(yes);
    };
    const heading = document.createElement("h2");
    heading.id = "confirm-heading";
    heading.textContent = copy.title;
    const body = document.createElement("div");
    body.id = "confirm-body";
    body.append(...copy.paragraphs.map(text => {
      const paragraph = document.createElement("p");
      paragraph.textContent = text;
      return paragraph;
    }));
    const actions = document.createElement("div");
    actions.className = "reset-actions";
    cancel = document.createElement("button");
    cancel.type = "button";
    cancel.dataset.role = "confirm-cancel";
    cancel.textContent = "Cancel";
    confirm = document.createElement("button");
    confirm.type = "button";
    confirm.className = "reset-confirm";
    confirm.dataset.role = "confirm-accept";
    confirm.textContent = copy.confirm;
    actions.append(cancel, confirm);
    dialog.append(heading, body, actions);
    cancel.addEventListener("click", () => answer(false));
    confirm.addEventListener("click", () => answer(true));
    modal.element.addEventListener("keydown", event => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        answer(false);
      }
    });
    modal.open();
    cancel.focus();
  });
}
