// "Continue after the usage limit resets": what the offer says, and when the
// host sends the message. The reset time comes from the agent's -32003 error.

import type { UsageLimitView } from "../wire/protocol.js";
import { momentText } from "./sendLater.js";

export const USAGE_LIMIT_COPY = {
  /** Sent when the agent already began to work on the message. */
  continueText: "Continue where you left off.",
  /** The agent named no reset time: the user chooses one. */
  chooseTime: "Continue later…",
  /** The limit has reset in the meantime. */
  now: "Continue now",
  confirm: "Continue then",
  dismiss: "Dismiss",
} as const;

/** The choices of `chat/limit-auto`, for the menus. */
export const AUTO_CONTINUE = {
  label: "Continue by itself after a usage limit",
  about: "Until this chat is closed. It asks again after three limits in a row, and when the agent names no reset time.",
  choices: [
    { mode: "off", label: "Off", detail: "Ask each time" },
    { mode: "short", label: "Short limits only", detail: "The limit resets within 24 hours" },
    { mode: "any", label: "Any limit", detail: "Also a weekly one" },
  ],
} as const;

/** After the reset: clocks differ, and the chats of one account must not all start in the same second. */
const AFTER_RESET_MS = 60_000;
const SPREAD_SECONDS = 60;

/** When a chat goes on after a reset; the same chat always gets the same delay. */
export function continueTime(resetsAt: number, now: number, chatId: string): number {
  let sum = 0;
  for (let index = 0; index < chatId.length; index++) sum = (sum * 31 + chatId.charCodeAt(index)) % 100_003;
  return Math.max(resetsAt, now) + AFTER_RESET_MS + (sum % SPREAD_SECONDS) * 1_000;
}

export function usageLimitText(limit: UsageLimitView, now: number): string {
  const reached = `Usage limit reached${limit.name === undefined ? "" : ` (${limit.name})`}.`;
  if (limit.resetsAt === undefined) return `${reached} The agent did not say when it resets.`;
  return limit.resetsAt <= now ? "The usage limit has reset." : `${reached} It resets ${momentText(limit.resetsAt, now)}.`;
}

/** The label of the offer: with its time, or a question for one. */
export function continueLabel(limit: UsageLimitView, now: number): string {
  if (limit.continueAt === undefined) return USAGE_LIMIT_COPY.chooseTime;
  return limit.continueAt <= now ? USAGE_LIMIT_COPY.now : `Continue ${momentText(limit.continueAt, now)}`;
}
