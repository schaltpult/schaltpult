// The `notice` frame, typed by catalog code (N-8). Pure: no DOM, no vscode, no node.
//
// A host builds the frame with `noticeFrame(code, params, where)`: the sentence is the
// catalog sentence of the code, so no producer writes its own copy. The browser turns a
// notice that stays in the message bar into one `UserMessage`: severity, lifetime and
// dismissal come from the catalog entry of `frame.code`, the text is the frame's.
//
// A notice with a chat and a tone is a timeline row instead (the row carries the tone and
// the bar's record entry follows it, see `recordFromItem`); the code then only names the
// sentence.

import type { HostMessage } from "../wire/protocol.js";
import { CATALOG, messageText } from "./catalog.js";
import type { CatalogEntry, CatalogParams } from "./catalog.js";
import type { MessageCode, MessageScope, UserMessage } from "./model.js";

export type NoticeFrame = Extract<HostMessage, { t: "notice" }>;

/** Where a notice is addressed: a chat (and child) and, for a timeline row, its tone. */
type NoticeTarget = Pick<NoticeFrame, "chatId" | "childId" | "tone">;

type NoticeRest<C extends MessageCode> = [CatalogParams[C]] extends [undefined]
  ? [params?: undefined, target?: NoticeTarget]
  : [params: CatalogParams[C], target?: NoticeTarget];

/** The one key of the host notice: the next one replaces it, as the old card did. */
export const NOTICE_KEY = "notice";

/** The notice frame for one catalog code. Absent target fields are left off the frame. */
export function noticeFrame<C extends MessageCode>(code: C, ...rest: NoticeRest<C>): NoticeFrame {
  const params = rest[0] as CatalogParams[C];
  const target = rest[1];
  return {
    t: "notice",
    code,
    text: (messageText as (code: MessageCode, params?: unknown) => string)(code, params),
    ...(target?.chatId === undefined ? {} : { chatId: target.chatId }),
    ...(target?.childId === undefined ? {} : { childId: target.childId }),
    ...(target?.tone === undefined ? {} : { tone: target.tone }),
  };
}

/** The bar entry of a notice that is not a timeline row: transient, replaced by the next one. */
export function noticeMessage(frame: NoticeFrame, now: number): UserMessage {
  const entry = CATALOG[frame.code] as CatalogEntry<unknown>;
  const scope: MessageScope =
    frame.chatId === undefined
      ? { kind: "app" }
      : { kind: "chat", chatId: frame.chatId, ...(frame.childId !== undefined ? { childId: frame.childId } : {}) };
  return {
    key: NOTICE_KEY,
    code: frame.code,
    text: frame.text,
    scope,
    severity: entry.severity,
    lifetime: entry.lifetime,
    dismissible: entry.dismissible,
    createdAt: now,
  };
}
