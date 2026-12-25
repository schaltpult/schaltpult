// The host attention controller. Owns the
// per-conversation notification channel: one outstanding public-API
// notification promise per chat, a separate current attention episode, and
// captured lightweight identity tokens (chatId / connection generation /
// episode number) — never request, resolver or aggregate objects.
//
// Locked policy (phase 08 CONTEXT):
// - One outstanding toast per conversation; bursts never replace or stack it.
// - Toast copy carries conversation identity + a SNAPSHOT request count only;
//   live counts stay in the overview/cards (no raw content).
// - An episode begins when actionable attention appears and ends only when it
//   clears or the owning generation retires — never on dismissal, navigation
//   or count changes. Dismissal marks the episode offered (suppression).
// - The outstanding chat slot is held until the public promise resolves or
//   rejects — never until attention settles or the toast visually fades (the
//   public API offers no close/update contract). Logical retirement invalidates
//   Open authority immediately but cannot close a native toast.
// - On settlement, exactly one newer hidden unoffered episode is offered, if
//   still current and live.
// - Open revalidates membership, generation and episode BEFORE activation;
// presenter throws/rejects are reported, never dismissal.
//
// Pure host module: no vscode imports — the public showInformationMessage
// adapter is injected by the composition root.

import type { Log } from "../util/log.js";

export const OPEN_ACTION = "Open conversation";

/** Read-only observation of one chat's authoritative attention state. */
export type ChatAttention = {
  chatId: string;
  /** Immutable connection-generation of the owning aggregate right now. */
  generation: number;
  /** Outstanding actionable requests (permission/elicitation cards). */
  requests: number;
  /** The ids of the requests ACTUALLY displayed in the visible Chat
   * (the renderer shows one active card — queued forms and other
   * view targets' cards are hidden; the list is capped at one entry). */
  displayedInteractionIds: readonly string[];
  /** Chat sign-in attention (auth-required / actively signing in). */
  signIn: boolean;
  /** Strict display predicate: actually displayed in a visible Chat. */
  displayed: boolean;
  /** Pending interaction ids in queue order — reachability targets. */
  interactionIds: readonly string[];
};

export type AttentionPorts = {
  /** Live member chatIds (creation order). */
  chatIds(): readonly string[];
  /** Read-only observation; undefined = not a live member. */
  observe(chatId: string): ChatAttention | undefined;
  /** The installed public notification API (message, actions) → chosen
   * action or undefined on dismissal. May throw or reject. Absent adapter
   *  = notifications unavailable, an explicit state — never a silent
   * default to cancel. */
  show?(message: string, actions: readonly string[]): Promise<string | undefined>;
  /** Coordinator activation for a revalidated Open; false = not a member. */
  open(chatId: string): boolean;
  /** Display title for toast copy — conversation identity only. */
  titleOf(chatId: string): string;
  /** Can a Chat surface be reached/recreated for this chat at all?
   * Registered-recreatable is NOT proof of display — it is access, separate
   * from the strict display predicate. */
  chatAccess(chatId: string): "available" | "unavailable";
  /** Cancel ONE interaction through the OWNING generation's existing
   * tracker (captured-owner check included); never a tracker.teardown. */
  cancelInteraction(chatId: string, interactionId: string, generation: number): boolean;
  /** Presenter failure sink (documented throw/reject only — never native
   * filtering or visual fade). */
  onPresenterError(error: unknown, chatId: string): void;
  log: Log;
};

export type AttentionController = {
  /** Event-driven re-evaluation; idempotent, safe on any seam event. */
  evaluate(): void;
  /** Inspection: chats whose notification promise is still outstanding. */
  outstanding(): readonly { chatId: string; episode: number }[];
  /** All continuations become inert; no native toast is closed. */
  dispose(): void;
};

type ChatSlot = {
  episode: number;
  present: boolean;
  /** The generation the current episode was observed under. */
  episodeGeneration: number | undefined;
  /** Episode number already offered (dismissed or clicked) — suppressed. */
  offered: number | undefined;
  /** Episode already log-reported as retained (no log spam). */
  retentionLogged: number | undefined;
  /** Held until the public promise settles; {episode, generation} tokens only. */
  outstanding: { episode: number; generation: number } | undefined;
};

export function createAttentionController(ports: AttentionPorts): AttentionController {
  const slots = new Map<string, ChatSlot>();
  let disposed = false;

  const slotOf = (chatId: string): ChatSlot => {
    let slot = slots.get(chatId);
    if (slot === undefined) {
      slot = { episode: 0, present: false, episodeGeneration: undefined, offered: undefined, retentionLogged: undefined, outstanding: undefined };
      slots.set(chatId, slot);
    }
    return slot;
  };

  function toastMessage(obs: ChatAttention): string {
    const title = ports.titleOf(obs.chatId);
    if (obs.signIn) {
      return obs.requests > 0
        ? `${title}: sign-in required — ${obs.requests} request(s) waiting`
        : `${title}: sign-in required`;
    }
    const one = obs.requests === 1;
    return `${title}: ${obs.requests} ${one ? "request needs" : "requests need"} your answer`;
  }

  /** Offer through the public presenter. Returns false when the adapter is
   * absent (configured unavailability — reported, not thrown). Throws
   * propagate to the caller for the reachability decision. */
  function offer(chatId: string, slot: ChatSlot, obs: ChatAttention): boolean {
    if (ports.show === undefined) return false;
    slot.outstanding = { episode: slot.episode, generation: obs.generation };
    const captured = { episode: slot.episode, generation: obs.generation };
    let promise: Promise<string | undefined>;
    try {
      promise = ports.show(toastMessage(obs), [OPEN_ACTION]);
    } catch (error) {
      // Presenter failure ≠ dismissal: the slot is released without marking
      // the episode offered; the caller applies the reachability decision.
      if (slot.outstanding.episode === captured.episode) slot.outstanding = undefined;
      ports.onPresenterError(error, chatId);
      throw error;
    }
    slot.retentionLogged = undefined;
    void promise.then(
      (choice) => settle(chatId, captured, choice),
      (error) => {
        const live = slots.get(chatId);
        if (live !== undefined && live.outstanding?.episode === captured.episode) live.outstanding = undefined;
        ports.onPresenterError(error, chatId);
        // Delayed reachability change: recheck the CURRENT request/generation
        // before any effect; never a blanket teardown.
        if (live !== undefined && ports.chatAccess(chatId) === "unavailable") {
          cancelUnreachable(chatId, captured);
        }
      },
    );
    return true;
  }

  /** Cancel the chat's unreachable hidden interactions through the
   * owning generation's tracker, one interaction at a time. `captured` is
   * required on delayed paths (a rejection landing after the world moved):
   * the episode AND generation observed at offer time must still be current. */
  function cancelUnreachable(chatId: string, captured?: { episode: number; generation: number }): void {
    if (disposed) return;
    const slot = slots.get(chatId);
    const obs = ports.observe(chatId);
    if (slot === undefined || obs === undefined) return;
    if (captured !== undefined && (slot.episode !== captured.episode || obs.generation !== captured.generation)) return;
    if (!slot.present) return; // episode ended — nothing is unreachable
    const shown = new Set(obs.displayed ? obs.displayedInteractionIds : []);
    const hidden = obs.interactionIds.filter((id) => !shown.has(id));
    if (hidden.length === 0) {
      if (slot.retentionLogged !== slot.episode) {
        slot.retentionLogged = slot.episode;
        ports.log.warn(`attention: ${chatId} attention is unreachable and has no cancellable request`);
      }
      return;
    }
    for (const interactionId of hidden) {
      ports.cancelInteraction(chatId, interactionId, obs.generation);
    }
    ports.log.warn(`attention: ${chatId} is unreachable on every surface — cancelled ${hidden.length} hidden request(s)`);
  }

  function settle(chatId: string, captured: { episode: number; generation: number }, choice: string | undefined): void {
    const slot = slots.get(chatId);
    if (slot === undefined || disposed) return;
    if (slot.outstanding?.episode === captured.episode) slot.outstanding = undefined;
    slot.offered = captured.episode; // click or dismissal both consume the episode
    if (choice === OPEN_ACTION) tryOpen(chatId, captured);
    evaluateChat(chatId); // offer a newer unoffered episode, once
  }

  function tryOpen(chatId: string, captured: { episode: number; generation: number }): void {
    const slot = slots.get(chatId);
    const obs = ports.observe(chatId);
    if (slot === undefined || obs === undefined) return;
    if (slot.episode !== captured.episode || !slot.present) return; // episode ended
    if (obs.generation !== captured.generation) return; // replaced connection
    if (ports.open(chatId) === false) ports.log.warn(`attention: Open ignored — ${chatId} is no longer open`);
  }

  function evaluateChat(chatId: string): void {
    if (disposed) return;
    const slot = slots.get(chatId);
    const obs = ports.observe(chatId);
    if (obs === undefined) {
      // Retired member: end the episode, keep only a lightweight token while
      // a promise is outstanding so its continuation stays inert-but-safe.
      if (slot === undefined) return;
      if (slot.present) {
        slot.present = false;
        slot.episode += 1;
        slot.episodeGeneration = undefined;
      }
      if (slot.outstanding === undefined) slots.delete(chatId);
      return;
    }
    const present = obs.requests > 0 || obs.signIn;
    // A generation change retires the current episode even if attention
    // appears continuous — the old episode's authority ended.
    if (slot !== undefined && slot.present && slot.episodeGeneration !== undefined && slot.episodeGeneration !== obs.generation) {
      slot.present = false;
      slot.episode += 1;
    }
    const live = slot ?? slotOf(chatId);
    if (present) {
      if (!live.present) {
        live.present = true;
        live.episode += 1;
        live.episodeGeneration = obs.generation;
      }
      const shownCount = obs.displayed ? obs.displayedInteractionIds.length : 0;
      const hiddenAttention = obs.requests > shownCount || (obs.signIn && !obs.displayed);
      if (hiddenAttention && live.offered !== live.episode && live.outstanding === undefined) {
        if (ports.show !== undefined) {
          try {
            offer(chatId, live, obs);
          } catch {
            // Synchronous presenter failure: with a remaining surface the
            // request is retained (reported above); only no-surface cancels.
            if (ports.chatAccess(chatId) === "unavailable") cancelUnreachable(chatId);
          }
        } else if (ports.chatAccess(chatId) === "available") {
          // No presenter (configured absence): retain every request — the
          // overview attention remains the live view. Never a permission timeout.
          if (live.retentionLogged !== live.episode) {
            live.retentionLogged = live.episode;
            ports.log.warn(`attention: notifications unavailable for ${chatId} — requests retained`);
          }
        } else {
          cancelUnreachable(chatId);
        }
      }
    } else if (live.present) {
      live.present = false;
      live.episode += 1;
      live.episodeGeneration = undefined;
    }
    if (!live.present && live.outstanding === undefined) {
      // No attention, nothing outstanding: the record carries no authority.
      slots.delete(chatId);
    }
  }

  return {
    evaluate() {
      if (disposed) return;
      const members = ports.chatIds();
      for (const chatId of members) evaluateChat(chatId);
      // Prune records for chats that left the registry with nothing outstanding.
      for (const chatId of [...slots.keys()]) {
        if (!members.includes(chatId)) evaluateChat(chatId);
      }
    },
    outstanding() {
      return [...slots.entries()]
        .filter(([, slot]) => slot.outstanding !== undefined)
        .map(([chatId, slot]) => ({ chatId, episode: slot.episode }));
    },
    dispose() {
      disposed = true;
      slots.clear(); // every captured continuation goes inert
    },
  };
}
