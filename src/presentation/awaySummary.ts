// What happened in a chat since the user last looked: one line at the mark of
// the first unseen row, for every client. It reads the transcript rows and
// the open requests the host already pushed; nothing is sent or stored.

import { SHARED_TERMS } from "./commandCopy.js";

export const UNSEEN_TEXT = SHARED_TERMS.away.plain;
export const AWAY_PREFIX = SHARED_TERMS.away.prefix;

export type AwaySummary = {
  readonly turns: number;
  readonly failed: number;
  readonly questions: number;
  readonly permissions: number;
};

export type AwayOpenRequests = { readonly questions: number; readonly permissions: number };
export type AwayOptions = Partial<AwayOpenRequests> & { readonly running?: boolean };

type Row = {
  readonly type?: unknown;
  readonly status?: unknown;
  readonly joined?: unknown;
  readonly turnMs?: unknown;
};

/** `items` in transcript order; undefined when the row is not among them.
 * `open` is the current pending requests; a number counts open questions only.
 * `running` leaves out the turn still going at the end. */
export function awaySummary(
  items: readonly object[],
  firstUnseenId: string,
  open: number | AwayOptions = 0,
  running = false,
): AwaySummary | undefined {
  const at = items.findIndex(item => (item as { id?: unknown }).id === firstUnseenId);
  if (at === -1) return undefined;
  const unseen = items.slice(at) as readonly Row[];
  const requests = typeof open === "number"
    ? { questions: open, permissions: 0 }
    : { questions: open.questions ?? 0, permissions: open.permissions ?? 0 };
  const stillRunning = typeof open === "number" ? running : open.running ?? running;
  return {
    turns: finishedTurns(unseen, stillRunning),
    ...requests,
    failed: unseen.filter(item => item.type === "tool" && item.status === "failed").length,
  };
}

/** A turn finishes at the next prompt or the host's turn time, or when the
 * chat is idle now; one answer written in several rows counts once. A tool row
 * also makes a turn active, so a turn that only ran tools still counts. */
function finishedTurns(unseen: readonly Row[], running: boolean): number {
  let turns = 0;
  let active = false;
  const finish = (atEnd: boolean): void => {
    if (active && (!atEnd || !running)) turns++;
    active = false;
  };
  for (const item of unseen) {
    if (item.type === "user" && item.joined !== true) {
      finish(false);
      continue;
    }
    if (item.type === "agent" || item.type === "tool") active = true;
    if (item.turnMs !== undefined) finish(false);
  }
  finish(true);
  return turns;
}

export type AwayPartKind = "turns" | "failed" | "questions" | "permissions";
export type AwayPart = { readonly kind: AwayPartKind; readonly text: string };

/** The counts after "Since you left"; zero counts are left out. */
export function awayParts(summary: AwaySummary): AwayPart[] {
  const away = SHARED_TERMS.away;
  return [
    ...(summary.turns === 0 ? [] : [{ kind: "turns" as const, text: away.turns({ count: summary.turns }) }]),
    ...(summary.failed === 0 ? [] : [{ kind: "failed" as const, text: away.failed({ count: summary.failed }) }]),
    ...(summary.questions === 0 ? [] : [{ kind: "questions" as const, text: away.questions({ count: summary.questions }) }]),
    ...(summary.permissions === 0 ? [] : [{ kind: "permissions" as const, text: away.permissions({ count: summary.permissions }) }]),
  ];
}

/** The summary line; empty when there is nothing to say. */
export function awayText(summary: AwaySummary | undefined): string {
  const parts = summary === undefined ? [] : awayParts(summary);
  return parts.length === 0 ? "" : `${AWAY_PREFIX}: ${parts.map(part => part.text).join(", ")}`;
}

/** Can a change of this row change the summary? Streamed agent text does not;
 * tool state, a joined prompt and a finished turn do. */
export function changesAwaySummary(item: object | undefined): boolean {
  if (item === undefined) return true;
  const row = item as Row;
  if (row.turnMs !== undefined) return true;
  return row.type === "tool" || row.type === "user";
}
