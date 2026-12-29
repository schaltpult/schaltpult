// Overview attention and lifecycle facts: unread flagging, displayed
// clearing (root and child), the visible/displayed predicates' consumers, the
// next-input owner cycle, close confirmation arming and the Stopping mark.

import { clearChildUnread, nextInputOwner, type DescendantAttention, type RootAttentionInput } from "../subagents/attention.js";
import { childNodeOf } from "../subagents/childNode.js";
import { descendantAttentionFromRows } from "./childRows.js";
import { rootAttentionInputOf } from "./rootsProjection.js";
import type { OverviewCoreState } from "./coordinator.js";
import type { OverviewSnapshotApi } from "./overviewSnapshot.js";
import type { OverviewNavigationApi } from "./overviewNavigation.js";

const flattenDescendants = (nodes: readonly DescendantAttention[]): DescendantAttention[] =>
  nodes.flatMap((node) => [node, ...flattenDescendants(node.children ?? [])]);

export type OverviewAttentionApi = {
  flag(chatId: string, itemId: string | null): void;
  flagInteractionChange(chatId: string): void;
  dropSettledInputs(chatId: string): void;
  markDisplayed(chatId: string): { cleared: boolean; firstItemId: string | null } | null;
  markChildDisplayed(chatId: string, childId: string): boolean;
  /** Clears every root and child; answers the roots that were unread. */
  markAllRead(): string[];
  rootAttentionInputs(): RootAttentionInput[];
  nextInput(): string | false;
  requestClose(chatId: string, question?: number): "confirm" | "closing" | "unknown";
  pendingCloseChatId(): string | undefined;
  settleCloseConfirmation(chatId: string): void;
  beginStopping(chatId: string): boolean;
};

export function createOverviewAttention(
  state: OverviewCoreState,
  snap: OverviewSnapshotApi,
  navigation: OverviewNavigationApi,
): OverviewAttentionApi {
  const { deps, base } = state;

  function flag(chatId: string, itemId: string | null): void {
    if (deps.registry.get(chatId) === undefined) return;
    if (state.display.flagUnread(chatId, itemId)) state.view?.unreadFlagged?.(chatId);
  }

  /** A hidden panel flags only new pending attention, never a settlement. */
  function flagInteractionChange(chatId: string): void {
    if (!state.unseen(chatId)) return;
    if (!state.visible() && (deps.registry.get(chatId)?.chat.pendingInteractions().length ?? 0) === 0) return;
    flag(chatId, null);
  }

  function dropSettledInputs(chatId: string): void {
    const inputs = state.elicitationInputs.get(chatId);
    if (inputs === undefined || inputs.size === 0) return;
    const entry = deps.registry.get(chatId);
    const pendingIds = new Set(
      (entry?.chat.pendingInteractions() ?? []).map((i) => i.interactionId),
    );
    for (const interactionId of [...inputs.keys()]) {
      if (!pendingIds.has(interactionId)) inputs.delete(interactionId);
    }
  }

  function markDisplayed(chatId: string): { cleared: boolean; firstItemId: string | null } | null {
    if (chatId !== state.currentId || !state.visible()) return null;
    // Null = nothing was cleared (not current/hidden); otherwise
    // `cleared` distinguishes "cleared, no anchor item" from "nothing cleared".
    return state.display.clearUnread(chatId);
  }

  // The child's unread clears ONLY when the child
  // transcript is actually displayed under the strict predicate (the pure
  // fold clearChildUnread consumes the same predicate — the root view
  // satisfies nothing here; markDisplayed is never the child path).
  function markChildDisplayed(chatId: string, childId: string): boolean {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return false;
    const rows = snap.childRowsOf(entry);
    if (!rows.some((r) => r.childId === childId)) return false; // announced-child membership
    if (chatId !== state.currentId || state.currentChildId !== childId || !state.displayed(chatId) || !state.visible()) return false;
    const tree = snap.subagentTreeOf(entry);
    const node = childNodeOf(entry.chat, childId);
    if (tree === undefined || node === undefined) return false;
    // The pure fold IS the source of truth for the strict display predicate:
    // its output names exactly the children whose unread cleared, and those
    // slots (only) are written below (presence semantics — clearing DELETES
    // the slot; null means "flagged without an anchor").
    const st = entry.chat.state();
    const pending = snap.pendingRequestsOf(entry);
    // The fold consumes ONE predicate; the early guards above already pinned
    // (chatId === currentId && currentChildId === childId), so this is the
    // same strict displayed-child predicate in its single pure form.
    const childTranscriptDisplayed = (id: string): boolean => id === childId && state.displayed(chatId) && state.visible();
    const clearedTree = clearChildUnread(
      rootAttentionInputOf({
        chatId,
        lifecycle: st.lifecycle,
        turn: st.turn,
        binding: st.binding,
        pendingRequests: pending,
        unread: base.hasUnread(chatId),
        descendants: descendantAttentionFromRows(rows),
      }, {
        generation: state.gen,
        creatingSession: state.creatingSession.get(chatId) ?? false,
        stopping: state.closing.has(chatId),
        // This display-clear site keeps its historical all-requests count.
        ownPendingRequests: pending.length,
      }),
      childTranscriptDisplayed,
    );
    const cleared = flattenDescendants(clearedTree)
      .filter((d) => rows.some((r) => r.childId === d.childId && r.unread) && !d.unread)
      .map((d) => d.childId);
    // The fold's output is the sole driver of the slot writes: exactly the
    // children it cleared (only the displayed child can ever qualify) get
    // their unread slot deleted here.
    if (cleared.includes(childId)) {
      node.setViewState({ unreadMarker: undefined });
      deps.facts.refresh(chatId);
    }
    snap.publish();
    return true;
  }

  function markAllRead(): string[] {
    const cleared: string[] = [];
    for (const entry of snap.liveEntries()) {
      const { chatId } = entry;
      if (base.clearUnread(chatId).cleared) cleared.push(chatId);
      const unread = snap.childRowsOf(entry).filter(row => row.unread && row.idleGroup === undefined);
      for (const row of unread) childNodeOf(entry.chat, row.childId)?.setViewState({ unreadMarker: undefined });
      if (unread.length > 0) deps.facts.refresh(chatId);
    }
    snap.publish();
    return cleared;
  }

  // The §8.2 seam generalizes to RequestOwner — the same
  // stable creation ordering (roots, then descendants pre-order per root)
  // the pure attention module owns.
  function rootAttentionInputs(): RootAttentionInput[] {
    return snap.liveEntries().map((entry) => {
      const st = entry.chat.state();
      const children = snap.childRowsOf(entry);
      const pending = snap.pendingRequestsOf(entry);
      return rootAttentionInputOf({
        chatId: entry.chatId,
        lifecycle: st.lifecycle,
        turn: st.turn,
        binding: st.binding,
        pendingRequests: pending,
        // own* stays strictly root-scoped: child requests never claim the
        // root issued them — they ride the descendants tree only.
        unread: base.hasUnread(entry.chatId),
        descendants: descendantAttentionFromRows(children),
      }, {
        generation: state.gen,
        creatingSession: state.creatingSession.get(entry.chatId) ?? false,
        stopping: state.closing.has(entry.chatId),
      });
    });
  }

  function nextInput(): string | false {
    const owner = nextInputOwner(rootAttentionInputs(), state.lastAttentionOwner);
    if (owner === undefined) return false;
    state.lastAttentionOwner = owner;
    const activated = navigation.activate(owner.chatId, "palette", owner.childId);
    return activated === false ? false : owner.chatId;
  }

  function requestClose(chatId: string, question?: number): "confirm" | "closing" | "unknown" {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return "unknown";
    if (state.closing.has(chatId)) return "closing"; // §10.4: repeat destructive disabled while pending
    state.pendingCloseChatId = chatId;
    state.pendingCloseQuestion = question;
    snap.publish();
    return "confirm";
  }

  function pendingClose(): string | undefined {
    return state.pendingCloseChatId !== undefined && deps.registry.get(state.pendingCloseChatId) !== undefined
      ? state.pendingCloseChatId
      : undefined;
  }

  function settleCloseConfirmation(chatId: string): void {
    if (state.pendingCloseChatId === chatId) {
      state.pendingCloseChatId = undefined;
      state.pendingCloseQuestion = undefined;
      snap.publish();
    }
  }

  function beginStopping(chatId: string): boolean {
    if (deps.registry.get(chatId) === undefined) return false;
    state.closing.add(chatId);
    snap.publish();
    return true;
  }

  return {
    flag,
    flagInteractionChange,
    dropSettledInputs,
    markDisplayed,
    markChildDisplayed,
    markAllRead,
    rootAttentionInputs,
    nextInput,
    requestClose,
    pendingCloseChatId: pendingClose,
    settleCloseConfirmation,
    beginStopping,
  };
}
