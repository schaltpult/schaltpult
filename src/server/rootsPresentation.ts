// The per-connection roots presentation. It assembles
// the browser OverviewSnapshot from runtime-owned ProjectFacts and the shared
// pure projection, and owns only the per-connection transient state the
// browser needs (read state, a stopping set, the pre-removal order). The
// native coordinator stays the native owner — this module never clones it.

import type { ChatHeaderView } from "../wire/protocol.js";
import {
  BROWSER_EMPTY_BODY,
  BROWSER_ROOTS_ACTIONS,
  attentionInputsOf,
  buildRootSnapshot,
  headerForRoot,
  type RootFacts,
} from "../agentOverview/rootsProjection.js";
import { disambiguateDirectories, resolveTitle } from "../agentOverview/projection.js";
import type { CardConfirmation, ChildRowSummary, OverviewPermittedAction, OverviewSelection, OverviewSnapshot } from "../agentOverview/contract.js";
import type { RootAttentionInput, RequestOwner } from "../subagents/attention.js";
import { descendantAttentionFromRows, descendantSummaryOf } from "../agentOverview/childRows.js";
import type { ProjectRuntime } from "./projectTypes.js";
import { browserDetailFor, sharedRootFacts } from "./rootChatFacts.js";
import { createReadStates, type FirstUnseenChange, type ReadStates } from "./readState.js";
import type { SharedReadStates } from "./sharedReadStates.js";
import { chatChildKey } from "../util/chatChildKey.js";

type RootsPresentationDeps = {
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
  /** The project's shared read state; the project feed of the other projects
   * reads the same flags. Absent = the presentation stands alone. */
  sharedReadStates?: SharedReadStates;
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
  /** The user put the chat aside; `opened` takes it back. */
  markUnread(chatId: string): void;
  opened(chatId: string): void;
  /** Every root and child up to now; answers the roots that lost their marker. */
  markAllRead(): string[];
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
  const sharedReadStates = deps.sharedReadStates;
  // The second per-connection read model, keyed by root and
  // child. Root and child slots are disjoint by construction.
  const childReadStates = createReadStates();
  const stopping = new Set<string>();
  const permittedActions = deps.permittedActions ?? BROWSER_ROOTS_ACTIONS;
  let lastOrder: string[] = [];
  let lastJson: string | undefined;
  let lastOwner: RequestOwner | undefined;

  function rootFacts(): RootFacts[] {
    return sharedRootFacts(deps.runtime, deps.displayNameFor).map(({ entry, facts }) => {
      const root: RootFacts = {
        ...facts,
        stopping: stopping.has(entry.chatId),
        unread: readStates.unread(entry.chatId),
        // Only the per-connection boolean crosses this boundary.
        hasDraft: deps.hasDraft?.(entry.chatId) ?? false,
      };
      // A per-root callback narrows the hint set to commands that are
      // live for this root. A hint is presentation only — the command
      // authority still revalidates every intent.
      const permitted = deps.permittedActionsFor?.(root) ?? permittedActions;
      const children = deps.childRows?.(
        entry.chatId,
        childId => childReadStates.unread(chatChildKey(entry.chatId, childId)),
      ) ?? [];
      // The browser card carries the same descendant
      // rollup and attention records the native coordinator projects, so
      // next-input and the counts line reach a child owner.
      const descendantSummary = descendantSummaryOf(children);
      const identity = entry.chat.connectionIdentity();
      return {
        ...root,
        permittedActions: permitted,
        generation: identity?.generation ?? 0,
        ...(children.length > 0 ? { children } : {}),
        ...(descendantSummary !== undefined ? { descendantSummary } : {}),
        ...(children.length > 0 ? { descendants: descendantAttentionFromRows(children) } : {}),
      };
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
        .map((row) => chatChildKey(root.chatId, row.childId)));
    childReadStates.prune(liveChildren);
    for (const chatId of [...stopping]) if (!live.has(chatId)) stopping.delete(chatId);
    lastOrder = roots.map((root) => root.chatId);
    const built: Omit<OverviewSnapshot, "overviewRev"> = {
      ...buildRootSnapshot({
        roots,
        selection: deps.selection?.() ?? { t: "none" },
        confirmations: deps.confirmations?.(),
        emptyBody: BROWSER_EMPTY_BODY,
        detailFor: browserDetailFor,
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
    ack: (chatId, revision) => {
      const change = readStates.ack(chatId, revision);
      sharedReadStates?.ack(chatId, revision);
      return change;
    },
    markUnread: (chatId) => {
      readStates.markUnread(chatId);
      sharedReadStates?.markUnread(chatId);
    },
    opened: (chatId) => {
      readStates.opened(chatId);
      sharedReadStates?.opened(chatId);
    },
    markAllRead: () => {
      childReadStates.readAll();
      const cleared = readStates.readAll();
      sharedReadStates?.readAll();
      return cleared;
    },
    firstUnseen: (chatId) => readStates.firstUnseen(chatId),
    noteChildAppend: (chatId, childId, revision, itemId) =>
      childReadStates.noteAppend(chatChildKey(chatId, childId), revision, itemId),
    ackChild: (chatId, childId, revision) => {
      const change = childReadStates.ack(chatChildKey(chatId, childId), revision);
      sharedReadStates?.ackChild(chatId, childId, revision);
      return change;
    },
    childFirstUnseen: (chatId, childId) => childReadStates.firstUnseen(chatChildKey(chatId, childId)),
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
