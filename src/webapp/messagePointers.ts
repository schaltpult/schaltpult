// Pointers outside the message bar (proposal 3.5 item 3): a severity glyph on
// the Running rows of chats that have current messages. A pointer never shows
// the message, it only leads to it; the row's own activation still opens the chat.
//
// The project switcher's glyph is not built: a tab holds one project, so no
// other project's messages are known client-side.

import { SEVERITY_RANK } from "../messages/model.js";
import type { Severity, UserMessage } from "../messages/model.js";
import { icon, type IconName } from "../webview/icons.js";
import { isCurrentEntry } from "../presentation/messagePlacement.js";

const GLYPH: Record<Severity, IconName> = {
  error: "circle-x",
  warning: "triangle-alert",
  info: "circle-dot",
  success: "check",
};

const WORD: Record<Severity, string> = {
  error: "Error",
  warning: "Warning",
  info: "Information",
  success: "Success",
};

export type MessagePointers = {
  /** Re-project the glyphs from the bar's current messages onto the rows. */
  sync(): void;
  dispose(): void;
};

/** The chat a message belongs to, if any. */
function chatOf(message: UserMessage): string | undefined {
  if (message.scope.kind === "chat") return message.scope.chatId;
  if (message.scope.kind === "field") return message.scope.chatId;
  return undefined;
}

/** The most severe current message per chat. */
export function severityByChat(messages: readonly UserMessage[]): Map<string, Severity> {
  const worst = new Map<string, Severity>();
  for (const message of messages) {
    if (!isCurrentEntry(message)) continue;
    const chatId = chatOf(message);
    if (chatId === undefined) continue;
    const seen = worst.get(chatId);
    if (seen === undefined || SEVERITY_RANK[message.severity] > SEVERITY_RANK[seen]) worst.set(chatId, message.severity);
  }
  return worst;
}

export function createMessagePointers(args: {
  /** Current messages of the shell's bar. */
  messages(): readonly UserMessage[];
  /** The Running region's mount; its `[data-chat-id]` rows get the glyph. */
  rows: HTMLElement;
}): MessagePointers {
  let disposed = false;

  function sync(): void {
    if (disposed) return;
    const worst = severityByChat(args.messages());
    for (const row of Array.from(args.rows.querySelectorAll<HTMLElement>("[data-chat-id]"))) {
      const chatId = row.dataset.chatId ?? "";
      const severity = worst.get(chatId);
      const existing = (Array.from(row.children) as HTMLElement[]).find((child) => child.classList.contains("msg-pointer")) ?? null;
      if (severity === undefined) {
        existing?.remove();
        continue;
      }
      if (existing !== null && existing.dataset.severity === severity) continue;
      const pointer = existing ?? row.ownerDocument.createElement("span");
      pointer.className = "msg-pointer";
      pointer.dataset.severity = severity;
      pointer.setAttribute("role", "img");
      pointer.setAttribute("aria-label", `${WORD[severity]}: open the message list`);
      pointer.title = "This conversation has messages";
      pointer.replaceChildren(icon(GLYPH[severity], 14, row.ownerDocument));
      if (existing === null) row.append(pointer);
    }
  }

  // The rail re-renders its rows on every snapshot; an idempotent re-sync keeps
  // the glyph on whichever nodes are current without a hook in the component.
  const observer = typeof MutationObserver === "function" ? new MutationObserver(() => sync()) : undefined;
  observer?.observe(args.rows, { childList: true, subtree: true });

  return {
    sync,
    dispose() {
      disposed = true;
      observer?.disconnect();
    },
  };
}
