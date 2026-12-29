// Overview snapshot publication: full snapshots at a host-monotonic
// overviewRev with equality dedup, the read seams over registry/facts and the
// display-store wrapper whose content mutations publish.

import type { ChatDisplayStore } from "../wire/panelState.js";
import { createEmitter } from "../util/emitter.js";
import { pendingRequestKindsOf, type PendingRequest } from "./projection.js";
import type {
  CardConfirmation,
  ChildRowSummary,
  OverviewPermittedAction,
  OverviewSnapshot,
} from "./contract.js";
import { buildRootSnapshot, cardConfirmationOf, type RootFacts } from "./rootsProjection.js";
import { rootFactsFrom } from "./rootFacts.js";
import type { SubagentTreeView } from "./treeProjection.js";
import {
  descendantAttentionFromRows,
  descendantSummaryOf,
  hasRealChildRow,
  projectChildRows,
} from "./childRows.js";
import type { ChatRegistryEntry } from "../chat/chatRegistry.js";
import type { OverviewCoreState } from "./coordinator.js";

export type OverviewSnapshotApi = {
  ordinalOf(chatId: string): number;
  pendingRequestsOf(entry: ChatRegistryEntry): PendingRequest[];
  permittedActionsOf(entry: ChatRegistryEntry): OverviewPermittedAction[];
  subagentTreeOf(entry: ChatRegistryEntry): SubagentTreeView | undefined;
  childRowsOf(entry: ChatRegistryEntry): readonly ChildRowSummary[];
  hasRealChild(entry: ChatRegistryEntry, childId: string): boolean;
  liveEntries(): ChatRegistryEntry[];
  buildSnapshot(): Omit<OverviewSnapshot, "overviewRev">;
  announcedChildStillLive(): boolean;
  publish(): void;
  refresh(): void;
  snapshot(): OverviewSnapshot;
  subscribe(callback: (snapshot: OverviewSnapshot) => void): () => void;
  retireChat(chatId: string): void;
  dispose(): void;
};

export function createOverviewDisplay(base: ChatDisplayStore, publish: () => void): ChatDisplayStore {
  return {
    draftOf: (id) => base.draftOf(id),
    draftRevisionOf: (id) => base.draftRevisionOf(id),
    setDraft(id: string, text: string) {
      base.setDraft(id, text);
      publish();
    },
    anchorOf: (id) => base.anchorOf(id),
    setAnchor: (id: string, anchor: import("../wire/panelState.js").ChatAnchor) => base.setAnchor(id, anchor),
    attachmentsOf: (id) => base.attachmentsOf(id),
    setAttachments(id: string, attachments) {
      base.setAttachments(id, attachments);
      publish();
    },
    titleOf: (id) => base.titleOf(id),
    setTitle(id: string, title: string | undefined) {
      base.setTitle(id, title);
      publish();
    },
    hasUnread: (id) => base.hasUnread(id),
    flagUnread(id: string, firstItemId: string | null) {
      const changed = base.flagUnread(id, firstItemId);
      if (changed) publish();
      return changed;
    },
    clearUnread(id: string) {
      const first = base.clearUnread(id);
      publish();
      return first;
    },
    isLoading: (id) => base.isLoading(id),
    loadLabelOf: (id) => base.loadLabelOf(id),
    setLoading: (id, up, label) => base.setLoading(id, up, label),
    retainedDraftChars: () => base.retainedDraftChars(),
    retire: (id) => {
      base.retire(id);
      publish();
    },
  };
}

export function createOverviewSnapshot(
  state: OverviewCoreState,
  hooks: { syncOrder(): void },
): OverviewSnapshotApi {
  const { deps, base } = state;
  let ordinalSeq = 0;

  // --- Publication: full snapshots, equality dedup ----------
  let overviewRev = 0;
  let lastJson = "";
  let lastSnapshot: OverviewSnapshot | undefined;
  const subscribers = createEmitter<[OverviewSnapshot]>({ snapshot: false });

  function ordinalOf(chatId: string): number {
    let ordinal = state.ordinals.get(chatId);
    if (ordinal === undefined) {
      ordinal = ++ordinalSeq;
      state.ordinals.set(chatId, ordinal);
    }
    return ordinal;
  }

  function pendingRequestsOf(entry: ChatRegistryEntry): PendingRequest[] {
    return pendingRequestKindsOf(
      deps.facts.chat(entry.chatId)?.pendingInteractions,
      () => entry.chat.pendingInteractions(),
    );
  }

  function permittedActionsOf(entry: ChatRegistryEntry): OverviewPermittedAction[] {
    const turn = entry.chat.state().turn.phase;
    const actions: OverviewPermittedAction[] = ["rename", "mark-unread", "stop-and-close", "new-with-agent"];
    // A pin is remembered for the session.
    if (entry.chat.state().sessionId !== undefined && deps.pinnedOf !== undefined) actions.push("pin");
    if (turn === "running" || turn === "waiting" || turn === "cancelRequested") {
      actions.push("cancel-turn");
    }
    // The confirmed-Restart hint follows the same live-turn truth the
    // Recovery authority itself revalidates (renderer hint only).
    if (turn === "running" || turn === "cancelRequested") {
      actions.push("restart-request");
    }
    return actions;
  }

  /** The read seam — absent on aggregates without a tree. */
  function subagentTreeOf(entry: ChatRegistryEntry): SubagentTreeView | undefined {
    // Child notifications are debounced; navigation must see changes before delivery.
    deps.facts.refresh(entry.chatId);
    return deps.facts.chat(entry.chatId)?.children;
  }

  /** Flat announcement-order child rows with
   * host-computed hidden facts. One rule set serves both hosts — the shared
   * pure projection receives this connection's own expansion/selection. */
  function childRowsOf(entry: ChatRegistryEntry): readonly ChildRowSummary[] {
    return projectChildRows({
      view: subagentTreeOf(entry),
      collapsed: new Set(state.expansion.collapsedOf(entry.chatId)),
      isIdleGroupExpanded: (key) => state.idleGroupExpansion.isExpanded(entry.chatId, key),
      // The selection union is a READ-only input — a row on
      // the path to the currently selected child is never hidden while
      // selected; deselecting re-applies the stored user state.
      selectedChildId: entry.chatId === state.currentId ? state.currentChildId : undefined,
    });
  }

  /** REAL children only — the host-minted `ig:` group rows are
   * announced for the validator's membership gate, but they are never valid
   * targets for selection, branch toggles or child cancellation. */
  function hasRealChild(entry: ChatRegistryEntry, childId: string): boolean {
    return hasRealChildRow(subagentTreeOf(entry), childId);
  }

  /** Live registry entries in facts order (dropping facts without an entry). */
  function liveEntries(): ChatRegistryEntry[] {
    return deps.facts.all().flatMap((facts) => {
      const entry = deps.registry.get(facts.chatId);
      return entry === undefined ? [] : [entry];
    });
  }

  function buildSnapshot(): Omit<OverviewSnapshot, "overviewRev"> {
    const entries = liveEntries();
    const roots: RootFacts[] = entries.map((entry) => {
      const st = entry.chat.state();
      const children = childRowsOf(entry);
      const facts = deps.facts.chat(entry.chatId);
      const userTitle = base.titleOf(entry.chatId);
      const sessionTitle = facts?.sessionTitle ?? entry.chat.sessionTitle();
      // Rung 3: read-only persisted-title input (no
      // timers/IPC/writes; publish's equality dedup guards overviewRev).
      const historicalTitle = st.sessionId !== undefined
        ? deps.historicalTitleOf?.(entry.agentName, entry.cwd, st.sessionId)
        : undefined;
      const descendantSummary = descendantSummaryOf(children);
      return {
        ...rootFactsFrom(entry, {
          ...(userTitle !== undefined ? { userTitle } : {}),
          ...(sessionTitle !== undefined ? { sessionTitle } : {}),
          ordinal: facts?.ordinal ?? ordinalOf(entry.chatId),
          ...(facts?.pendingInteractions !== undefined ? { pendingInteractions: facts.pendingInteractions } : {}),
        }, {
          displayName: deps.agentDisplayName(entry.agentName),
          creatingSession: state.creatingSession.get(entry.chatId) ?? false,
          pinned: st.sessionId !== undefined && deps.pinnedOf?.(entry.agentName, entry.cwd, st.sessionId) === true,
          ...(historicalTitle !== undefined ? { historicalTitle } : {}),
          ...(state.stalledHealth.has(entry.chatId) ? { health: state.stalledHealth.get(entry.chatId) } : {}),
        }),
        stopping: state.closing.has(entry.chatId),
        unread: base.hasUnread(entry.chatId),
        hasDraft: base.draftOf(entry.chatId).length > 0,
        permittedActions: permittedActionsOf(entry),
        // Children ride the card only when the tree has rows (empty — a childless card carries no children/disclosure at all).
        // A waiting subagent counts for "Next input", as in the browser.
        ...(children.length > 0 ? { children, descendants: descendantAttentionFromRows(children) } : {}),
        // The descendant rollup survives collapse
        // and never reports errors.
        ...(descendantSummary !== undefined ? { descendantSummary } : {}),
      };
    });
    const confirmations: CardConfirmation[] =
      state.pendingCloseChatId !== undefined && deps.registry.get(state.pendingCloseChatId) !== undefined
        ? [cardConfirmationOf(
            state.pendingCloseChatId,
            base.draftOf(state.pendingCloseChatId).length > 0,
            deps.registry.get(state.pendingCloseChatId)?.chat,
            state.pendingCloseQuestion,
          )]
        : [];
    return buildRootSnapshot({
      roots,
      selection:
        state.currentId !== undefined && deps.registry.get(state.currentId) !== undefined
          ? state.currentChildId !== undefined && hasRealChild(deps.registry.get(state.currentId)!, state.currentChildId)
            ? { t: "child", chatId: state.currentId, childId: state.currentChildId }
            : { t: "conversation", chatId: state.currentId }
          : { t: "none" },
      ...(confirmations.length > 0 ? { confirmations } : {}),
    });
  }

  /** Is the selected child still an announced member of
   * the focused root's tree? Retirement (generation retire/loss) drops the
   * child from the live tree, so the selection falls back to the root —
   * the snapshot projection, currentChildId and currentTarget all read
   * this ONE membership check and can never disagree. */
  function announcedChildStillLive(): boolean {
    if (state.currentId === undefined || state.currentChildId === undefined) return true; // no child selected — nothing to invalidate
    const entry = deps.registry.get(state.currentId);
    return entry !== undefined && hasRealChild(entry, state.currentChildId);
  }

  function publish(): void {
    hooks.syncOrder(); // keep the cached creation order fresh for §7.4
    const next = buildSnapshot();
    const json = JSON.stringify(next);
    if (json === lastJson) return; // equal content — no bump, no publish
    lastJson = json;
    overviewRev += 1;
    lastSnapshot = { overviewRev, ...next };
    subscribers.emit(lastSnapshot);
  }

  function snapshot(): OverviewSnapshot {
    publish();
    return lastSnapshot ?? { overviewRev, selection: { t: "none" }, cards: [], counts: { open: 0 } };
  }

  function subscribe(callback: (snapshot: OverviewSnapshot) => void): () => void {
    const release = subscribers.on(callback);
    callback(lastSnapshot ?? { overviewRev, selection: { t: "none" as const }, cards: [], counts: { open: 0 } });
    return release;
  }

  function retireChat(chatId: string): void {
    state.ordinals.delete(chatId);
  }

  function dispose(): void {
    subscribers.clear();
  }

  return {
    ordinalOf,
    pendingRequestsOf,
    permittedActionsOf,
    subagentTreeOf,
    childRowsOf,
    hasRealChild,
    liveEntries,
    buildSnapshot,
    announcedChildStillLive,
    publish,
    refresh: publish,
    snapshot,
    subscribe,
    retireChat,
    dispose,
  };
}
