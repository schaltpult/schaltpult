// Cross-tab notices (messages refactor 4E). Another tab acted on a shared root:
// the acting tab raises one project-scoped transient through the project's
// center and the center's origin rule keeps it off that tab. Pure: no DOM, no
// vscode, no node.

import { raiseUnchecked } from "./boundary.js";
import type { MessageCenter, RaiseOptions } from "./messageCenter.js";
import type { MessageCode, UserMessage } from "./model.js";

export type TabNoticeKind = "created" | "renamed" | "answered" | "stopped";

export const TAB_NOTICE_CODES = {
  created: "tab.created",
  renamed: "tab.renamed",
  answered: "tab.answered",
  stopped: "tab.stopped",
} as const satisfies Record<TabNoticeKind, MessageCode>;

const TAB_NOTICE_KEY_PREFIX = "tab-notice:";

/** One entry per conversation: a newer notice for the same chat replaces it in place. */
export function tabNoticeKey(chatId: string): string {
  return `${TAB_NOTICE_KEY_PREFIX}${chatId}`;
}

/** The conversation an other-tab notice is about (the answered one moves focus off a removed control). */
export function tabNoticeChatId(key: string): string | undefined {
  return key.startsWith(TAB_NOTICE_KEY_PREFIX) ? key.slice(TAB_NOTICE_KEY_PREFIX.length) : undefined;
}

/** The keys of silent `tab.stopped` entries a host stop sentence retires: the
 * sentence speaks for the stop. */
export function retiredTabStoppedKeys(code: unknown, entries: readonly UserMessage[]): string[] {
  if (code !== "stop.conversation-stopped" && code !== "stop.successor" && code !== "stop.successor-launcher") return [];
  return entries
    .filter((entry) => entry.code === "tab.stopped" && entry.silent === true)
    .map((entry) => entry.key);
}

/** Raise one attributed notice for every tab of the project except the acting one. */
export function raiseTabNotice(
  center: Pick<MessageCenter, "raise">,
  projectId: string,
  notice: { kind: TabNoticeKind; chatId: string; originTabId: string; title: string },
): UserMessage | undefined {
  const opts: RaiseOptions = {
    key: tabNoticeKey(notice.chatId),
    originTabId: notice.originTabId,
    // A stopped row stays visible but silent: the successor sentence speaks for the stop.
    ...(notice.kind === "stopped" ? { silent: true } : {}),
  };
  return raiseUnchecked(
    center,
    TAB_NOTICE_CODES[notice.kind],
    { kind: "project", projectId },
    { title: notice.title },
    opts,
  );
}
