// The Running agents pane over all projects: the open project from its own
// overview, the others from the project feed. Both clients draw this model.

import type { CardPrimaryState, CardSummary, SummaryCounts } from "./contract.js";
import { disambiguateDirectories, ERROR_STATES } from "./projection.js";
import { compareGroups, type ProjectCard, type ProjectChildRow, type ProjectGroup } from "./projectFeed.js";

/** What the user wants to see of the subagents of other projects. */
export type OtherSubagents = "waiting" | "all";
export const DEFAULT_OTHER_SUBAGENTS: OtherSubagents = "waiting";
export const OTHER_SUBAGENTS_LABEL = "Subagents in other projects";
export const OTHER_SUBAGENTS_CHOICES: readonly { readonly value: OtherSubagents; readonly label: string }[] = [
  { value: "waiting", label: "Count and waiting" },
  { value: "all", label: "All active" },
];

/** Stored values are untrusted. */
export function parseOtherSubagents(value: unknown): OtherSubagents {
  return value === "all" ? "all" : DEFAULT_OTHER_SUBAGENTS;
}

/** The feed without the project the client shows itself. */
export function otherProjects(feed: readonly ProjectGroup[] | undefined, openProjectId: string | undefined): readonly ProjectGroup[] {
  return (feed ?? []).filter(group => group.projectId !== openProjectId);
}

/** What the counts line adds for the other projects. */
export function otherCounts(model: AgentGroupsModel): Required<Pick<SummaryCounts, "open" | "working" | "needsInput" | "errors" | "subagents">> {
  const rows = model.groups.flatMap(group => group.open ? [] : group.rows);
  const count = (matches: (row: OtherRow) => boolean): number => rows.filter(matches).length;
  return {
    open: rows.length,
    working: count(({ card }) => card.primary === "working"),
    needsInput: count(({ card }) => isWaitingState(card.primary) || card.activeChildren?.some(child => child.needsInput) === true),
    errors: count(({ card }) => ERROR_STATES.includes(card.primary)),
    subagents: rows.reduce((sum, { card }) => sum + (card.activeChildren?.length ?? 0), 0),
  };
}

export type OtherRow = {
  readonly card: ProjectCard;
  readonly children: readonly ProjectChildRow[];
  /** Active subagents without a row of their own. */
  readonly hiddenChildren: number;
};

export type AgentGroup = {
  readonly projectId: string;
  readonly name: string;
  readonly directory: string;
  /** The part of the path that tells groups of the same name apart. */
  readonly directoryHint?: string;
  readonly collapsed: boolean;
  readonly summary: { readonly chats: number; readonly waiting: number; readonly state?: CardPrimaryState };
} & (
  | { readonly open: true; readonly cards: readonly CardSummary[] }
  | { readonly open: false; readonly rows: readonly OtherRow[] }
);

export type AgentGroupsModel = {
  readonly groups: readonly AgentGroup[];
  /** False: the open project is alone and needs no header. */
  readonly showHeaders: boolean;
  /** Chats and subagents that wait, in all projects. */
  readonly waiting: number;
  /** Those of the other projects. */
  readonly waitingElsewhere: number;
  /** False while disconnected: other projects cannot be opened. */
  readonly current: boolean;
};

export type AgentGroupsInput = {
  readonly open?: { readonly projectId: string; readonly name: string; readonly directory: string; readonly cards: readonly CardSummary[] };
  /** The feed; it names the open project too. */
  readonly feed: readonly ProjectGroup[] | undefined;
  readonly current: boolean;
  readonly collapsed: ReadonlySet<string>;
  readonly subagents: OtherSubagents;
};

export function isWaitingState(state: CardPrimaryState): boolean {
  return state === "needs-input" || state === "sign-in-required";
}

const URGENCY: readonly ((state: CardPrimaryState) => boolean)[] = [
  isWaitingState,
  state => ERROR_STATES.includes(state),
  state => state !== "ready" && state !== "state-unavailable",
  () => true,
];

function mostUrgent(states: readonly CardPrimaryState[]): CardPrimaryState | undefined {
  for (const matches of URGENCY) {
    const found = states.find(matches);
    if (found !== undefined) return found;
  }
  return undefined;
}

type Countable = { readonly primary: CardPrimaryState; readonly waitingChildren: number };

function summaryOf(cards: readonly Countable[]): AgentGroup["summary"] {
  const waiting = cards.reduce((sum, card) => sum + (isWaitingState(card.primary) ? 1 : 0) + card.waitingChildren, 0);
  // A subagent that waits is as urgent as a chat that waits.
  const state = cards.some(card => card.waitingChildren > 0) ? "needs-input" : mostUrgent(cards.map(card => card.primary));
  return { chats: cards.length, waiting, ...(state === undefined ? {} : { state }) };
}

/** An indented list without the rows between keeps no gaps in its depth. */
function otherRow(card: ProjectCard, subagents: OtherSubagents): OtherRow {
  const active = card.activeChildren ?? [];
  const children = subagents === "all" ? active : active.filter(child => child.needsInput).map(child => ({ ...child, depth: 1 }));
  return { card, children, hiddenChildren: active.length - children.length };
}

export function buildAgentGroups(input: AgentGroupsInput): AgentGroupsModel {
  const { open, collapsed } = input;
  const groups: AgentGroup[] = otherProjects(input.feed, open?.projectId).map(group => ({
    open: false,
    projectId: group.projectId, name: group.name, directory: group.directory,
    collapsed: collapsed.has(group.projectId),
    summary: summaryOf(group.cards.map(card => ({ primary: card.primary, waitingChildren: (card.activeChildren ?? []).filter(child => child.needsInput).length }))),
    rows: group.cards.map(card => otherRow(card, input.subagents)),
  }));
  if (open !== undefined) {
    groups.push({
      open: true,
      projectId: open.projectId, name: open.name, directory: open.directory,
      collapsed: collapsed.has(open.projectId),
      summary: summaryOf(open.cards.map(card => ({
        primary: card.primary,
        waitingChildren: (card.children ?? []).filter(child => child.needsInput && child.idleGroup === undefined).length,
      }))),
      cards: open.cards,
    });
  }
  groups.sort(compareGroups);
  const hints = disambiguateDirectories(groups.map(group => group.directory));
  const names = groups.map(group => group.name.toLowerCase());
  const showHeaders = groups.some(group => !group.open);
  const waiting = groups.reduce((sum, group) => sum + group.summary.waiting, 0);
  return {
    groups: groups.map((group, index) => ({
      ...group,
      // Without a header nothing could expand it again.
      collapsed: showHeaders && group.collapsed,
      ...(names.filter(name => name === names[index]).length > 1 ? { directoryHint: hints[index]! } : {}),
    })),
    showHeaders,
    waiting,
    waitingElsewhere: groups.reduce((sum, group) => group.open ? sum : sum + group.summary.waiting, 0),
    current: input.current,
  };
}
