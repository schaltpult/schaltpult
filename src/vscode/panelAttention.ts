// The host attention channel wiring out of createPanel: one outstanding
// public-API toast per conversation/attention episode, routed through the
// coordinator's activation. Observation is read-only: aggregate pending
// cards, aggregate lifecycle (sign-in) and the coordinator's strict display
// predicate. Reachability is separate: presenter capability and Chat access
// decide retention vs. per-interaction cancellation — hide/recreation/
// dismissal never cancels.

import { createAttentionController, type AttentionController } from "../host/attentionController.js";
import { revalidateOpen } from "../subagents/attention.js";
import { pendingRequestKindsOf, projectCard } from "../agentOverview/projection.js";
import { provisionalBinding } from "../connection/sessionBinding.js";
import { flattenSubagentRows } from "../agentOverview/treeProjection.js";
import type { OverviewCoordinator } from "../agentOverview/coordinator.js";
import type { PanelDeps } from "./panelTypes.js";

export type PanelAttentionPort = {
  readonly deps: Pick<PanelDeps, "registry" | "showAttentionNotification" | "chatRecreatable" | "log">;
  readonly coordinator: OverviewCoordinator;
  panelVisibleNow(): boolean;
  displayedTarget():
    | { chatId: string; childId: string; kind: "child" }
    | { chatId: string; kind: "root" }
    | undefined;
  displayTitle(chatId: string, agentName: string): string;
};

export function createPanelAttention(port: PanelAttentionPort): {
  attention: AttentionController;
  unsubscribe: () => void;
} {
  const { deps, coordinator, panelVisibleNow, displayedTarget, displayTitle } = port;
  const attention = createAttentionController({
    chatIds: () => deps.registry.all().map((e) => e.chatId),
    observe: (chatId) => {
      const entry = deps.registry.get(chatId);
      // Read-only and defensive: a registry entry whose aggregate has not
      // (yet) exposed identity/cards is not observable attention — never a
      // throw inside the publish seam.
      const chat = entry === undefined ? undefined : entry.chat;
      const identity = chat?.connectionIdentity !== undefined ? chat.connectionIdentity() : undefined;
      if (entry === undefined || chat === undefined || identity === undefined) return undefined;
      const state = chat.state !== undefined ? chat.state() : undefined;
      if (state === undefined) return undefined;
      const phase = state.lifecycle.phase;
      const pending = chat.pendingInteractions?.() ?? [];
      // (locked policy: visibility means actually displayed in a
      // VISIBLE Chat): a hidden panel displays nothing, so every request —
      // including the focused chat's single card — is hidden attention.
      const displayed = coordinator.isDisplayed(chatId) && panelVisibleNow();
      // Displayed ids derive from the same view-target
      // predicate the host snapshot uses — never from a count slice.
      const target = displayedTarget();
      const childTarget = target?.kind === "child" ? target : undefined;
      const rootTarget = target?.kind === "root" ? target : undefined;
      const displayedInteractionIds = !displayed
        ? []
        : childTarget !== undefined
          ? pending
              .filter((c) => c.child?.childId === childTarget.childId)
              .slice(0, 1) // The Chat renderer shows ONE active card.
              .map((c) => c.interactionId)
          : rootTarget !== undefined
            ? pending
                .filter((c) => c.child === undefined)
                .slice(0, 1)
                .map((c) => c.interactionId)
            : [];
      return {
        chatId,
        generation: identity.generation,
        requests: pending.length,
        displayedInteractionIds,
        signIn: phase === "auth-required" || phase === "authenticating",
        displayed,
        interactionIds: pending.map((c) => c.interactionId),
      };
    },
    show: deps.showAttentionNotification,
    // Open revalidates the still-pending owner and reveals
    // the OWNING transcript (root or child) through the same activation seam.
    open: (chatId) => {
      const entry = deps.registry.get(chatId);
      const chat = entry?.chat;
      const identity = chat?.connectionIdentity?.();
      if (entry === undefined || identity === undefined || !chat) return false;
      const state = chat.state?.();
      const tree = chat.subagentTree?.();
      const rows = tree ? flattenSubagentRows(tree) : [];
      const pending = chat.pendingInteractions?.() ?? [];
      // Root-scoped requests only — child-owned cards ride the descendants tree.
      const rootPending = pendingRequestKindsOf(undefined, () => pending);
      const outcome = revalidateOpen({
        chatId,
        generation: identity.generation,
        ownPrimary: projectCard({
          lifecycle: state!.lifecycle,
          turn: state!.turn,
          binding: state!.binding ?? provisionalBinding(),
          creatingSession: false,
          stopping: false,
          pendingRequests: rootPending,
        }).primary,
        ownPendingRequests: rootPending.length,
        ownUnread: false,
        descendants: rows.map((r) => ({
          childId: r.childId,
          pendingRequests: r.needsInput ? 1 : 0,
          unread: r.unread,
        })),
      }, identity.generation);
      if (outcome.status === "inert") return false;
      const owner = outcome.owner;
      return owner.childId !== undefined
        ? coordinator.activateChild(chatId, owner.childId) !== false
        : coordinator.activate(chatId, "attention") !== false;
    },
    titleOf: (chatId) => {
      const entry = deps.registry.get(chatId);
      return entry === undefined ? chatId : displayTitle(chatId, entry.agentName);
    },
    chatAccess: (chatId) => deps.chatRecreatable?.(chatId) ?? "available",
    cancelInteraction: (chatId, interactionId, generation) => {
      // Captured-owner rule: only the still-live generation that owns the
      // interaction may cancel it — through its existing tracker.
      const entry = deps.registry.get(chatId);
      const identity = entry?.chat.connectionIdentity();
      if (entry === undefined || identity?.generation !== generation) return false;
      return entry.chat.cancelInteraction(interactionId);
    },
    onPresenterError: (error, chatId) =>
      deps.log.error(`attention: notification presenter failed for ${chatId}: ${String(error)}`),
    log: deps.log,
  });
  const unsubscribe = coordinator.subscribe(() => attention.evaluate());
  return { attention, unsubscribe };
}
