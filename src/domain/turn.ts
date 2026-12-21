// Plain turn data shared by the chat machine and the projections that display it.

export type TurnState =
  | { phase: "idle" }
  | { phase: "running" }
  | { phase: "waiting"; pending: number }
  | { phase: "cancelRequested"; pending: number };

/** Explicit active/absent identity of the current turn. */
export type TurnIdentity =
  | { status: "active"; generation: number; turnToken: number }
  | { status: "absent" };
