// What a client learns about the chats of the projects it does not show.
// Browser-safe types and pure functions, without runtime imports of a host.

import type { CardPrimaryState, CardSummary } from "./contract.js";
import type { SubagentTreeRow } from "./treeProjection.js";

/** The server names it in `session/status`; without it no client subscribes. */
export const PROJECT_FEED_FEATURE = "project-feed";

/** A subagent that runs or waits for an answer. */
export type ProjectChildRow = {
  childId: string;
  title: string;
  stateLabel?: string;
  needsInput: boolean;
  /** Unread in the shared read state of its project; absent = read. */
  unread?: true;
  /** A question or permission request of it is open; `needsInput` can also be
   * the agent's word for its state alone. */
  asks?: true;
  /** 1 = direct child of the root chat, or of an ancestor that is not listed. */
  depth: number;
};

export type ProjectCard = {
  chatId: string;
  title: string;
  agentDisplayName: string;
  primary: CardPrimaryState;
  detail?: string;
  lastActivityAt?: number;
  queued?: number;
  background?: number;
  pinned?: true;
  /** Unread in the shared read state of its project; absent = read. */
  unread?: true;
  /** "Possibly stalled", without the identity of the turn. */
  stalled?: true;
  /** Requests waiting in the root chat; kinds only. */
  pendingRequests?: CardSummary["pendingRequests"];
  /** Absent = none. */
  activeChildren?: readonly ProjectChildRow[];
};

export type ProjectGroup = {
  projectId: string;
  /** The catalog's display name. */
  name: string;
  directory: string;
  cards: readonly ProjectCard[];
};

/** Always the whole state: every project with a live chat, the one the client
 * shows included. `rev` rises within one connection. */
export type ProjectFeedFrame = { t: "projects/feed"; rev: number; groups: readonly ProjectGroup[] };

const ACTIVE_WORK: ReadonlySet<string> = new Set(["running", "needs-input", "cancelling"]);

/** Idle and historical subagents are left out, and an ancestor that is left out
 * does not count for the depth. */
export function activeChildRows(
  rows: readonly Pick<SubagentTreeRow, "childId" | "title" | "stateLabel" | "workStateTag" | "needsInput" | "asks" | "historical" | "ancestorIds">[],
  unreadOf?: (childId: string) => boolean,
): ProjectChildRow[] {
  const active = rows.filter(row => row.historical !== true && (row.needsInput || ACTIVE_WORK.has(row.workStateTag)));
  const listed = new Set(active.map(row => row.childId));
  return active.map(row => ({
    childId: row.childId,
    title: row.title,
    ...(row.stateLabel !== undefined ? { stateLabel: row.stateLabel } : {}),
    needsInput: row.needsInput,
    ...(unreadOf?.(row.childId) === true ? { unread: true as const } : {}),
    ...(row.asks === true ? { asks: true as const } : {}),
    depth: 1 + (row.ancestorIds ?? []).filter(id => listed.has(id)).length,
  }));
}

/** Only what another project may show: the read state is one flag, with no
 * directory, action, session id, draft or message content. */
export function projectCardOf(
  card: Omit<CardSummary, "unread" | "draft"> & { unread?: boolean },
  children: readonly ProjectChildRow[],
): ProjectCard {
  const { chatId, title, agentDisplayName, primary, detail, lastActivityAt, queued, background, pinned, unread, health, pendingRequests } = card;
  return {
    chatId, title, agentDisplayName, primary,
    ...(detail !== undefined ? { detail } : {}),
    ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
    ...(queued !== undefined && queued > 0 ? { queued } : {}),
    ...(background !== undefined ? { background } : {}),
    ...(pinned !== undefined ? { pinned } : {}),
    ...(unread === true ? { unread: true as const } : {}),
    ...(health !== undefined && !health.dismissed ? { stalled: true as const } : {}),
    ...(pendingRequests !== undefined ? { pendingRequests } : {}),
    ...(children.length > 0 ? { activeChildren: children } : {}),
  };
}

const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

/** By name without regard to case, then by directory. */
export function compareGroups(a: Pick<ProjectGroup, "name" | "directory">, b: Pick<ProjectGroup, "name" | "directory">): number {
  return compare(a.name.toLowerCase(), b.name.toLowerCase()) || compare(a.directory, b.directory);
}
