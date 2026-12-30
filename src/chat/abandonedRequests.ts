// Which open requests died with the foreground work that asked them. An agent
// has to withdraw a request nobody waits for any more; one that forgets leaves
// a question that no answer can help, and the chat would need input for ever.
//
// Idle alone proves nothing: background work may go on asking. So only a
// session that said it was blocked (`requires_action`) and then went idle
// without running again has abandoned a request, and only when a single one can
// be meant. A v1 root turn is different: its requests end with it.

import type { PendingInteraction } from "../wire/interactionTypes.js";

type Scope = {
  /** The session said it is blocked, and nothing has moved since. */
  blocked: boolean;
  idle: boolean;
  /** Requests opened since the foreground work began. */
  asked: Set<string>;
};

/** `childId` undefined: the root session. */
export type AbandonedRequests = {
  opened(card: PendingInteraction, childId: string | undefined): void;
  /** Answered or withdrawn: the session is no longer known to be blocked. */
  closed(card: PendingInteraction, childId: string | undefined): void;
  /** A reported work state. Answers the ids of the requests that ended with it. */
  state(childId: string | undefined, state: string): readonly string[];
  /** The root turn began or ended, whoever reported it. Answers what it had asked. */
  turn(active: boolean): readonly string[];
};

/** A website to open (a sign-in to a tool server, say) belongs to the session,
 * not to the work under way. */
const outlivesWork = (card: PendingInteraction): boolean =>
  card.kind === "elicitation" && card.mode === "url";

export function createAbandonedRequests(): AbandonedRequests {
  const scopes = new Map<string | undefined, Scope>();
  function scopeOf(childId: string | undefined): Scope {
    let scope = scopes.get(childId);
    // A subagent that has not said anything yet can already be at work; the
    // root is at work only within a turn.
    if (scope === undefined) scopes.set(childId, scope = { blocked: false, idle: childId === undefined, asked: new Set() });
    return scope;
  }
  function end(scope: Scope): readonly string[] {
    const asked = [...scope.asked];
    scope.asked.clear();
    scope.blocked = false;
    scope.idle = true;
    return asked;
  }
  return {
    opened(card, childId) {
      const scope = scopeOf(childId);
      if (!scope.idle && !outlivesWork(card)) scope.asked.add(card.interactionId);
    },
    closed(card, childId) {
      const scope = scopeOf(childId);
      if (scope.asked.delete(card.interactionId)) scope.blocked = false;
    },
    state(childId, state) {
      const scope = scopeOf(childId);
      if (state === "idle") {
        const { blocked } = scope;
        const asked = end(scope);
        return blocked && asked.length === 1 ? asked : [];
      }
      if (state === "running" || state === "requires_action") {
        scope.idle = false;
        scope.blocked = state === "requires_action";
      }
      return [];
    },
    turn(active) {
      const scope = scopeOf(undefined);
      if (!active) return end(scope);
      scope.idle = false;
      return [];
    },
  };
}
