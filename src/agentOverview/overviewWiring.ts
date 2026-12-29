// Overview wiring: the native presentation seam (makeView), the chatService
// events object and the project-facts subscription dispatch.

import type { OutEnvelope } from "../chat/chatTypes.js";
import type { AggregateViewSeams } from "../application/chatService.js";
import { childNodeOf } from "../subagents/childNode.js";
import { assertUnhandled } from "../protocol/intentSurface.js";
import type { CoordinatorStatePayload, OverviewCoreState } from "./coordinator.js";
import type { OverviewSnapshotApi } from "./overviewSnapshot.js";
import type { OverviewNavigationApi } from "./overviewNavigation.js";
import type { OverviewAttentionApi } from "./overviewAttention.js";

export type OverviewWiringApi = {
  makeView(chatId: string): Required<AggregateViewSeams>;
  events: {
    chatRegistered(chatId: string, agentName: string, cwd: string): void;
    loadOverlay(chatId: string, up: boolean, label?: string): void;
  };
  subscribeFacts(): () => void;
};

export function createOverviewWiring(
  state: OverviewCoreState,
  snap: OverviewSnapshotApi,
  navigation: OverviewNavigationApi,
  attention: OverviewAttentionApi,
  hooks: { retire(chatId: string): void },
): OverviewWiringApi {
  const { deps } = state;

  // Native presentation of application-owned facts
  const makeView = (chatId: string): Required<AggregateViewSeams> => ({
      emit: (env: OutEnvelope) => {
        // A mutation the user could not see (unfocused chat
        // OR hidden panel) flags that chat unread; a visible displayed chat
        // gets the live op (R6: rev <= snapshotRev was already rendered).
        // "displayed" also excludes covered views (launcher/consent
        // cover keeps currentId set) — those take the unread branch.
        if (env.chatId === state.currentId && state.displayed(env.chatId) &&
            deps.registry.get(env.chatId) !== undefined && state.visible()) {
          state.view?.delivered(env);
          return;
        }
        if (env.rev > deps.opRouter.revOf(env.chatId)) {
          const itemId =
            env.op.kind === "append"
              ? typeof env.op.item.id === "string"
                ? env.op.item.id
                : null
              : env.op.id;
          attention.flag(env.chatId, itemId);
        }
      },
      onStateChange: (payload: CoordinatorStatePayload) => {
        state.creatingSession.set(chatId, payload.creatingSession);
        if (state.unseen(chatId) && payload.lifecycle.phase !== "closed") {
          attention.flag(chatId, null);
        }
        snap.publish();
        state.view?.onStateChange(chatId, payload);
      },
      onSessionInfo: () => {
        snap.publish();
        state.view?.onSessionInfo(chatId);
      },
      onInteractionsChange: () => {
        attention.dropSettledInputs(chatId); // Resolved/cancelled input is void
        attention.flagInteractionChange(chatId);
        snap.publish();
        state.view?.onInteractionsChange(chatId);
      },
      onQueuedChange: () => {
        snap.publish(); // The card badge follows the queue
        state.view?.onQueuedChange?.(chatId);
      },
      onQueuedDeliveryFailure: (failure) => {
        state.view?.onQueuedDeliveryFailure?.(chatId, failure);
      },
      onSubagentsChange: (change) => {
        // A child
        // state/timeline change flags that child unread on its view-state
        // slot unless THAT child transcript is the currently-displayed
        // target (strict full-target compare — a displayed ROOT view never
        // satisfies a child target, so its children keep flagging).
        const childDisplayed =
          chatId === state.currentId && change.childId === state.currentChildId && state.displayed(chatId) && state.visible();
        if (!childDisplayed) {
          const entry = deps.registry.get(chatId);
          const node = entry === undefined ? undefined : childNodeOf(entry.chat, change.childId);
          // A missing node (not yet materialized) flags nothing here — the
          // next change re-runs the seam; the tree join reads the node slot.
          if (node !== undefined) {
            node.setViewState({ unreadMarker: null });
            deps.facts.refresh(chatId);
          }
        }
        // Child-derived facts republish the snapshot
        // (equality-deduped) — expansion is read-only here, never written,
        // so a user-collapsed branch can never re-expand.
        snap.publish();
        state.view?.onSubagentsChange?.(change);
      },
      onChildOp: (env) => {
        state.view?.onChildOp?.(env);
      },
      onTurnHealth: (health) => {
        // Independent health detail rides the snapshot (hint only —
        // it never touches primary state, counts, unread or selection).
        if (health.state === "possibly-stalled") {
          const identity = deps.registry.get(chatId)?.chat.state().turnIdentity;
          const prior = state.stalledHealth.get(chatId);
          state.stalledHealth.set(chatId, {
            ...health,
            dismissed: prior?.dismissed ?? false,
            generation: identity?.status === "active" ? identity.generation : 0,
            turnToken: identity?.status === "active" ? identity.turnToken : 0,
          });
        } else {
          state.stalledHealth.delete(chatId);
        }
        snap.publish();
        state.view?.onTurnHealth?.(chatId, health);
      },
      onHealthDismissal: (dismissed) => {
        const stall = state.stalledHealth.get(chatId);
        if (dismissed) {
          if (stall !== undefined) state.stalledHealth.set(chatId, { ...stall, dismissed });
        } else if (deps.registry.get(chatId)?.chat.turnHealth().state !== "possibly-stalled") {
          // The episode ended: never project a stale "not dismissed" stall.
          state.stalledHealth.delete(chatId);
        } else if (stall !== undefined) {
          state.stalledHealth.set(chatId, { ...stall, dismissed });
        }
        snap.publish();
        state.view?.onHealthDismissal?.(chatId, dismissed);
      },
      onOptionError: (configId, reason) => {
        state.view?.onOptionError?.(chatId, configId, reason);
      },
    });

  const events = {
      // Registration/focus ordering — the presenter takes over the new
      // chat synchronously while establishment is still in flight.
      chatRegistered: (chatId: string) => {
        if (deps.registry.get(chatId) === undefined) return;
        navigation.activate(chatId);
      },
      loadOverlay: (chatId: string, up: boolean, label?: string) =>
        state.view?.loadOverlay(chatId, up, label),
    };

  function subscribeFacts(): () => void {
    return deps.facts.subscribe((event) => {
      if (event.type === "membership") {
        const before = state.prevOrder;
        navigation.syncOrder();
        const live = new Set(event.chatIds);
        for (const chatId of event.chatIds) state.everKnown.add(chatId);
        for (const chatId of before) if (!live.has(chatId)) hooks.retire(chatId);
        if (state.lastActiveId !== undefined && !live.has(state.lastActiveId)) state.lastActiveId = undefined;
        if (state.pendingCloseChatId !== undefined && !live.has(state.pendingCloseChatId)) {
          state.pendingCloseChatId = undefined;
          state.pendingCloseQuestion = undefined;
        }
        snap.publish();
        return;
      }
      if (event.type === "registered") { events.chatRegistered(event.chatId); return; }
      if (event.type === "overlay") { events.loadOverlay(event.chatId, event.up, event.label); return; }
      // The pre-retirement announcement is channel-owned retention; the
      // overview/panel keeps only its own presentation facts.
      if (event.type === "stopping") return;
      const target = makeView(event.chatId);
      switch (event.seam) {
        case "emit": target.emit(...event.args); break;
        case "onStateChange": target.onStateChange(...event.args); break;
        case "onSessionInfo": target.onSessionInfo(...event.args); break;
        case "onInteractionsChange": target.onInteractionsChange(); break;
        case "onQueuedChange": target.onQueuedChange(...event.args); break;
        case "onQueuedDeliveryFailure": target.onQueuedDeliveryFailure(...event.args); break;
        case "onSubagentsChange": target.onSubagentsChange(...event.args); break;
        case "onChildOp": target.onChildOp(...event.args); break;
        case "onTurnHealth": target.onTurnHealth(...event.args); break;
        case "onHealthDismissal": target.onHealthDismissal(...event.args); break;
        case "onOptionError": target.onOptionError(...event.args); break;
        default: return assertUnhandled(event);
      }
    });
  }

  return { makeView, events, subscribeFacts };
}
