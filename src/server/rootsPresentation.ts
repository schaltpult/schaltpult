// The per-connection roots presentation. It assembles
// the browser OverviewSnapshot from runtime-owned ProjectFacts and the shared
// pure projection, and owns only the per-connection transient state the
// browser needs (read state, a stopping set, the pre-removal order). The
// native coordinator stays the native owner — this module never clones it.

import type { ChatHeaderView } from "../wire/protocol.js";
import { provisionalBinding } from "../connection/sessionBinding.js";
import {
  BROWSER_EMPTY_BODY,
  BROWSER_ROOTS_ACTIONS,
  attentionInputsOf,
  buildRootSnapshot,
  headerForRoot,
  type RootFacts,
} from "../agentOverview/rootsProjection.js";
import { disambiguateDirectories, pendingRequestKindsOf, resolveTitle } from "../agentOverview/projection.js";
import type { CardConfirmation, ChildRowSummary, OverviewPermittedAction, OverviewSelection, OverviewSnapshot } from "../agentOverview/contract.js";
import type { RootAttentionInput, RequestOwner } from "../subagents/attention.js";
import { attentionDescendantsOf, descendantSummaryOf } from "../agentOverview/childRows.js";
import type { ProjectRuntime } from "./projectTypes.js";
import { createReadStates, type FirstUnseenChange, type ReadStates } from "./readState.js";

/** The browser's truthful signing-in detail — never a terminal instruction. */
const BROWSER_SIGNING_IN_DETAIL = "Open this conversation to sign in.";

export type RootsPresentationDeps = {
  runtime: Pick<ProjectRuntime, "application" | "titles"> & Partial<Pick<ProjectRuntime, "stores">>;
  /** Catalog display-name fallback; absent = the server-side agent name. */
  displayNameFor?(agentName: string): string | undefined;
  /** Per-connection selection (the focused root); absent = none. */
  selection?(): OverviewSelection;
  /** This connection's own draft exists for the root (never its contents). */
  hasDraft?(chatId: string): boolean;
  /** Pending stop decisions rendered as inline card confirmations. */
  confirmations?(): readonly CardConfirmation[];
  /** Browser action hint; absent = BROWSER_ROOTS_ACTIONS. */
  permittedActions?: readonly OverviewPermittedAction[];
  /** Per-root narrowing of the hint set. Absent = the
   * connection-wide `permittedActions` (then BROWSER_ROOTS_ACTIONS). */
  permittedActionsFor?(root: Pick<RootFacts, "chatId" | "turn" | "binding" | "sessionId">): readonly OverviewPermittedAction[];
  /** The tab context's read model. Absent = a fresh one, so
   * the native/default path is unchanged. */
  readStates?: ReadStates;
  /** This connection's child rows for one root. Absent = the
   * card carries no `children` field (the pre-56 browser output). The presentation passes its own child unread predicate so the
   * rows and their rollups follow this connection's read model. */
  childRows?(chatId: string, unreadOf: (childId: string) => boolean): readonly ChildRowSummary[];
};

export type RootsPresentation = {
  /** The next changed snapshot; undefined = identical to the last one.
   * The channel stamps `overviewRev`, so it is never part of the dedup key. */
  snapshot(): Omit<OverviewSnapshot, "overviewRev"> | undefined;
  /** An append was recorded for a root. */
  noteAppend(chatId: string, revision: number, itemId: string): FirstUnseenChange;
  /** This connection acknowledged up to a revision. */
  ack(chatId: string, revision: number): FirstUnseenChange;
  /** The earliest unseen append after the ack watermark. */
  firstUnseen(chatId: string): FirstUnseenChange["firstUnseen"];
  /** Every append of one child is recorded for this
   * connection, displayed or not. */
  noteChildAppend(chatId: string, childId: string, revision: number, itemId: string): FirstUnseenChange;
  /** This connection acknowledged one child up to a
   * revision. Only that child's own slot moves. */
  ackChild(chatId: string, childId: string, revision: number): FirstUnseenChange;
  /** The earliest unseen append of one child. */
  childFirstUnseen(chatId: string, childId: string): FirstUnseenChange["firstUnseen"];
  /** A stop transaction owns the root's retirement. */
  markStopping(chatId: string): void;
  /** The stop transaction settled without retirement (or failed). */
  settleStopping(chatId: string): void;
  /** Creation order captured by the most recent snapshot — read BEFORE a
   * membership removal so successorOf sees the closing root. */
  order(): readonly string[];
  /** The card title of one live root, with the same precedence the
   * snapshot uses. Undefined when the root is not a member (no title = no
   * notice). */
  titleOf(chatId: string): string | undefined;
  /** The same root's shared Chat header projection; null when
   * the root is not a live member. */
  headerOf(chatId: string): ChatHeaderView | null;
  attention(): readonly RootAttentionInput[];
  lastOwner(): RequestOwner | undefined;
  setLastOwner(owner: RequestOwner): void;
};

export function createRootsPresentation(deps: RootsPresentationDeps): RootsPresentation {
  // The one per-(connection, root) read model. A
  // presentation is not an operation: only an authorized ack clears unread.
  const readStates = deps.readStates ?? createReadStates();
  // The second per-connection read model, keyed by root and
  // child. Root and child slots are disjoint by construction.
  const childReadStates = createReadStates();
  const stopping = new Set<string>();
  const permittedActions = deps.permittedActions ?? BROWSER_ROOTS_ACTIONS;
  let lastOrder: string[] = [];
  let lastJson: string | undefined;
  let lastOwner: RequestOwner | undefined;

  /** Ids never contain a NUL, so the pair is unambiguous. */
  const childKey = (chatId: string, childId: string): string => `${chatId}\u0000${childId}`;

  function rootFacts(): RootFacts[] {
    const application = deps.runtime.application();
    if (application === undefined) return [];
    const titles = deps.runtime.titles();
    return application.facts.all().flatMap((facts) => {
      const entry = application.registry.get(facts.chatId);
      if (entry === undefined) return [];
      const state = entry.chat.state();
      // Child-owned cards never claim the root issued them.
      const pendingRequests = pendingRequestKindsOf(
        facts.pendingInteractions,
        () => entry.chat.pendingInteractions(),
      );
      const userTitle = titles.titleOf(entry.chatId);
      const root: RootFacts = {
        chatId: entry.chatId,
        agentName: entry.agentName,
        agentDisplayName: deps.displayNameFor?.(entry.agentName) ?? entry.agentName,
        cwd: entry.cwd,
        lifecycle: state.lifecycle,
        turn: state.turn,
        binding: state.binding ?? provisionalBinding(),
        // The shared first-send fact rides onStateChange to every connection.
        creatingSession: facts.state?.creatingSession ?? false,
        stopping: stopping.has(entry.chatId),
        pendingRequests,
        ...(userTitle !== undefined ? { userTitle } : {}),
        ...(facts.sessionTitle !== undefined ? { sessionTitle: facts.sessionTitle } : {}),
        pinned: state.sessionId !== undefined && deps.runtime.stores?.().recorder.isPinned?.(entry.agentName, entry.cwd, state.sessionId) === true,
        ordinal: facts.ordinal,
        unread: readStates.unread(entry.chatId),
        // Only the per-connection boolean crosses this boundary.
        hasDraft: deps.hasDraft?.(entry.chatId) ?? false,
        queued: entry.chat.queuedProjection().count,
        background: state.background.length,
        ...(facts.health?.state === "possibly-stalled"
          ? {
              health: {
                state: "possibly-stalled" as const,
                thresholdSeconds: facts.health.thresholdSeconds,
                secondsSinceProgress: facts.health.secondsSinceProgress,
                dismissed: facts.healthDismissed === true,
                generation: state.turnIdentity?.status === "active" ? state.turnIdentity.generation : 0,
                turnToken: state.turnIdentity?.status === "active" ? state.turnIdentity.turnToken : 0,
              },
            }
          : {}),
        ...(state.lastActivityAt !== undefined ? { lastActivityAt: state.lastActivityAt } : {}),
        ...(state.sessionId !== undefined ? { sessionId: state.sessionId } : {}),
      };
      // A per-root callback narrows the hint set to commands that are
      // live for this root. A hint is presentation only — the command
      // authority still revalidates every intent.
      const permitted = deps.permittedActionsFor?.(root) ?? permittedActions;
      const children = deps.childRows?.(
        entry.chatId,
        childId => childReadStates.unread(childKey(entry.chatId, childId)),
      ) ?? [];
      // The browser card carries the same descendant
      // rollup and attention records the native coordinator projects, so
      // next-input and the counts line reach a child owner.
      const descendantSummary = descendantSummaryOf(children);
      const identity = entry.chat.connectionIdentity();
      return [{
        ...root,
        permittedActions: permitted,
        generation: identity?.generation ?? 0,
        ...(children.length > 0 ? { children } : {}),
        ...(descendantSummary !== undefined ? { descendantSummary } : {}),
        ...(children.length > 0 ? { descendants: attentionDescendantsOf(children) } : {}),
      }];
    });
  }

  function snapshot(): Omit<OverviewSnapshot, "overviewRev"> | undefined {
    const roots = rootFacts();
    // Prune per-connection transients for roots that are no longer members.
    const live = new Set(roots.map((root) => root.chatId));
    readStates.prune(live);
    const liveChildren = roots.flatMap((root) =>
      (root.children ?? [])
        .filter((row) => row.idleGroup === undefined)
        .map((row) => childKey(root.chatId, row.childId)));
    childReadStates.prune(liveChildren);
    for (const chatId of [...stopping]) if (!live.has(chatId)) stopping.delete(chatId);
    lastOrder = roots.map((root) => root.chatId);
    const built: Omit<OverviewSnapshot, "overviewRev"> = {
      ...buildRootSnapshot({
        roots,
        selection: deps.selection?.() ?? { t: "none" },
        confirmations: deps.confirmations?.(),
        emptyBody: BROWSER_EMPTY_BODY,
        // The browser signed-in conversation is in this page, not a terminal.
        detailFor: (root, detail) =>
          root.lifecycle.phase === "authenticating" ? BROWSER_SIGNING_IN_DETAIL : detail,
      }),
      // The browser authority refuses overview/child-cancel, so the
      // shared renderer must not build a row control that can never act.
      surface: "browser",
    };
    const json = JSON.stringify(built);
    if (json === lastJson) return undefined;
    lastJson = json;
    return built;
  }

  /** Resolved from the live root facts, not from the last snapshot, so
   * listener order between the facts fan-out and a project event cannot yield
   * a missing title. */
  function titleOf(chatId: string): string | undefined {
    const root = rootFacts().find(facts => facts.chatId === chatId);
    if (root === undefined) return undefined;
    return resolveTitle({
      userTitle: root.userTitle,
      sessionTitle: root.sessionTitle,
      ...(root.historicalTitle !== undefined ? { historicalTitle: root.historicalTitle } : {}),
      fallbackOrdinal: root.ordinal,
    });
  }

  function headerOf(chatId: string): ChatHeaderView | null {
    const roots = rootFacts();
    const index = roots.findIndex(root => root.chatId === chatId);
    if (index < 0) return null;
    const directories = disambiguateDirectories(roots.map(root => root.cwd));
    return headerForRoot(roots[index], directories[index]);
  }

  return {
    snapshot,
    noteAppend: (chatId, revision, itemId) => readStates.noteAppend(chatId, revision, itemId),
    ack: (chatId, revision) => readStates.ack(chatId, revision),
    firstUnseen: (chatId) => readStates.firstUnseen(chatId),
    noteChildAppend: (chatId, childId, revision, itemId) =>
      childReadStates.noteAppend(childKey(chatId, childId), revision, itemId),
    ackChild: (chatId, childId, revision) =>
      childReadStates.ack(childKey(chatId, childId), revision),
    childFirstUnseen: (chatId, childId) => childReadStates.firstUnseen(childKey(chatId, childId)),
    markStopping: (chatId) => { stopping.add(chatId); },
    settleStopping: (chatId) => { stopping.delete(chatId); },
    order: () => [...lastOrder],
    titleOf,
    headerOf,
    attention: () => attentionInputsOf({ roots: rootFacts(), selection: deps.selection?.() ?? { t: "none" } }),
    lastOwner: () => lastOwner,
    setLastOwner: (owner) => { lastOwner = owner; },
  };
}
