// Overview selection and navigation: the monotonic navigation generation,
// activation provenance, capture handshake, continuation gate, the §7.4
// survivor rule and the launcher prefill.

import { isObjectLike } from "../util/guards.js";
import { mayPresentCompletedChat } from "../application/chatCommands.js";
import { cancelLiveTurn } from "../application/chatCommands.js";
import type { OverviewCoreState } from "./coordinator.js";
import type { OverviewSnapshotApi } from "./overviewSnapshot.js";

export type ActivationOrigin = "panel" | "overview" | "history" | "palette" | "completion" | "attention";

export type OverviewNavigationApi = {
  syncOrder(): void;
  activate(chatId: string, origin?: ActivationOrigin, childId?: string): number | false;
  acceptCapture(reply: unknown): boolean;
  completeActivation(chatId: string): number | false;
  acceptContinuation(chatId: string, generation: number, childId?: string): boolean;
  neighborAfter(chatId: string): string | undefined;
  /** §7.4 multi-close: the nearest chat not being closed around `shownChatId`. */
  survivorFor(closedIds: readonly string[], shownChatId: string): string | undefined;
  selectAfterClose(chatId: string, genAtClose: number): string | undefined;
  launcherPrefill(fromChatId?: string): { agentName: string; cwdDir: string } | undefined;
  cancelTurnOf(chatId: string): boolean;
};

const CAPTURE_KEYS = new Set([
  "t", "chatId", "navigationGeneration", "draft", "anchorItemId", "pinned", "elicitationInputs",
]);

const NO_EXCLUSIONS: ReadonlySet<string> = new Set();

/** The nearest entry that is not in `exclude` — next in order, else previous. */
function neighborIn(order: readonly string[], chatId: string, exclude: ReadonlySet<string>): string | undefined {
  const at = order.indexOf(chatId);
  if (at === -1) return undefined;
  for (let i = at + 1; i < order.length; i += 1) {
    if (!exclude.has(order[i]!)) return order[i];
  }
  for (let i = at - 1; i >= 0; i -= 1) {
    if (!exclude.has(order[i]!)) return order[i];
  }
  return undefined;
}

/** §7.4 survivor selection over a live-order list when several chats close:
 * the nearest chat not in `closedIds` (next in order, else previous). */
export function selectSurvivor(
  order: readonly string[],
  closedIds: readonly string[],
  shownChatId: string,
): string | undefined {
  return neighborIn(order, shownChatId, new Set(closedIds));
}

export function setElicitationInput(
  state: OverviewCoreState,
  chatId: string,
  interactionId: string,
  value: unknown,
): void {
  let inputs = state.elicitationInputs.get(chatId);
  if (inputs === undefined) {
    inputs = new Map();
    state.elicitationInputs.set(chatId, inputs);
  }
  inputs.set(interactionId, value);
}

export function createOverviewNavigation(
  state: OverviewCoreState,
  snap: OverviewSnapshotApi,
): OverviewNavigationApi {
  const { deps } = state;

  // --- Activation / navigation generation ----------------------

  function activate(
    chatId: string,
    origin: ActivationOrigin = "panel",
    childId?: string,
  ): number | false {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) {
      if (state.everKnown.has(chatId)) deps.notify?.("chat.already-closed");
      return false;
    }
    // A child activation validates the OWNING ROOT's
    // announced-child membership — children are never registered as
    // process-owning chats, so this is the only membership there is.
    if (childId !== undefined && !snap.hasRealChild(entry, childId)) {
      return false;
    }
    syncOrder();
    const sameCard = chatId === state.currentId && childId === state.currentChildId;
    const alreadyDisplayed = sameCard && state.displayed(chatId);
    // Request the outgoing chat's freshest UI state BEFORE committing
    // the new selection; tagged with the committing generation so only the
    // matching reply is ever accepted.
    const outgoing = sameCard ? undefined : state.currentId;
    if (outgoing !== undefined && deps.capture !== undefined && deps.registry.get(outgoing) !== undefined) {
      state.pendingCapture = { chatId: outgoing, generation: state.gen + 1 };
      deps.capture.requestOutgoing(outgoing, state.gen + 1);
    } else {
      state.pendingCapture = undefined; // no live capture outstanding (mirrored fallback)
    }
    state.gen += 1;
    state.currentId = chatId;
    state.currentChildId = childId;
    state.lastActiveId = chatId;
    state.everKnown.add(chatId);
    deps.registry.focus(chatId);
    // Activating the already-current card from a CROSS-VIEW entry
    // (overview/history/palette) reveals Chat without rebuilding its
    // transcript or resetting drafts/selection/scroll. Panel-internal
    // re-focus (reload tails, ready replay, the tab strip) and
    // completion replays keep the presentation.
    const crossView = origin === "overview" || origin === "history" || origin === "palette";
    if (!alreadyDisplayed || !crossView) {
      state.view?.activate(
        childId === undefined
          ? { t: "chat", chatId }
          : { t: "child", chatId, childId },
        state.gen,
      );
    }
    snap.publish();
    return state.gen;
  }

  function acceptCapture(reply: unknown): boolean {
    const outstanding = state.pendingCapture;
    if (outstanding === undefined) return false;
    if (!isObjectLike(reply)) return false;
    const r = reply;
    if (r.t !== "chat-capture") return false;
    if (r.chatId !== outstanding.chatId || r.navigationGeneration !== outstanding.generation) return false;
    // UI-state fields ONLY — any action-shaped key rejects the
    // whole reply with zero effects.
    for (const key of Object.keys(r)) {
      if (!CAPTURE_KEYS.has(key)) return false;
    }
    if (r.draft !== undefined && typeof r.draft !== "string") return false;
    if (r.anchorItemId !== undefined && r.anchorItemId !== null && typeof r.anchorItemId !== "string") return false;
    if (r.pinned !== undefined && typeof r.pinned !== "boolean") return false;
    const inputs = r.elicitationInputs;
    if (inputs !== undefined) {
      if (!Array.isArray(inputs)) return false;
      for (const item of inputs) {
        if (!isObjectLike(item) || typeof item.interactionId !== "string") {
          return false;
        }
      }
    }
    if (deps.registry.get(outstanding.chatId) === undefined) return false; // retired meanwhile
    state.pendingCapture = undefined; // one-shot: the matching reply consumed the request
    if (r.draft !== undefined) state.display.setDraft(outstanding.chatId, r.draft);
    if (r.anchorItemId !== undefined || r.pinned !== undefined) {
      state.display.setAnchor(outstanding.chatId, {
        anchorItemId: (r.anchorItemId as string | null | undefined) ?? undefined,
        pinned: r.pinned === true,
      });
    }
    if (Array.isArray(inputs)) {
      for (const item of inputs as { interactionId: string; value: unknown }[]) {
        setElicitationInput(state, outstanding.chatId, item.interactionId, item.value);
      }
    }
    return true;
  }

  function completeActivation(chatId: string): number | false {
    if (deps.registry.get(chatId) === undefined) return false;
    if (!mayPresentCompletedChat(state.currentId, chatId, snap.announcedChildStillLive() ? state.currentChildId : undefined)) {
      snap.publish(); // §12: the card updates; the newer user selection survives
      return false;
    }
    return activate(chatId, "completion");
  }

  function acceptContinuation(chatId: string, generation: number, childId?: string): boolean {
    // The child leg — a continuation pinned to a superseded child or
    // root target (same chat, different target) is stale with zero effects.
    return (
      generation === state.gen &&
      chatId === state.currentId &&
      childId === state.currentChildId &&
      deps.registry.get(chatId) !== undefined
    );
  }

  /** Diff the cached creation order against the live set so removals are
   * detected even when the registry port does not notify (test fakes and
   * wrapped registries) — §7.4 needs the pre-removal neighbor. */
  function syncOrder(): void {
    const entries = snap.liveEntries();
    const live = new Set(entries.map((e) => e.chatId));
    for (let i = 0; i < state.prevOrder.length; i++) {
      const id = state.prevOrder[i];
      if (live.has(id)) continue;
      const neighbor = state.prevOrder[i + 1] ?? state.prevOrder[i - 1];
      state.neighborPreference.set(id, neighbor !== undefined && live.has(neighbor) ? neighbor : undefined);
    }
    state.prevOrder = entries.map((e) => e.chatId);
  }

  function neighborAfter(chatId: string): string | undefined {
    syncOrder();
    const order = snap.liveEntries().map((e) => e.chatId);
    if (!order.includes(chatId)) {
      // Already removed (external close): resolve from the cached creation
      // order captured at the removal event.
      return state.neighborPreference.get(chatId);
    }
    return neighborIn(order, chatId, NO_EXCLUSIONS);
  }

  function survivorFor(closedIds: readonly string[], shownChatId: string): string | undefined {
    syncOrder();
    return selectSurvivor(snap.liveEntries().map((e) => e.chatId), closedIds, shownChatId);
  }

  function selectAfterClose(chatId: string, genAtClose: number): string | undefined {
    // Only a newer selection of a DIFFERENT chat suppresses the survivor
    // rule — panel-internal re-focus of the closing chat itself bumps `gen`
    // (§7.1 reload tails, ready replay) without being a survivor selection.
    if (genAtClose !== state.gen && state.currentId !== chatId) return undefined;
    return neighborAfter(chatId);
  }

  function launcherPrefill(fromChatId?: string): { agentName: string; cwdDir: string } | undefined {
    const source = fromChatId !== undefined ? fromChatId : state.currentId;
    if (source === undefined) return undefined;
    const entry = deps.registry.get(source);
    if (entry === undefined) return undefined;
    return { agentName: entry.agentName, cwdDir: entry.cwd };
  }

  /** Cancellation for the NAMED chat — selection never moves. */
  function cancelTurnOf(chatId: string): boolean {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return false;
    // Capture the live turn identity at action time; the
    // aggregate's guarded cancel revalidates it immediately before effect.
    const cancel = cancelLiveTurn(entry.chat);
    if (!cancel.acted) return false;
    void cancel.accepted;
    return true;
  }

  return {
    syncOrder,
    activate,
    acceptCapture,
    completeActivation,
    acceptContinuation,
    neighborAfter,
    survivorFor,
    selectAfterClose,
    launcherPrefill,
    cancelTurnOf,
  };
}
