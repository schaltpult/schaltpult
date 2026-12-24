// What happened in a chat since the user last looked: one line at the mark of
// the first unseen row, for every client. It reads the transcript rows alone.

import { reviewChanges } from "./changeReview.js";

export const UNSEEN_TEXT = "New since your last view";

export type AwaySummary = { readonly answers: number; readonly files: number; readonly failed: number; readonly questions: number };

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** `items` in transcript order; undefined when the row is not among them. */
export function awaySummary(items: readonly object[], firstUnseenId: string, questions: number): AwaySummary | undefined {
  const at = items.findIndex(item => (item as { id?: unknown }).id === firstUnseenId);
  if (at === -1) return undefined;
  const unseen = items.slice(at) as readonly { type?: unknown; status?: unknown }[];
  // One answer can be written in several rows, with tools between them.
  let answers = 0;
  let open = false;
  for (const item of unseen) {
    if (item.type === "user") open = false;
    else if (item.type === "agent" && !open) { answers++; open = true; }
  }
  return {
    answers, questions,
    files: reviewChanges(unseen).files.length,
    failed: unseen.filter(item => item.type === "tool" && item.status === "failed").length,
  };
}

/** The parts after "New since your last view"; empty when there is nothing to count. */
export function awayParts(summary: AwaySummary): { readonly kind: "answers" | "files" | "failed" | "questions"; readonly text: string }[] {
  return [
    ...(summary.answers === 0 ? [] : [{ kind: "answers" as const, text: plural(summary.answers, "answer", "answers") }]),
    ...(summary.files === 0 ? [] : [{ kind: "files" as const, text: `${plural(summary.files, "file", "files")} changed` }]),
    ...(summary.failed === 0 ? [] : [{ kind: "failed" as const, text: `${plural(summary.failed, "tool", "tools")} failed` }]),
    ...(summary.questions === 0 ? [] : [{ kind: "questions" as const, text: `${plural(summary.questions, "question", "questions")} waiting` }]),
  ];
}

export function awayText(summary: AwaySummary | undefined): string {
  const parts = summary === undefined ? [] : awayParts(summary);
  return parts.length === 0 ? UNSEEN_TEXT : `${UNSEEN_TEXT}: ${parts.map(part => part.text).join(", ")}`;
}
