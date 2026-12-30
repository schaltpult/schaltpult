// "Your messages in this chat": the user's own messages of the open chat, for
// the list every client offers to jump between them.

import { COMMAND_COPY } from "./commandCopy.js";
import { filterTokens, matchesTokens } from "./textFilter.js";

const ownMessages = COMMAND_COPY["transcript.ownMessages"];

export const OWN_PROMPTS_COPY = {
  action: ownMessages.label,
  title: ownMessages.label,
  search: "Type a part of a message",
  empty: "You have not sent a message in this chat.",
  noMatch: "None of your messages matches.",
} as const;

export type OwnPrompt = {
  readonly id: string;
  readonly text: string;
  /** The first line with text, or the names of the files sent without one. */
  readonly firstLine: string;
  /** 1 is the oldest of `total`. */
  readonly position: number;
  readonly total: number;
};

type UserRow = { readonly type?: unknown; readonly id?: unknown; readonly text?: unknown; readonly attachments?: unknown };

function fileNames(attachments: unknown): string {
  if (!Array.isArray(attachments)) return "";
  return attachments.map(file => (file as { name?: unknown } | null)?.name).filter(name => typeof name === "string").join(", ");
}

/** The newest first. */
export function ownPrompts(items: readonly object[]): readonly OwnPrompt[] {
  const rows = (items as readonly UserRow[]).filter(item => item.type === "user" && typeof item.id === "string");
  return rows.map((row, index) => {
    const text = typeof row.text === "string" ? row.text : "";
    const firstLine = text.split("\n").find(line => line.trim() !== "")?.trim();
    return { id: row.id as string, text, firstLine: firstLine ?? (fileNames(row.attachments) || "(no text)"), position: index + 1, total: rows.length };
  }).reverse();
}

export function searchOwnPrompts(prompts: readonly OwnPrompt[], query: string): readonly OwnPrompt[] {
  const tokens = filterTokens(query);
  return prompts.filter(prompt => matchesTokens([prompt.firstLine, prompt.text], tokens));
}

export const positionText = ({ position, total }: OwnPrompt): string => `${position} of ${total}`;
