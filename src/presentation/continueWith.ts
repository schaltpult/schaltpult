// "Continue with another agent": the conversation as text for the new chat's
// message box, built on the "Save as Markdown" formatting. Tool input and
// output stay out there and here; tools are one line each.

import {
  CONTINUE_RECENT_MESSAGES,
  CONTINUE_TEXT_LIMIT,
  formatContinueLimit,
  type ContinueScope,
} from "../domain/continueWith.js";
import { fieldsOf } from "../util/guards.js";
import { chatMarkdownBody, markdownHeading } from "./chatMarkdown.js";
import { COMMAND_COPY, SHARED_TERMS, withEllipsis } from "./commandCopy.js";

const command = COMMAND_COPY["chat.continueWith"];

export { formatContinueLimit };

export const CONTINUE_WITH_COPY = {
  action: withEllipsis(command.label),
  title: command.title,
  help: command.help,
  withAgent: command.withAgent,
  back: COMMAND_COPY["transcript.reviewChanges"].back,
  agent: "Agent",
  amount: "How much",
  whole: "Whole chat",
  last: `Last ${CONTINUE_RECENT_MESSAGES} messages`,
  warning: ({ agent }: { agent: string }) => `Sending this text gives this conversation to ${agent} and its provider.`,
  toolsLeftOut: "Tool input and output are left out; each tool is one line.",
  unsent: "Nothing is sent by itself. Edit the text in the new chat and send it yourself.",
  limit: ({ limit }: { limit: number }) =>
    `At most ${formatContinueLimit(limit)} characters. If the text is longer, its beginning is left out and the message says so.`,
  loading: "Loading the agents…",
  empty: "No other agent is defined in this project.",
  confirm: "Continue",
  cancel: SHARED_TERMS.cancel,
  notConnected: "Not connected to the server.",
} as const;

export const CONTINUE_MARKERS = {
  lastPart: ({ count }: { count: number }) =>
    `> Earlier messages are not included: only the last ${count} messages are here.`,
  cut: ({ limit }: { limit: number }) =>
    `> Earlier part left out: the text reached the ${formatContinueLimit(limit)} character limit.`,
} as const;

const MESSAGE_TYPES = new Set(["user", "agent"]);

function isMessage(item: object): boolean {
  return MESSAGE_TYPES.has(String(fieldsOf(item).type ?? ""));
}

/** The last `count` user/agent messages and everything after the earliest of them. */
function lastPart(items: readonly object[], count: number): { items: readonly object[]; partial: boolean } {
  const total = items.filter(isMessage).length;
  if (total <= count) return { items, partial: false };
  let skip = total - count;
  let start = 0;
  for (; start < items.length; start++) {
    if (!isMessage(items[start]!)) continue;
    if (skip === 0) break;
    skip--;
  }
  return { items: items.slice(start), partial: true };
}

function safeStart(text: string, start: number): number {
  if (start > 0 && start < text.length) {
    const code = text.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) return start + 1;
  }
  return start;
}

/** The end of `text` that fits in `max` UTF-16 code units, without splitting a surrogate pair. */
function tailWithin(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  let start = safeStart(text, text.length - max);
  const newline = text.indexOf("\n", start);
  if (newline !== -1 && newline + 1 < text.length && newline - start <= 200) start = newline + 1;
  return text.slice(start);
}

function withNotes(heading: string, notes: readonly string[], body: string): string {
  const top = [heading, ...notes].join("\n\n");
  return body === "" ? `${top}\n` : `${top}\n\n${body}\n`;
}

export type ContinueText = { readonly text: string; readonly cut: boolean };

/**
 * The selected part of a chat as a Markdown message. "last" keeps the newest
 * `CONTINUE_RECENT_MESSAGES` user/agent messages and says so in the text. Over
 * `CONTINUE_TEXT_LIMIT`, the beginning is left out; both the text and `cut`
 * say so.
 */
export function buildContinueText(
  items: readonly object[],
  about: { title: string; agent: string },
  scope: ContinueScope,
): ContinueText {
  const selected = scope === "last" ? lastPart(items, CONTINUE_RECENT_MESSAGES) : { items, partial: false };
  const heading = markdownHeading(about.title);
  const body = chatMarkdownBody(selected.items, about);
  const notes = selected.partial ? [CONTINUE_MARKERS.lastPart({ count: CONTINUE_RECENT_MESSAGES })] : [];
  const full = withNotes(heading, notes, body);
  if (full.length <= CONTINUE_TEXT_LIMIT) return { text: full, cut: false };

  const cutNotes = [...notes, CONTINUE_MARKERS.cut({ limit: CONTINUE_TEXT_LIMIT })];
  let usedHeading = heading;
  let notesText = cutNotes.join("\n\n");
  const fixed = 5; // "\n\n" after heading, "\n\n" before body, "\n" after body
  let room = CONTINUE_TEXT_LIMIT - usedHeading.length - notesText.length - fixed;
  if (room < 0) {
    usedHeading = usedHeading.slice(0, Math.max(2, CONTINUE_TEXT_LIMIT - notesText.length - fixed));
    room = CONTINUE_TEXT_LIMIT - usedHeading.length - notesText.length - fixed;
  }
  if (room < 0) {
    notesText = notesText.slice(0, Math.max(0, CONTINUE_TEXT_LIMIT - usedHeading.length - fixed));
    room = CONTINUE_TEXT_LIMIT - usedHeading.length - notesText.length - fixed;
  }
  const kept = tailWithin(body, Math.max(0, room));
  const text = kept === ""
    ? `${usedHeading}\n\n${notesText}\n`
    : `${usedHeading}\n\n${notesText}\n\n${kept}\n`;
  return { text, cut: true };
}
