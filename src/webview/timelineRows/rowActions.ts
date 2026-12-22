// The actions of a message row: fork the chat there, or go back to before a prompt.
// Each shows only while the agent offers it for that row.

import { h } from "../dom.js";
import { icon, type IconName } from "../icons.js";
import type { Item, TimelineEnv } from "../timelineView.js";

const FORK_COPY = {
  edit: { label: "Edit in new chat", title: "Copy the conversation up to this message into a new chat, with this message ready to edit" },
  branch: { label: "Branch from here", title: "Copy the conversation up to and including this reply into a new chat" },
} as const;
const REWIND_COPY = {
  label: "Edit here",
  title: "Go back to this message in this chat: it and everything after it are removed",
  running: "Going back…",
  question: "Remove this message and everything after it? This can't be undone. Files changed since then stay as they are.",
  attachments: "Its attachments have to be added again.",
  confirm: "Remove and edit",
  cancel: "Cancel",
} as const;

type RowActionEnv = Pick<TimelineEnv, "chatId" | "emit">;

function actionButton(role: string, name: IconName, copy: { label: string; title: string }, onClick: () => void): HTMLButtonElement {
  const button = h("button", "row-action acp-btn") as HTMLButtonElement;
  button.setAttribute("type", "button");
  button.setAttribute("data-variant", "ghost");
  button.dataset.role = role;
  // Beside a prompt the label only shows on hover, so the name is explicit.
  button.setAttribute("aria-label", copy.label);
  const label = h("span", "row-action-label");
  label.textContent = copy.label;
  button.append(icon(name, 14), label);
  button.title = copy.title;
  button.addEventListener("click", onClick);
  return button;
}

/** The question before a rewind, in the row it is about. */
function rewindConfirmation(item: Item, onConfirm: () => void, onCancel: () => void): HTMLElement {
  const box = h("div", "row-rewind-confirm");
  box.dataset.role = "row-rewind-confirm";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", REWIND_COPY.label);
  const text = h("p", "row-rewind-text");
  const attachments = (item as { attachments?: unknown[] }).attachments;
  text.textContent = Array.isArray(attachments) && attachments.length > 0
    ? `${REWIND_COPY.question} ${REWIND_COPY.attachments}`
    : REWIND_COPY.question;
  const buttons = h("div", "row-rewind-buttons");
  const add = (label: string, variant: string | undefined, onClick: () => void): HTMLElement => {
    const button = h("button", "acp-btn");
    button.setAttribute("type", "button");
    if (variant !== undefined) button.setAttribute("data-variant", variant);
    button.textContent = label;
    button.addEventListener("click", onClick);
    buttons.appendChild(button);
    return button;
  };
  add(REWIND_COPY.confirm, "danger", onConfirm).dataset.role = "row-rewind-accept";
  add(REWIND_COPY.cancel, undefined, onCancel).dataset.role = "row-rewind-cancel";
  box.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key !== "Escape") return;
    event.stopPropagation();
    onCancel();
  });
  box.append(text, buttons);
  return box;
}

export function appendRowActions(row: HTMLElement, item: Item, env: RowActionEnv): void {
  const fork = item.forkAction === "edit" || item.forkAction === "branch" ? item.forkAction : undefined;
  const rewind = item.rewind === "offered" || item.rewind === "running" ? item.rewind : undefined;
  if (fork === undefined && rewind === undefined) return;
  const actions = h("div", "row-actions");
  if (rewind === "running") {
    actions.dataset.busy = "true";
    const status = h("span", "row-action-status");
    status.setAttribute("role", "status");
    status.textContent = REWIND_COPY.running;
    actions.appendChild(status);
    row.appendChild(actions);
    return;
  }
  if (rewind === "offered") {
    const button = actionButton("row-rewind", "file-pen", REWIND_COPY, () => {
      const box = rewindConfirmation(item, () => {
        box.remove();
        env.emit("chat/rewind", { chatId: env.chatId(), rowId: item.id });
      }, () => {
        box.remove();
        actions.hidden = false;
        button.focus();
      });
      actions.hidden = true;
      row.appendChild(box);
      box.querySelector<HTMLElement>("[data-role='row-rewind-cancel']")?.focus();
    });
    actions.appendChild(button);
  }
  if (fork !== undefined) {
    const button = actionButton("row-fork", "git-branch", FORK_COPY[fork], () =>
      env.emit("chat/fork", { chatId: env.chatId(), rowId: item.id }));
    button.dataset.action = fork;
    actions.appendChild(button);
  }
  row.appendChild(actions);
}
