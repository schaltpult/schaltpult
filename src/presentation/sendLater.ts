// "Send later" in words: the user's time as an absolute instant, and what a
// scheduled row says. The client's own time zone and clock turn "tomorrow
// 08:00" into an instant; when it has come is decided by the host's clock.

import type { QueuedPromptView } from "../wire/protocol.js";
import { COMMAND_COPY, SHARED_TERMS } from "./commandCopy.js";

export const SEND_LATER_COPY = {
  action: COMMAND_COPY["composer.sendLater"].label,
  confirm: COMMAND_COPY["composer.sendLater"].confirm,
  cancel: "Cancel",
  rowsTitle: "Scheduled",
  in: "In",
  today: "Today at",
  tomorrow: "Tomorrow at",
  on: SHARED_TERMS.marks.on,
  when: "When to send",
  amount: "How many",
  unit: "Minutes or hours",
  date: "Date",
  time: "Time",
  minutes: "minutes",
  hours: "hours",
  sendNow: COMMAND_COPY["composer.sendNow"].label,
  edit: "Edit",
  save: "Save",
  text: "Message text",
  /** A user has to know this before they rely on it. */
  note: "Schaltpult must keep running, and the chat must stay open. If the agent is busy then, the message is queued.",
  empty: "Write a message first.",
  badAmount: "Enter a number from 1 to 999.",
  badDate: "Enter a date, for example 2027-01-05.",
  badTime: "Enter a time, for example 18:30.",
  passed: "This time has passed.",
  example: "For example: 20m, 2h, 18:30, tomorrow 8:00",
} as const;

export type Moment = { at: number } | { problem: string };
export type WhenKind = "in" | "today" | "tomorrow" | "on";

export function inAmount(now: number, amount: string, unit: "minutes" | "hours"): Moment {
  const count = /^\s*\d{1,3}\s*$/.test(amount) ? Number(amount) : 0;
  if (count < 1) return { problem: SEND_LATER_COPY.badAmount };
  return { at: now + count * (unit === "hours" ? 3_600_000 : 60_000) };
}

function parseClock(time: string): { hours: number; minutes: number } | undefined {
  const match = /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(time);
  if (match === null) return undefined;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours > 23 || minutes > 59 ? undefined : { hours, minutes };
}

function calendarDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** The local calendar day of `at`, as YYYY-MM-DD. */
export function dayOf(at: number): string {
  return calendarDay(new Date(at));
}

/** Whether `at` falls after tomorrow in local time and needs its own date. */
export function needsDate(at: number, now: number): boolean {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return calendarDay(new Date(at)) > calendarDay(tomorrow);
}

export function atTime(now: number, day: "today" | "tomorrow", time: string): Moment {
  const clock = parseClock(time);
  if (clock === undefined) return { problem: SEND_LATER_COPY.badTime };
  const date = new Date(now);
  if (day === "tomorrow") date.setDate(date.getDate() + 1);
  date.setHours(clock.hours, clock.minutes, 0, 0);
  return date.getTime() <= now ? { problem: SEND_LATER_COPY.passed } : { at: date.getTime() };
}

/** A local calendar date (YYYY-MM-DD) and a time, as an instant. */
export function atDate(now: number, day: string, time: string): Moment {
  const match = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(day);
  if (match === null) return { problem: SEND_LATER_COPY.badDate };
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const when = new Date(2000, 0, 1);
  when.setFullYear(year, month - 1, date);
  when.setHours(0, 0, 0, 0);
  if (when.getFullYear() !== year || when.getMonth() !== month - 1 || when.getDate() !== date) {
    return { problem: SEND_LATER_COPY.badDate };
  }
  const clock = parseClock(time);
  if (clock === undefined) return { problem: SEND_LATER_COPY.badTime };
  when.setHours(clock.hours, clock.minutes, 0, 0);
  return when.getTime() <= now ? { problem: SEND_LATER_COPY.passed } : { at: when.getTime() };
}

/** One line of text, for the terminal: `20m`, `2 hours`, `18:30`, `tomorrow 8:00`. */
export function parseWhen(now: number, text: string): Moment {
  const words = text.trim().toLowerCase();
  const amount = /^(?:in\s+)?(\d{1,3})\s*(m|min|mins|minutes?|h|hours?)$/.exec(words);
  if (amount !== null) return inAmount(now, amount[1]!, amount[2]!.startsWith("h") ? "hours" : "minutes");
  const time = /^(?:(today|tomorrow)\s+)?(?:at\s+)?(\d{1,2}[:.]\d{2})$/.exec(words);
  if (time === null) return { problem: SEND_LATER_COPY.example };
  return atTime(now, time[1] === "tomorrow" ? "tomorrow" : "today", time[2]!);
}

function clock(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
/** `today at 18:30`, `tomorrow at 08:00`, `on 2027-01-05 at 08:00` in local time. */
export function momentText(at: number, now: number): string {
  const date = new Date(at);
  const day = new Date(now);
  if (date.toDateString() === day.toDateString()) return `today at ${clock(date)}`;
  day.setDate(day.getDate() + 1);
  if (date.toDateString() === day.toDateString()) return `tomorrow at ${clock(date)}`;
  return `on ${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} at ${clock(date)}`;
}
/** What the time input of a form starts with. */
export function timeOf(at: number): string {
  return clock(new Date(at));
}

/** The state of a scheduled row. */
export function scheduledText(row: Pick<QueuedPromptView, "sendAt" | "held">, now: number): string {
  const moment = momentText(row.sendAt ?? now, now);
  if (row.held === "late") return `Not sent. The time has passed: ${moment}.`;
  if (row.held === "restart") return `Not sent after the restart. The time was ${moment}.`;
  return `Sends ${moment}`;
}

/** The note on a row whose attachments did not survive a restart. */
export function missingAttachmentsText(count: number): string {
  return count === 1 ? "1 attachment is missing after the restart" : `${count} attachments are missing after the restart`;
}
