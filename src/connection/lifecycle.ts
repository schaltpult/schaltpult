// Subset: lifecycle machine, tracked separately from turn state.
// `auth-required` is a classified state: entered ONLY via the injected
// isAuthIntent predicate, recovered from ONLY by manual reconnect — the
// connection classifies auth errors, it never auto-retries. Pure module: imports types only.


export type LifecycleState =
  | { phase: "initial" }
  | { phase: "connecting" }
  | { phase: "ready" }
  | { phase: "auth-required" }
  | { phase: "authenticating" }
  | { phase: "error" }
  | { phase: "crashed" }
  | { phase: "closed" };

export type LifecycleEvent =
  | { type: "spawnStarted" }
  | { type: "connectionEstablished" }
  | { type: "errorRaised"; error: unknown }
  | { type: "processExited" }
  | { type: "closed" }
  | { type: "manualReconnect" }
  /** A user-visible auth flow started on this chat. */
  | { type: "authInitiated" }
  /** `freshConnection` distinguishes agent-type (same connection resumes) from terminal-type (reconnect follows). */
  | { type: "authSucceeded"; freshConnection: boolean }
  | { type: "authFailed" };

/** The auth-flow events the AuthController may dispatch into a chat. */
export type AuthLifecycleEvent = Extract<
  LifecycleEvent,
  { type: "authInitiated" } | { type: "authSucceeded" } | { type: "authFailed" }
>;

/** Injected so this module stays dependency-free; hosts pass src/util/errors.ts predicates. */
export type LifecycleClassifiers = {
  isAuthIntent(error: unknown): boolean;
};

/** Pure transition. */
export function lifecycleEvent(
  state: LifecycleState,
  event: LifecycleEvent,
  classifiers: LifecycleClassifiers,
): LifecycleState {
  switch (event.type) {
    case "spawnStarted":
      return state.phase === "initial" || state.phase === "crashed" ? { phase: "connecting" } : state;

    case "connectionEstablished":
      return state.phase === "connecting" ? { phase: "ready" } : state;

    case "errorRaised": {
      if (state.phase === "connecting" || state.phase === "ready") {
        return classifiers.isAuthIntent(event.error) ? { phase: "auth-required" } : { phase: "error" };
      }
      return state; // auth-required and error already hold; no transitions out via more errors
    }

    case "processExited":
      return state.phase === "closed" ? state : { phase: "crashed" };

    case "closed":
      return { phase: "closed" };

    case "manualReconnect":
      // The only recovery path out of auth-required / error / closed.
      return state.phase === "auth-required" || state.phase === "error" || state.phase === "closed"
        ? { phase: "connecting" }
        : state;

    case "authInitiated":
      // A re-issued sign-in after a failed method must be able to
      // revive the chat; error is the terminal auth-failure state, not a
      // dead end for another explicit authenticate attempt.
      return state.phase === "auth-required" || state.phase === "error"
        ? { phase: "authenticating" }
        : state;

    case "authSucceeded":
      if (state.phase !== "authenticating") return state;
      return event.freshConnection ? { phase: "connecting" } : { phase: "ready" };

    case "authFailed":
      // Terminal failure closes the chat; error is the terminal
      // non-closed state the closer's `closed` event then supersedes.
      return state.phase === "authenticating" || state.phase === "auth-required"
        ? { phase: "error" }
        : state;
  }
}
