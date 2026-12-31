// The pure search projection for the browser shell. Matching
// is case-insensitive substring after `trim()` over exactly the three display
// fields — title, agent display name and directory label. Transcript, detail,
// health, session id and project id are never inspected.
//
// Results use the one existing attention ranking (`rankByAttention`) and a
// stable sort, so creation order is the tiebreak. The input array and its
// cards are never mutated; search never reorders the mounted card list.

import type { CardSummary, ChildRowSummary } from "./contract.js";
import { rankByAttention } from "./projection.js";
import type { ProjectCard, ProjectChildRow, ProjectGroup } from "./projectFeed.js";
import { matchesTokens } from "../presentation/textFilter.js";

/** The fields a search is allowed to read. */
type SearchableCard = Pick<CardSummary, "title" | "agentDisplayName" | "directoryLabel">;

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** True when the card matches every non-empty query field (a single substring). */
export function matchesRoot(card: SearchableCard, query: string): boolean {
  const needle = normalizeQuery(query);
  if (needle === "") return true;
  return [card.title, card.agentDisplayName, card.directoryLabel]
    .some(field => field.toLowerCase().includes(needle));
}

/** Attention-ranked matches (stable within rank = creation order). An empty
 * query returns every card in its current order, unranked. */
export function searchRoots(cards: readonly CardSummary[], query: string): CardSummary[] {
  const needle = normalizeQuery(query);
  if (needle === "") return [...cards];
  return rankByAttention(cards.filter(card => matchesRoot(card, query)));
}

/** A Find result — a root card or one known child of a card. */
type RootSearchHit = { kind: "root"; card: CardSummary };
type ChildSearchHit = {
  kind: "child";
  card: CardSummary;
  row: ChildRowSummary;
  /** Host ancestor path, outermost first, ending with the child. */
  ancestryLabel: string;
};
export type SearchHit = RootSearchHit | ChildSearchHit;

/** True when the row's own title, its description or any ancestor title
 * matches; the group row is host copy, never a child (its `idleGroup` marks
 * it). Hidden rows are matched too — Find reads the delivered snapshot. */
function matchesChild(row: ChildRowSummary, needle: string): boolean {
  const fields = [row.title, row.description ?? "", ...row.ancestorTitles];
  return fields.some(field => field.toLowerCase().includes(needle));
}

/** Root hits exactly as `searchRoots`, then one
 * child hit per matching known child in announcement order. Zero requests and
 * zero ACP calls — it is a pure projection over the delivered snapshot. */
export function searchOverview(cards: readonly CardSummary[], query: string): SearchHit[] {
  const needle = normalizeQuery(query);
  if (needle === "") return [];
  const hits: SearchHit[] = searchRoots(cards, query).map(card => ({ kind: "root", card }));
  for (const card of cards) {
    for (const row of card.children ?? []) {
      if (row.idleGroup !== undefined) continue;
      if (!matchesChild(row, needle)) continue;
      hits.push({
        kind: "child",
        card,
        row,
        ancestryLabel: [...row.ancestorTitles, row.title].join(" › "),
      });
    }
  }
  return hits;
}

/** A result in another project; `child` names a subagent of the chat. */
export type OtherSearchHit = { group: Pick<ProjectGroup, "projectId" | "name">; card: ProjectCard; child?: ProjectChildRow };

/** The same rules for the chats of other projects, whose project name counts
 * like a directory label. Root hits first, then subagents. */
export function searchOtherProjects(groups: readonly { projectId: string; name: string; cards: readonly ProjectCard[] }[], query: string): OtherSearchHit[] {
  const needle = normalizeQuery(query);
  if (needle === "") return [];
  const all = groups.flatMap(group => group.cards.map(card => ({ group, card })));
  const roots = rankByAttention(all
    .filter(({ group, card }) => matchesRoot({ title: card.title, agentDisplayName: card.agentDisplayName, directoryLabel: group.name }, query))
    .map(hit => ({ hit, primary: hit.card.primary, unread: false }))).map(({ hit }) => hit);
  const children = all.flatMap(({ group, card }) => (card.activeChildren ?? [])
    .filter(child => child.title.toLowerCase().includes(needle))
    .map(child => ({ group, card, child })));
  return [...roots, ...children];
}

/** What the filter of the Chats pane keeps of a chat: nothing (undefined), the
 * chat as it is, or the chat above only those of its subagents. A subagent is
 * found by its own words together with those of its chat and project. */
export function filterChat(
  card: Pick<CardSummary, "title" | "agentDisplayName">,
  children: readonly (Pick<ChildRowSummary, "childId" | "title"> & Partial<Pick<ChildRowSummary, "description" | "ancestorTitles" | "idleGroup">>)[],
  around: readonly string[],
  tokens: readonly string[],
): "whole" | ReadonlySet<string> | undefined {
  const words = [card.title, card.agentDisplayName, ...around];
  if (matchesTokens(words, tokens)) return "whole";
  const found = children.filter(child => child.idleGroup === undefined
    && matchesTokens([...words, child.title, child.description ?? "", ...child.ancestorTitles ?? []], tokens));
  return found.length === 0 ? undefined : new Set(found.map(child => child.childId));
}
