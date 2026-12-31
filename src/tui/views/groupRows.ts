// The rows of the chat list that belong to more than one project: a header per
// project, and the chats of the projects that are not open.

import { COMMAND_COPY, SHARED_TERMS } from "../../presentation/commandCopy.js";
import type { AgentGroup, AgentGroupsModel, OtherRow } from "../../agentOverview/agentGroups.js";
import type { CardPrimaryState } from "../../agentOverview/contract.js";
import type { ProjectChildRow } from "../../agentOverview/projectFeed.js";
import { ERROR_STATES, isWaitingState, PRIMARY_STATE_LABELS } from "../../agentOverview/projection.js";
import type { OtherSearchHit } from "../../agentOverview/search.js";
import type { SwitchTarget } from "../../client/switchTarget.js";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { foldSign } from "../foldSign.js";
import { cleanLine } from "../sanitize.js";
import type { Theme } from "../theme.js";
import type { ListRow } from "./listView.js";

/** Below its project's header, so that the next header stands out. */
export const indented = (rows: readonly ListRow[]): ListRow[] =>
  rows.map(row => ({ ...row, label: `  ${row.label}`, ...(row.detail === undefined ? {} : { detail: `  ${row.detail}` }) }));

const MAX_AGENT_NAME = 12;

/** The title of a chat with the agent before it. */
export const chatLabel = (agent: string, title: string, theme: Theme): string => {
  const name = cleanLine(agent);
  return `${name === "" ? "" : `${theme.dim(`[${truncateToWidth(name, MAX_AGENT_NAME, "…")}]`)} `}${cleanLine(title)}`;
};

/** An empty line between two chats, each with its subagents, and before the
 * next project; none below a header. */
export const spaced = (rows: readonly ListRow[], startsBlock: (id: string) => boolean): ListRow[] =>
  rows.map((row, at) => at > 0 && startsBlock(row.id) && !rows[at - 1]!.id.startsWith(GROUP) ? { ...row, gap: true } : row);

const GROUP = "group:";
const OTHER = "other:";

/** What a row stands for; undefined: a chat of the open project. */
export type GroupRowTarget = { readonly kind: "group"; readonly projectId: string } | { readonly kind: "other"; readonly target: SwitchTarget };

export function targetOf(id: string): GroupRowTarget | undefined {
  if (id.startsWith(GROUP)) return { kind: "group", projectId: id.slice(GROUP.length) };
  if (!id.startsWith(OTHER)) return undefined;
  const [projectId, chatId, childId] = JSON.parse(id.slice(OTHER.length)) as [string, string, string?];
  return { kind: "other", target: { projectId, chatId, ...(childId === undefined ? {} : { childId }) } };
}

const otherId = (projectId: string, chatId: string, childId?: string): string =>
  OTHER + JSON.stringify(childId === undefined ? [projectId, chatId] : [projectId, chatId, childId]);

export function stateMark(state: CardPrimaryState, theme: Theme): string {
  const word = PRIMARY_STATE_LABELS[state] ?? cleanLine(state);
  const style = state === "needs-input" ? theme.warning
    : ERROR_STATES.includes(state) || state === "state-unavailable" ? theme.error
    : state === "ready" ? theme.dim : theme.accent;
  return style(word);
}

export function headerRow(group: AgentGroup, model: AgentGroupsModel, theme: Theme): ListRow {
  const { summary, collapsed } = group;
  const state = summary.state !== undefined && (collapsed || isWaitingState(summary.state)) ? PRIMARY_STATE_LABELS[summary.state] : undefined;
  const facts = [
    group.open ? COMMAND_COPY["projects.open"].label : model.current ? "" : "Not current",
    group.directoryHint === undefined ? "" : cleanLine(group.directoryHint),
    `${summary.chats} ${summary.chats === 1 ? "chat" : "chats"}`,
    state ?? "",
  ];
  return {
    id: GROUP + group.projectId,
    label: theme.bold(`${foldSign(!collapsed)}${cleanLine(group.name)}`),
    detail: `  ${facts.filter(fact => fact !== "").join(", ")}`,
    mark: theme.accent("+"), // a new chat in this project
    toggles: true,
  };
}

const childMark = (child: ProjectChildRow, theme: Theme): Pick<ListRow, "mark"> =>
  child.needsInput ? { mark: theme.warning(SHARED_TERMS.needsInput) } : child.stateLabel === undefined ? {} : { mark: theme.dim(cleanLine(child.stateLabel)) };

/** `find`: outside its group a row has to name the project. `agentName`: before
 * the title, otherwise below it. */
function chatRow(project: { projectId: string; name: string }, row: OtherRow, theme: Theme, find: boolean, agentName: boolean): ListRow {
  const { card, hiddenChildren: more } = row;
  const facts = [
    card.pinned === true ? "Pinned" : "",
    agentName ? "" : cleanLine(card.agentDisplayName),
    find ? `project ${cleanLine(project.name)}` : "",
    more === 0 ? "" : `${more} active ${more === 1 ? "subagent" : "subagents"}`,
    card.stalled === true ? "possibly stalled" : "",
  ];
  return {
    id: otherId(project.projectId, card.chatId),
    label: `${card.unread === true ? "* " : ""}${chatLabel(agentName ? card.agentDisplayName : "", card.title, theme)}`,
    detail: facts.filter(fact => fact !== "").join(", "),
    mark: stateMark(card.primary, theme),
  };
}

export function otherRows(group: AgentGroup, theme: Theme, find = false, agentName = true): ListRow[] {
  if (group.open) return [];
  return group.rows.flatMap(row => [
    chatRow(group, row, theme, find, agentName),
    ...row.children.map(child => ({
      id: otherId(group.projectId, row.card.chatId, child.childId),
      label: `${"  ".repeat(Math.min(child.depth, 4))}${child.unread === true ? "* " : ""}${cleanLine(child.title)}`,
      ...childMark(child, theme),
    })),
  ]);
}

export function otherHitRow({ group, card, child }: OtherSearchHit, theme: Theme): ListRow {
  if (child === undefined) return chatRow(group, { card, children: [], hiddenChildren: 0 }, theme, true, true);
  return {
    id: otherId(group.projectId, card.chatId, child.childId),
    label: cleanLine(child.title),
    detail: `Subagent of ${cleanLine(card.title)}, project ${cleanLine(group.name)}`,
    ...childMark(child, theme),
  };
}
