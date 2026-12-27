// A question with two answers, over the page.

import { isImeComposing } from "../webview/ime.js";

export type ConfirmCopy = { readonly title: string; readonly paragraphs: readonly string[]; readonly confirm: string };

/** Resolves true only for the confirming button; Escape and a click beside the
 * dialog are "no". The focus goes back to where it was. */
export function confirmDialog(copy: ConfirmCopy): Promise<boolean> {
  return new Promise(resolve => {
    const invoker = document.activeElement as HTMLElement | null;
    const backdrop = document.createElement("div");
    backdrop.className = "reset-backdrop";
    backdrop.dataset.role = "confirm-dialog";
    const dialog = document.createElement("div");
    dialog.className = "reset-dialog";
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "confirm-heading");
    dialog.setAttribute("aria-describedby", "confirm-body");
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
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.dataset.role = "confirm-cancel";
    cancel.textContent = "Cancel";
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.className = "reset-confirm";
    confirm.dataset.role = "confirm-accept";
    confirm.textContent = copy.confirm;
    actions.append(cancel, confirm);
    dialog.append(heading, body, actions);
    backdrop.append(dialog);
    const answer = (yes: boolean): void => {
      backdrop.remove();
      invoker?.focus();
      resolve(yes);
    };
    cancel.addEventListener("click", () => answer(false));
    confirm.addEventListener("click", () => answer(true));
    backdrop.addEventListener("click", event => { if (event.target === backdrop) answer(false); });
    backdrop.addEventListener("keydown", event => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        answer(false);
      } else if (event.key === "Tab") {
        // The page behind it is not reachable while the question is open.
        event.preventDefault();
        (document.activeElement === cancel ? confirm : cancel).focus();
      }
    });
    document.body.append(backdrop);
    cancel.focus();
  });
}
