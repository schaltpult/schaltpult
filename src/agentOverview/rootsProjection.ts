// The pure roots fact pipeline shared by the
// native coordinator and the browser roots presentation. Browser-safe types
// only — no vscode, DOM, timers or host infrastructure; every function is a
// pure transform over host-computed facts. The existing projections own the
// precedence/ranking rules; this module only assembles them.

import { SHARED_TERMS } from "../presentation/commandCopy.js";
import type { ChatAggregate } from "../chat/chatTypes.js";
import type { LifecycleState } from "../connection/lifecycle.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import type { DescendantAttention, RootAttentionInput } from "../subagents/attention.js";
import { PRIMARY_STATE_LABELS, disambiguateDirectories, projectCard, projectCounts, resolveTitle } from "./projection.js";
import type { PendingRequest } from "./projection.js";
import type {
  CardConfirmation,
  CardPrimaryState,
  CardSummary,
  ChildRowSummary,
  OverviewPermittedAction,
  OverviewSelection,
  OverviewSnapshot,
  OverviewTurnHealth,
} from "./contract.js";
import type { TurnState } from "../domain/turn.js";
import { nextPromptIds, waitingPromptIds } from "../chat/promptQueue.js";
import { projectionInputOf } from "./rootFacts.js";

/** Browser capability hint: the full shipped
 * card action set. A hint only — the host revalidates every intent, and the
 * browser channel narrows this per root to commands that currently exist
 * (no dead controls). */
export const BROWSER_ROOTS_ACTIONS: readonly OverviewPermittedAction[] = [
  "rename",
  "pin",
  "mark-unread",
  "cancel-turn",
  "restart-request",
  "stop-and-close",
  "new-with-agent",
];

/** Additive browser copy carrier (47-UI-SPEC §17.3): the native renderer's
 * literal keeps its "Earlier sessions live in Agents." sentence. */
export const BROWSER_EMPTY_BODY = SHARED_TERMS.emptyStates.overviewBodyBrowser;

/** One root's host-computed facts, already filtered to live members and in
 * stable creation order. `children`/`descendantSummary` are supplied by the
 * native coordinator; the browser never populates them. */
export type RootFacts = {
  chatId: string;
  agentName: string;
  agentDisplayName: string;
  cwd: string;
  lifecycle: LifecycleState;
  turn: TurnState;
  binding: SessionBinding;
  creatingSession: boolean;
  stopping: boolean;
  pendingRequests: readonly PendingRequest[];
  sessionTitle?: string;
  userTitle?: string;
  historicalTitle?: string;
  pinned?: boolean;
  /** Stable per-host registration ordinal (title fallback rung 4). */
  ordinal: number;
  unread: boolean;
  hasDraft: boolean;
  queued: number;
  scheduled: number;
  /** Work the agent reports as running outside the turn. */
  background: number;
  health?: OverviewTurnHealth;
  /** Newest of the agent's session `updatedAt` and this host's observed
   * live activity; absent = no truthful activity time (no row is rendered). */
  lastActivityAt?: number;
  /** Explicit established session identity; absence is provisional. */
  sessionId?: string;
  /** Native-only additive card facts. */
  children?: readonly ChildRowSummary[];
  descendantSummary?: string;
  /** Native coordinator's live action set; browser default is BROWSER_ROOTS_ACTIONS. */
  permittedActions?: readonly OverviewPermittedAction[];
  /** Native attention generation (browser facts carry none). */
  generation?: number;
  descendants?: readonly DescendantAttention[];
};

type RootSnapshotInput = {
  /** Stable creation order, already filtered to members. */
  roots: readonly RootFacts[];
  selection: OverviewSelection;
  /** Per-root action hint override; absent = the browser action set. */
  selectedActions?: (root: RootFacts) => readonly OverviewPermittedAction[];
  confirmations?: readonly CardConfirmation[];
  /** Additive empty-state copy carrier; absent = the renderer's native literal. */
  emptyBody?: string;
  /** Browser-only detail override; absent = the shared projectCard copy. */
  detailFor?: (root: RootFacts, detail: string | undefined) => string | undefined;
};

function projectedCard(root: RootFacts): { primary: CardSummary["primary"]; detail?: string } {
  return projectCard(projectionInputOf(root));
}

/** Assemble the wire snapshot from roots facts. Mirrors the coordinator's
 * `buildSnapshot` assembly exactly (projectCard per root, disambiguated
 * directory labels, title precedence, projectCounts + subagent segment). */
export function buildRootSnapshot(given: RootSnapshotInput): Omit<OverviewSnapshot, "overviewRev"> {
  const pinned = given.roots.filter((root) => root.pinned === true);
  const input = pinned.length === 0 ? given : { ...given, roots: [...pinned, ...given.roots.filter((root) => root.pinned !== true)] };
  const dirs = disambiguateDirectories(input.roots.map((root) => root.cwd));
  const projected = input.roots.map(projectedCard);
  const cards: CardSummary[] = input.roots.map((root, index) => {
    const card = projected[index];
    const detail = input.detailFor !== undefined
      ? input.detailFor(root, card.detail)
      : card.detail;
    const children = root.children ?? [];
    const pendingRequests = root.pendingRequests
      .filter((request) => request.settled !== true)
      .map((request) => request.kind);
    return {
      chatId: root.chatId,
      title: resolveTitle({
        userTitle: root.userTitle,
        sessionTitle: root.sessionTitle,
        ...(root.historicalTitle !== undefined ? { historicalTitle: root.historicalTitle } : {}),
        fallbackOrdinal: root.ordinal,
      }),
      agentDisplayName: root.agentDisplayName,
      agentKey: root.agentName,
      directoryLabel: dirs[index],
      directoryFull: root.cwd,
      primary: card.primary,
      ...(detail !== undefined ? { detail } : {}),
      unread: root.unread,
      draft: root.hasDraft,
      queued: root.queued,
      ...(root.scheduled > 0 ? { scheduled: root.scheduled } : {}),
      ...(root.background > 0 ? { background: root.background } : {}),
      permittedActions: root.permittedActions ?? input.selectedActions?.(root) ?? BROWSER_ROOTS_ACTIONS,
      ...(root.pinned === true ? { pinned: true as const } : {}),
      ...(root.health !== undefined ? { health: root.health } : {}),
      ...(root.lastActivityAt !== undefined ? { lastActivityAt: root.lastActivityAt } : {}),
      session: root.sessionId !== undefined
        ? { state: "established", sessionId: root.sessionId }
        : { state: "provisional" },
      ...(children.length > 0 ? { children } : {}),
      ...(root.descendantSummary !== undefined ? { descendantSummary: root.descendantSummary } : {}),
      ...(pendingRequests.length > 0 ? { pendingRequests } : {}),
    };
  });
  // A descendant's unresolved request is effective needs-input
  // for its root, so the counts-adjacent Next control is offered.
  const counts = projectCounts(
    input.roots.map((root, index) => ({
      primary: projected[index].primary,
      open: true,
      closing: root.stopping,
      descendantNeedsInput: (root.descendants ?? []).some(wantsInput),
    })),
  );
  // The additive subagents segment — each session once; a
  // grouped idle row is not a session (its children stay counted once).
  const subagents = cards.reduce(
    (n, card) => n + (card.children?.filter((row) => row.idleGroup === undefined).length ?? 0),
    0,
  );
  if (subagents > 0) counts.subagents = subagents;
  return {
    selection: input.selection,
    cards,
    counts,
    ...(input.confirmations !== undefined && input.confirmations.length > 0
      ? { confirmations: input.confirmations }
      : {}),
    ...(input.emptyBody !== undefined ? { emptyBody: input.emptyBody } : {}),
  };
}

export { scheduledPromptCount } from "./rootFacts.js";

/** What stopping this chat would lose, for its card's confirmation. */
export function cardConfirmationOf(
  chatId: string,
  hasDraft: boolean,
  chat: Pick<ChatAggregate, "state" | "queuedProjection"> | undefined,
  question?: number,
): CardConfirmation {
  const background = chat?.state().background.length ?? 0;
  const items = chat?.queuedProjection().items ?? [];
  const queued = waitingPromptIds(items).length;
  const queueNext = nextPromptIds(items).length;
  return {
    chatId,
    hasDraft,
    ...(question !== undefined ? { question } : {}),
    ...(background > 0 ? { background } : {}),
    ...(queued > 0 ? { queued } : {}),
    ...(queueNext > 0 ? { queueNext } : {}),
  };
}

/** Any descendant at any depth with an unresolved request. */
function wantsInput(node: DescendantAttention): boolean {
  return node.pendingRequests > 0 || (node.children ?? []).some(wantsInput);
}

export type RootAttentionSource = {
  chatId: string;
  lifecycle: LifecycleState;
  turn: TurnState;
  binding?: SessionBinding;
  pendingRequests: readonly PendingRequest[];
  unread: boolean;
  descendants?: readonly DescendantAttention[];
};

export type RootAttentionOptions = {
  generation: number;
  creatingSession: boolean;
  stopping: boolean;
  /** Override the derived card primary (an already-projected card). */
  ownPrimary?: CardPrimaryState;
  /** Override the default unsettled-request count. */
  ownPendingRequests?: number;
};

/** The one root attention input assembly shared by the coordinator, the
 * browser roots presentation and the panel attention channel. */
export function rootAttentionInputOf(
  source: RootAttentionSource,
  options: RootAttentionOptions,
): RootAttentionInput {
  const ownPrimary = options.ownPrimary ?? projectCard(projectionInputOf({
    lifecycle: source.lifecycle,
    turn: source.turn,
    ...(source.binding !== undefined ? { binding: source.binding } : {}),
    creatingSession: options.creatingSession,
    stopping: options.stopping,
    pendingRequests: source.pendingRequests,
  })).primary;
  return {
    chatId: source.chatId,
    generation: options.generation,
    ownPrimary,
    ownPendingRequests: options.ownPendingRequests
      ?? source.pendingRequests.filter((request) => request.settled !== true).length,
    ownUnread: source.unread,
    descendants: source.descendants ?? [],
  };
}

/** Attention inputs for next-input traversal — the same root-scoped records
 * the native coordinator feeds `nextInputOwner`. */
export function attentionInputsOf(input: RootSnapshotInput): RootAttentionInput[] {
  return input.roots.map((root) => rootAttentionInputOf(root, {
    generation: root.generation ?? 0,
    creatingSession: root.creatingSession,
    stopping: root.stopping,
  }));
}

/** The shared Chat header projection for one root — the same
 * title/primary-state rules `buildRootSnapshot` applies, so a resume tail can
 * carry it without a second derivation. */
export function headerForRoot(root: RootFacts, directoryLabel: string): import("../wire/protocol.js").ChatHeaderView {
  return {
    title: resolveTitle({
      userTitle: root.userTitle,
      sessionTitle: root.sessionTitle,
      ...(root.historicalTitle !== undefined ? { historicalTitle: root.historicalTitle } : {}),
      fallbackOrdinal: root.ordinal,
    }),
    agent: root.agentDisplayName,
    directoryLabel,
    directory: root.cwd,
    stateWord: PRIMARY_STATE_LABELS[projectedCard(root).primary],
  };
}

/** Pure half: the surviving neighbour of a closing root computed from
 * the creation order captured BEFORE removal — next, else previous, else
 * none (the launcher). */
export function successorOf(order: readonly string[], closingChatId: string): string | undefined {
  const index = order.indexOf(closingChatId);
  if (index < 0) return undefined;
  return order[index + 1] ?? order[index - 1] ?? undefined;
}
