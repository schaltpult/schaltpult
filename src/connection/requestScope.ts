// One ACP agent-request owner-scope choke point shared by the v1 connection
// handlers and the v2 protocol handlers. Version-specific validation and card
// construction stay in each handler.

import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { isPlainObject } from "../util/guards.js";
import type { RequestIdKind, RequestOwnerScope } from "../subagents/interactions.js";
import type { AgentRequestPort } from "./agentRequestTypes.js";

/** Validate AND capture the owner scope — childId rides the
 * register/track/dismiss ports so every lookup keys on the composite
 * owner, never the bare stringified JSON-RPC id. */
export function requestOwnerScopeOf(hooks: AgentRequestPort, params: unknown, requestId: unknown): RequestOwnerScope {
  const incoming = isPlainObject(params) ? params.sessionId : undefined;
  const scope = hooks.requestScope(incoming);
  if (scope.state === "retired") throw new RequestError(-32602, "request owner retired");
  if (scope.state === "unknown-session") throw new RequestError(-32602, "request session is not announced");
  if (isPlainObject(params) && params.sessionId !== undefined &&
      (scope.state !== "session" || params.sessionId !== scope.sessionId)) {
    throw new RequestError(-32602, "request session does not match owner");
  }
  return {
    ...(scope.state === "session" && scope.childId !== undefined ? { childId: scope.childId } : {}),
    idKind: (typeof requestId === "number" ? "number" : "string") as RequestIdKind,
  };
}

export type RequestChildIdentity = {
  childId: string;
  childSessionId: string;
  idKind: RequestIdKind;
};

/** Child identity for a request whose session resolved to an announced child. */
export function requestChildOf(scope: RequestOwnerScope, sessionId: unknown): RequestChildIdentity | undefined {
  return scope.childId !== undefined && typeof sessionId === "string"
    ? { childId: scope.childId, childSessionId: sessionId, idKind: scope.idKind }
    : undefined;
}

/** The elicitation/complete guard tail: read the opaque elicitationId and
 * forward it to the aggregate's three-id match. */
export function completeElicitationNotification(hooks: AgentRequestPort, params: unknown): void {
  const id = isPlainObject(params) && typeof params.elicitationId === "string"
    ? params.elicitationId
    : undefined;
  if (id !== undefined) hooks.completeElicitation?.(id);
}
