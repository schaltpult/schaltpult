// The pending-request strip's pure row
// projection. Browser-safe types only — no DOM, storage, transport or host
// imports; the shell renders these rows and never derives facts.

import type { CardSummary, OverviewSnapshot, PendingRequestKind } from "./contract.js";
import type { ProjectGroup } from "./projectFeed.js";

/** One strip row: identity plus a summary composed from request kinds only
 * (never request payload, prompt or URL text). A child row names its owning
 * root and the child it opens. */
export type PendingStripRow = {
  /** Present iff the chat belongs to another project. */
  project?: { readonly projectId: string; readonly name: string };
  chatId: string;
  /** Present iff this row opens a child of `chatId`. */
  childId?: string;
  title: string;
  agentDisplayName: string;
  kind: PendingRequestKind | "mixed" | "subagent";
  requestCount: number;
  summary: string;
};

/** At most one row: the requests that wait in the root chat itself. */
function rootRow(card: Pick<CardSummary, "chatId" | "title" | "agentDisplayName" | "pendingRequests">): PendingStripRow[] {
  const kinds = card.pendingRequests ?? [];
  const permissions = kinds.filter((kind) => kind === "permission").length;
  const forms = kinds.filter((kind) => kind === "elicitation-form").length;
  const requestCount = permissions + forms;
  if (requestCount === 0) return [];
  return [{
    chatId: card.chatId,
    title: card.title,
    agentDisplayName: card.agentDisplayName,
    kind: permissions > 0 && forms > 0 ? "mixed" : forms > 0 ? "elicitation-form" : "permission",
    requestCount,
    summary: requestCount > 1 ? `${requestCount} requests` : forms > 0 ? "Form request" : "Permission request",
  }];
}

/** What waits in the other projects, chats and subagents, in pane order. */
export function projectOtherPending(groups: readonly ProjectGroup[]): PendingStripRow[] {
  return groups.flatMap(({ projectId, name, cards }) => cards.flatMap(card => [
    ...rootRow(card),
    ...(card.activeChildren ?? []).filter(child => child.needsInput).map((child): PendingStripRow => ({
      chatId: card.chatId, childId: child.childId, title: child.title, agentDisplayName: card.agentDisplayName,
      kind: "subagent", requestCount: 1, summary: "Subagent request",
    })),
  ].map(row => ({ ...row, project: { projectId, name } }))));
}

/**
 * The displayed child id is the third,
 * presentation-only argument. With it, the presented root's OTHER children
 * that need input each get one row (summary `Subagent request`); without it the
 * projection is byte-identical to the root-only one, so the native caller and
 * the browser root view keep their existing output.
 */
export function projectPendingStrip(
  snapshot: Pick<OverviewSnapshot, "cards">,
  presentedChatId: string | undefined,
  displayedChildId?: string,
): { rows: readonly PendingStripRow[]; overflow: boolean } {
  const rows: PendingStripRow[] = snapshot.cards.flatMap(card => card.chatId === presentedChatId ? [] : rootRow(card));
  if (displayedChildId === undefined) return { rows, overflow: rows.length > 2 };
  // The presented root's own children, minus the one on screen. An idle-group
  // row is never a child target, so it never gets one.
  for (const card of snapshot.cards) {
    if (card.chatId !== presentedChatId) continue;
    for (const child of card.children ?? []) {
      if (!child.needsInput || child.idleGroup !== undefined || child.childId === displayedChildId) continue;
      rows.push({
        chatId: card.chatId,
        childId: child.childId,
        title: child.title,
        agentDisplayName: card.agentDisplayName,
        kind: "subagent",
        requestCount: 1,
        summary: "Subagent request",
      });
    }
  }
  return { rows, overflow: rows.length > 2 };
}
