// Reading the cross-tab notices of a real server (messages refactor 4E): one
// project-scoped transient per other-tab event, carried as a host message/set.
import { TAB_NOTICE_CODES, tabNoticeChatId, type TabNoticeKind } from "../../src/messages/tabMessages.js";
import type { Frame } from "./wsClient.js";

/** Is this catalog code one of the cross-tab notices? */
export function isTabNoticeCode(code: unknown): code is (typeof TAB_NOTICE_CODES)[TabNoticeKind] {
  return typeof code === "string" && (Object.values(TAB_NOTICE_CODES) as readonly string[]).includes(code);
}

/** The `UserMessage` fields these tests read; the frame is untyped on the wire. */
export type NoticeMessage = { code?: string; text?: string; key?: string; silent?: boolean };

export const messageOf = (frame: Frame): NoticeMessage =>
  (frame.message ?? {}) as NoticeMessage;

/** One host `message/set` carrying a cross-tab notice. */
export function isTabNoticeFrame(frame: Frame): boolean {
  return frame.t === "message/set" && isTabNoticeCode(messageOf(frame).code);
}

/** Every cross-tab notice a connection received, from `from` on. */
export function tabNoticesIn(frames: readonly Frame[], from = 0): Frame[] {
  return frames.slice(from).filter(isTabNoticeFrame);
}

/** The conversation a notice names, from its stable per-chat key. */
export function tabNoticeChatIdOf(frame: Frame): string | undefined {
  const key = messageOf(frame).key;
  return key === undefined ? undefined : tabNoticeChatId(key);
}
