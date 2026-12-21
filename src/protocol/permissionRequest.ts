// Protocol-neutral `session/request_permission` tail: after the
// version-specific handler has built and registered the card, this tracks the
// request and maps the tracker's callbacks onto the pending response.

import type { AgentRequestEvents, AgentRequestPort } from "../connection/agentRequestTypes.js";
import type { RequestOwnerScope } from "../subagents/interactions.js";

/** The host ports the permission tail needs. */
export type PermissionRequestHooks = Pick<AgentRequestPort, "trackAgentRequest" | "dismissInteraction">;

export type PermissionRequest<R> = {
  requestId: string | number | null;
  signal: AbortSignal | undefined;
  scope: RequestOwnerScope;
  resolve: (response: R) => void;
};

/** `R` is the version's `RequestPermissionResponse`; the outcome vocabulary
 * differs (v2 adds its custom-action variant), so the handler supplies it. */
export function trackPermissionRequest<R extends { outcome: { outcome: string } }>(
  hooks: PermissionRequestHooks,
  events: AgentRequestEvents,
  request: PermissionRequest<R>,
): void {
  events.permissionRequested?.(
    typeof request.requestId === "number" ? request.requestId : undefined,
  );
  hooks.trackAgentRequest<R>(String(request.requestId), {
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
    onDismiss: (id) => hooks.dismissInteraction(id, request.scope),
  }, request.scope);
}
