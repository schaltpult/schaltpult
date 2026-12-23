// The three form sections of the chat body (delivery notice, rejected work,
// failed work) stay as forms; the bar lists each one with "Go to" while it is
// non-empty, under the section's own heading. The sections already publish their
// row count in `data-count`, so this reads the projection instead of hooking
// each view: one place, no second source of truth.

import { messageText } from "../messages/catalog.js";
import type { MessageAnchor, MessageCode } from "../messages/model.js";
import { SECTION_CARDS, SECTION_KEYS, statusMessage } from "../webview/legacyMessages.js";
import type { ShellController } from "./shell.js";
import type { ViewSessionState } from "../client/viewSessionState.js";
/** The catalog entry of each section's pointer: its heading, an info-level sticky pointer
 * that never keeps a newer status sentence (Sending…, a stop outcome) off the line. The
 * headings are the ones the sections already show (shell.ts builds the same strings). */
const SECTION_CODES = {
  delivery: "section.delivery",
  rejectedWork: "section.rejected-work",
  failedWork: "section.failed-work",
} as const satisfies Record<string, MessageCode>;

type SectionName = keyof typeof SECTION_CODES;

export type SectionMessages = {
  /** Re-read the sections and bring the bar's entries in line. */
  sync(): void;
  dispose(): void;
};

export function createSectionMessages(args: {
  shell: Pick<ShellController, "regions" | "messages">;
  
readonly session: Pick<ViewSessionState, "currentChatId">;}): SectionMessages {
  const { regions, messages } = args.shell;
  const sections: Record<SectionName, HTMLElement> = {
    delivery: regions.deliveryNotice,
    rejectedWork: regions.rejectedWork,
    failedWork: regions.failedWork,
  };
  /** The count and chat each entry was raised with: unchanged means no new entry. */
  const raised = new Map<SectionName, { count: number; chatId: string | undefined }>();

  function countOf(section: HTMLElement): number {
    if (section.hidden) return 0;
    const count = Number(section.dataset.count ?? "0");
    return Number.isFinite(count) && count > 0 ? count : 0;
  }

  function sync(): void {
    for (const name of Object.keys(sections) as SectionName[]) {
      const key = SECTION_KEYS[name];
      const count = countOf(sections[name]);
      const chatId = name === "rejectedWork" ? undefined : args.session.currentChatId;
      const before = raised.get(name);
      if (count === 0) {
        if (before !== undefined) messages.clear(key);
        raised.delete(name);
        continue;
      }
      if (before !== undefined && before.count === count && before.chatId === chatId) continue;
      raised.set(name, { count, chatId });
      const anchor: MessageAnchor = { kind: "card", cardId: SECTION_CARDS[name] };
      messages.set(statusMessage({
        key,
        code: SECTION_CODES[name],
        text: messageText(SECTION_CODES[name]),
        scope: chatId === undefined ? { kind: "app" } : { kind: "chat", chatId },
        anchor,
        count,
        // The section is the card; the entry is only a pointer to it.
        silent: true,
      }, Date.now()));
    }
  }

  const observer = typeof MutationObserver === "function" ? new MutationObserver(() => sync()) : undefined;
  for (const section of Object.values(sections)) {
    observer?.observe(section, { attributes: true, attributeFilter: ["hidden", "data-count"] });
  }
  sync();

  return {
    sync,
    dispose() {
      observer?.disconnect();
      for (const name of raised.keys()) messages.clear(SECTION_KEYS[name]);
      raised.clear();
    },
  };
}
