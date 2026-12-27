// Agent-initiated client request shapes: the pending-interaction cards and the
// aggregate seams the wire handlers call. A leaf module, so the permission and
// elicitation handlers do not import connection.ts.

import type { TrackOptions, TrackedRequest } from "../chat/requestTracker.js";
import type { SessionUpdateParams } from "../protocol/normalized.js";
import type { ElicitationUnconstructableReason } from "../presentation/elicitationForm.js";
import type { ElicitationFieldView, UrlWarning } from "../wire/protocol.js";
import type { PermissionFacts } from "./rawPermissionRequests.js";
import type { RequestIdKind, RequestOwnerScope } from "../subagents/interactions.js";

// --- Agent-initiated client requests --------------------------------

/** One button on a pending permission card (host-captured, never re-sent raw). */
export type PermissionOptionView = { optionId: string; name: string; kind: string };

/** Guarded `ToolCallLocation` (untrusted agent payload). */
export type PermissionLocationView = { path: string; line?: number };

/** A pending interaction the wire handler asks the aggregate to register. */
export type RegisterPendingInteraction =
  | {
      kind: "permission";
      requestId: string;
      wireRequestId?: string | number;
      /** Present iff the request's session id resolved
       * to an announced child — the card is child-owned from creation. */
      child?: { childId: string; childSessionId: string; idKind: RequestIdKind };
      title: string;
      toolKind: string;
      /** Host-stringified rawInput summary, bounded for the wire. */
      rawInput: string;
      locations: PermissionLocationView[];
      options: PermissionOptionView[];
      /** What an "always allow" rule may look at, from the unparsed frame.
       * Absent: no rule applies. Never sent to a view. */
      facts?: PermissionFacts;
    }
  | {
      kind: "elicitation";
      requestId: string;
      wireRequestId?: string | number;
      /** Child identity for child-owned elicitations. */
      child?: { childId: string; childSessionId: string; idKind: RequestIdKind };
      mode: string;
      message: string;
      /** form mode: host-parsed schema fields (the mapping lives host-side). */
      fields?: ElicitationFieldView[];
      required?: string[];
      /** form mode: required names with no renderable control (accept blocked). */
      unsupportedRequired?: string[];
      /** form mode: no accept path exists — Decline/Cancel only. */
      unconstructable?: ElicitationUnconstructableReason;
      /** url mode: full URL plus host-precomputed display/safety parts. */
      url?: string;
      urlHost?: string;
      urlOpenable?: boolean;
      /** url mode: host-computed safety facts; wording stays in the renderer. */
      urlWarnings?: readonly UrlWarning[];
      /** url mode: the ACP elicitationId (opaque, completion matching only). */
      elicitationId?: string;
    };

export type AgentRequestScope =
  | { state: "retired" }
  | { state: "request-only" }
  /** Session-scoped with optional announced-child
   * resolution — childId is present iff sessionId is an announced child. */
  | { state: "session"; sessionId: string; childId?: string }
  /** The request names a session that is neither the owning root nor
   * an announced child — fails closed with -32602 (no card, no tracking). */
  | { state: "unknown-session" };

/** `card`: what the user sees; without one the request has no visible form. */
export type OpenRequestOptions<R> = Omit<TrackOptions<R>, "onDismiss" | "turnScoped"> & {
  card?: RegisterPendingInteraction;
};

/** The aggregate seams the wire handlers need (subset of ChatHooks). */
export type AgentRequestPort = {
  /** Receives the request's incoming sessionId (when present) so the
   * aggregate can resolve root-or-announced-child at the single choke point. */
  requestScope(incomingSessionId?: unknown): AgentRequestScope;
  onUpdate(params: SessionUpdateParams): void;
  /** `auth/status_update`: connection-wide, so it names no session. */
  authStatusUpdated?(status: unknown): void;
  /** `quota/status_update`: connection-wide too. */
  quotaStatusUpdated?(status: unknown): void;
  /** Opens an agent request: the card the user sees and the answer the agent
   * waits for are one unit. The scope keys it by its owner, so a request of
   * another owner with the same id never collides. */
  openRequest<R>(requestId: string | number, options: OpenRequestOptions<R>, scope?: RequestOwnerScope): TrackedRequest<R>;
  /** Elicitation/complete notification — opaque id, matched
   * by the aggregate against its tracked cards; unknown ids are ignored. */
  completeElicitation?(elicitationId: string): void;
};

/** Hooks for the permission handler — counts only, never content. */
export type AgentRequestEvents = {
  permissionRequested?(requestId: number | undefined): void;
  permissionResponded?(outcome: "responded" | "error"): void;
};
