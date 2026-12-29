// S09-F1: one read-only gate table for "may a prompt go on the wire now".
// The direct send path, the queue drain and the host-facing busy fact each
// need the same conditions with a few deliberate differences, named here as
// options instead of copied ladders. Pure: no DOM, no vscode, no node.

import type { LifecycleState } from "../connection/lifecycle.js";
import {
  establishmentError,
  mayCreateSession,
  type SessionBinding,
} from "../connection/sessionBinding.js";
import type { TurnState } from "../domain/turn.js";

export type SendBlockReason =
  | "crashed"
  | "not-started"
  | "binding"
  | "not-ready"
  | "turn-busy"
  | "operation"
  | "rewind";

export type SendGateOwner = {
  readonly sessionId?: string;
  readonly connection?: {
    readonly peer: { readonly protocolVersion?: number };
  };
};

export type SendGateInput = {
  readonly owner: SendGateOwner | undefined;
  /** Whether `owner` is the chat's live generation (ctx.owns). Defaults to owner !== undefined. */
  readonly owns?: boolean;
  readonly state: LifecycleState["phase"];
  readonly binding: SessionBinding;
  readonly turn: TurnState["phase"];
  readonly operation: unknown;
  readonly rewinding: boolean;
  readonly disposed: boolean;
};

/** Named differences between the gate's callers. */
export type SendGateRules = {
  /** `owned`: owner must exist and be owned; `present`: only owner + connection; `ignored`: no owner check. */
  readonly ownership: "owned" | "present" | "ignored";
  /** `ready`: phase must be ready (crashed is diagnosed first); `connecting-only`: only a connecting chat blocks. */
  readonly lifecycle: "ready" | "connecting-only";
  /**
   * `prompt`: the direct send rule (a first-send retry may lazy-create, auth-required blocks);
   * `dispatch`: the stricter drain rule (any establishmentError blocks);
   * `establishment`: only establishmentError (scheduled rows); `none`: skip.
   */
  readonly binding: "prompt" | "dispatch" | "establishment" | "none";
  /** `v1`: v2 agents accept a mid-turn send; `always`: any active turn blocks; `never`: caller checks turn. */
  readonly midTurn: "v1" | "always" | "never";
  readonly operation: boolean;
  readonly rewind: boolean;
  /** `not-started`: a disposed chat blocks; `ignore`: disposed only suppresses the crashed diagnosis. */
  readonly disposed: "not-started" | "ignore";
};

const DEFAULT_RULES: SendGateRules = {
  ownership: "owned",
  lifecycle: "ready",
  binding: "dispatch",
  midTurn: "always",
  operation: true,
  rewind: true,
  disposed: "not-started",
};

/**
 * The send-readiness table. Returns the first reason a prompt may not go on
 * the wire now, or undefined when it may. Order matters for the reasons the
 * direct send path maps to its error text.
 */
export function sendBlockReason(
  input: SendGateInput,
  overrides: Partial<SendGateRules> = {},
): SendBlockReason | undefined {
  const rules: SendGateRules = { ...DEFAULT_RULES, ...overrides };
  const owner = input.owner;
  // A disposed chat no longer diagnoses its old crash; the prompt path skips
  // the crash check there and lets its ownership check decide. The busy fact
  // only watches "connecting" as a lifecycle phase, never a crash.
  if (rules.lifecycle === "ready" && !input.disposed && input.state === "crashed") return "crashed";
  const owned = input.owns ?? owner !== undefined;
  if (rules.ownership === "owned") {
    if (owner === undefined || !owned || owner.connection === undefined) return "not-started";
  } else if (rules.ownership === "present") {
    if (owner === undefined || owner.connection === undefined) return "not-started";
  }
  if (rules.disposed === "not-started" && input.disposed) return "not-started";
  const sessionId = owner?.sessionId;
  if (rules.binding === "prompt") {
    if ((sessionId === undefined && !mayCreateSession(input.binding)) || input.binding.state === "auth-required") {
      return "binding";
    }
  } else if (rules.binding === "dispatch") {
    if (establishmentError(input.binding) !== undefined
      || (sessionId === undefined && !mayCreateSession(input.binding))) {
      return "binding";
    }
  } else if (rules.binding === "establishment") {
    if (establishmentError(input.binding) !== undefined) return "binding";
  }
  if (rules.lifecycle === "ready") {
    if (input.state !== "ready") return "not-ready";
  } else if (input.state === "connecting") {
    return "not-ready";
  }
  if (rules.midTurn !== "never" && input.turn !== "idle") {
    if (rules.midTurn === "always" || owner?.connection?.peer.protocolVersion !== 2) return "turn-busy";
  }
  if (rules.operation && input.operation !== undefined) return "operation";
  if (rules.rewind && input.rewinding) return "rewind";
  return undefined;
}

/** Queue drain requires idle on both protocols; the direct send v2 mid-turn
 * allowance is not a drain allowance. Uses the full canonical rules. */
export function canDrainQueue(input: SendGateInput): boolean {
  return sendBlockReason(input) === undefined;
}

/** The named rule sets each caller uses. */
export const SEND_GATE_RULES = {
  /** promptInner: mid-turn refusal is v1-only; a disposed owner is handled by ownership. */
  prompt: { binding: "prompt", midTurn: "v1", disposed: "ignore" },
  /** mayDispatch: turn idle is checked by the drain itself (next rows may go mid-turn on v2). */
  dispatch: { midTurn: "never" },
  /** busyForSend: connecting counts as busy; any active turn counts. */
  busy: {
    ownership: "ignored",
    lifecycle: "connecting-only",
    binding: "none",
    midTurn: "always",
    operation: true,
    rewind: true,
    disposed: "ignore",
  },
  /** scheduledPrompt sendable: connection, ready and establishment only. */
  scheduled: {
    ownership: "present",
    lifecycle: "ready",
    binding: "establishment",
    midTurn: "never",
    operation: false,
    rewind: false,
    disposed: "ignore",
  },
} as const satisfies Record<string, Partial<SendGateRules>>;
