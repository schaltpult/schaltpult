// Protocol-neutral `session/request_permission` tail: the version-specific
// handler describes the card, this opens the request and maps its end onto the
// pending response.

import type { AgentRequestEvents, AgentRequestPort, RegisterPendingInteraction } from "../connection/agentRequestTypes.js";
import type { RequestOwnerScope } from "../subagents/interactions.js";

/** The host ports the permission tail needs. */
export type PermissionRequestHooks = Pick<AgentRequestPort, "openRequest">;

export type PermissionRequest<R> = {
  /** Reads the agent's untrusted payload; a throw answers this request cancelled. */
  card: () => Omit<Extract<RegisterPendingInteraction, { kind: "permission" }>, "kind" | "requestId" | "wireRequestId">;
  requestId: string | number | null;
  signal: AbortSignal | undefined;
  scope: RequestOwnerScope;
  resolve: (response: R) => void;
};

/** `R` is the version's `RequestPermissionResponse`; the outcome vocabulary
 * differs (v2 adds its custom-action variant), so the handler supplies it. */
export function openPermissionRequest<R extends { outcome: { outcome: string } }>(
  hooks: PermissionRequestHooks,
  events: AgentRequestEvents,
  request: PermissionRequest<R>,
): void {
  const requestId = String(request.requestId);
  try {
    const card: RegisterPendingInteraction = {
      kind: "permission",
      requestId,
      wireRequestId: request.requestId ?? requestId,
      ...request.card(),
    };
    events.permissionRequested?.(typeof request.requestId === "number" ? request.requestId : undefined);
    hooks.openRequest<R>(requestId, {
      card,
      responder: {
        respond: (response) => {
          events.permissionResponded?.("responded");
          request.resolve(response);
        },
        respondWithError: (error) => {
          events.permissionResponded?.("error");
          request.resolve({ outcome: { outcome: "cancelled" }, _err: error } as R & { _err: unknown });
        },
      },
      cancelledResult: { outcome: { outcome: "cancelled" } } as R,
      signal: request.signal,
      onAbort: "cancelled",
    }, request.scope);
  } catch {
    // This card failed: exactly this request ends cancelled, no other one is touched.
    events.permissionResponded?.("error");
    request.resolve({ outcome: { outcome: "cancelled" } } as R);
  }
}
