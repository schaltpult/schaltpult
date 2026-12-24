// ACP v2 client-side handlers (plan V4). Mirrors `registerAgentRequestHandlers`
// with the same ports, but reads v2 shapes: the permission card's copy comes
// from `title`/`description`, and `subject` (tool_call | command | unknown)
// supplies the card context. Session updates run through the V3 mirror parser
// and the v3 normalizer before the shared onUpdate path.

import {
  RequestError,
  methods,
  type ClientApp,
  type CreateElicitationResponse,
  type RequestPermissionResponse,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { parsePermissionLocations, parsePermissionOptions, stringifyRawInput } from "../../connection/connection.js";
import type { AgentRequestEvents, AgentRequestPort } from "../../connection/agentRequestTypes.js";
import { factsOfV2Request } from "../../connection/rawPermissionRequests.js";
import { completeElicitationNotification, requestChildOf, requestOwnerScopeOf } from "../../connection/requestScope.js";
import { createElicitationRequest } from "../elicitationRequest.js";
import { trackPermissionRequest } from "../permissionRequest.js";
import { normalizeV2Update } from "./normalize.js";
import { v2SessionUpdateParser, type V2SessionUpdateParams } from "./sessionUpdateParser.js";
import { isPlainObject } from "../../util/guards.js";
import type { Log } from "../../util/log.js";

export type V2HandlerDeps = {
  log: Log;
};

/**
 * Applies a permission subject's tool-call upsert to the timeline first, so
 * the card's `afterItemId` places it after the tool row. `normalizeV2Update`
 * guards every field; a malformed subject still yields a generic card.
 */
function applyToolCallSubject(hooks: AgentRequestPort, params: Record<string, unknown>, deps: V2HandlerDeps): {
  toolKind: string;
  rawInput: string;
  locations: ReturnType<typeof parsePermissionLocations>;
} {
  const subject = isPlainObject(params.subject) ? params.subject : undefined;
  if (subject === undefined) return { toolKind: "other", rawInput: "", locations: [] };
  if (subject.type === "tool_call" && isPlainObject(subject.toolCall)) {
    const toolCall = subject.toolCall;
    let updates: ReturnType<typeof normalizeV2Update> = [];
    try {
      updates = normalizeV2Update({ ...toolCall, sessionUpdate: "tool_call_update" });
    } catch (error) {
      deps.log.warn(`v2 handler: malformed permission tool_call subject dropped: ${String(error)}`);
    }
    for (const update of updates) {
      try {
        hooks.onUpdate({ sessionId: params.sessionId, update });
      } catch (error) {
        // Our own hook failed on a valid update: an internal defect.
        deps.log.error(`v2 handler: permission tool_call subject not applied: ${String(error)}`);
      }
    }
    return {
      toolKind: typeof toolCall.kind === "string" ? toolCall.kind : "other",
      rawInput: stringifyRawInput(toolCall.rawInput),
      locations: parsePermissionLocations(toolCall.locations),
    };
  }
  if (subject.type === "command") {
    // The command is self-contained; both facts stay readable as text.
    return {
      toolKind: "execute",
      rawInput: stringifyRawInput({ command: subject.command, cwd: subject.cwd }),
      locations: [],
    };
  }
  // Unknown/custom subject: preserve no facts, show the generic card.
  return { toolKind: "other", rawInput: "", locations: [] };
}

function permissionTitle(params: Record<string, unknown>): string {
  const title = typeof params.title === "string" && params.title.length > 0 ? params.title : "permission request";
  // The card has one copy slot; keep the agent's supporting description.
  return typeof params.description === "string" && params.description.length > 0
    ? `${title}\n\n${params.description}`
    : title;
}

/** The v2 `session/update` listener: mirror parser → normalizer → onUpdate. */
function registerV2SessionUpdateListener<T extends ClientApp>(
  app: T,
  hooks: Pick<AgentRequestPort, "onUpdate">,
  deps: V2HandlerDeps,
): T {
  return app.onNotification(methods.client.session.update, (ctx) => {
    let parsed: V2SessionUpdateParams;
    try {
      parsed = v2SessionUpdateParser.parse(ctx.params);
    } catch (error) {
      // INV-B: a malformed known variant is dropped for that frame, never
      // thrown out of a notification handler.
      deps.log.warn(`v2 handler: dropped malformed session/update (${error instanceof Error ? error.name : "unknown"})`);
      return;
    }
    for (const update of normalizeV2Update(parsed.update)) {
      try {
        hooks.onUpdate({ sessionId: parsed.sessionId, update });
      } catch (error) {
        // Our own hook failed on a valid update: an internal defect, not a malformed frame.
        deps.log.error(`v2 handler: session/update not applied: ${String(error)}`);
      }
    }
  });
}

/**
 * Registers the v2 client requests/notifications and the session update
 * listener. Cards/settlement ride the same ports as v1, so authority,
 * reachability, child ownership and auto-approve behave identically.
 */
export function registerV2ClientHandlers<T extends ClientApp>(
  app: T,
  hooks: AgentRequestPort,
  deps: V2HandlerDeps,
  events: AgentRequestEvents = {},
  /** The unparsed params of a permission request; absent: no rule applies. */
  rawRequest?: (requestId: unknown) => unknown,
): T {
  const withUpdates = registerV2SessionUpdateListener(app, hooks, deps);
  return (withUpdates
    .onRequest(methods.client.session.requestPermission, (ctx) =>
      new Promise<RequestPermissionResponse>((resolve) => {
        const scope = requestOwnerScopeOf(hooks, ctx.params, ctx.requestId);
        const params: Record<string, unknown> = isPlainObject(ctx.params) ? ctx.params : {};
        const child = requestChildOf(scope, params.sessionId);
        const subjectFacts = applyToolCallSubject(hooks, params, deps);
        const facts = factsOfV2Request(rawRequest?.(ctx.requestId));
        try {
          hooks.registerInteraction({
            kind: "permission",
            requestId: String(ctx.requestId),
            wireRequestId: ctx.requestId ?? String(ctx.requestId),
            ...(child !== undefined ? { child } : {}),
            title: permissionTitle(params),
            toolKind: subjectFacts.toolKind,
            rawInput: subjectFacts.rawInput,
            locations: subjectFacts.locations,
            options: parsePermissionOptions(params.options),
            ...(facts !== undefined ? { facts } : {}),
          });
        } catch (error) {
          // One failing card settles exactly this request cancelled.
          void error;
          events.permissionResponded?.("error");
          resolve({ outcome: { outcome: "cancelled" } });
          return;
        }
        trackPermissionRequest<RequestPermissionResponse>(hooks, events, {
          requestId: ctx.requestId,
          signal: ctx.signal,
          scope,
          resolve,
        });
      }),
    )
    .onRequest(methods.client.elicitation.create, (ctx) => {
      const params: unknown = ctx.params;
      if (!isPlainObject(params)) throw new RequestError(-32602, "malformed elicitation/create params");
      // The v2 contract requires exactly one scope: exactly one of the two
      // ids must be present (a session-scoped request may add toolCallId).
      const sessionScoped = typeof params.sessionId === "string";
      const requestScoped = params.requestId !== undefined && params.requestId !== null;
      if (sessionScoped === requestScoped) {
        throw new RequestError(-32602, "elicitation/create needs exactly one of sessionId or requestId");
      }
      if (typeof params.mode !== "string" || params.mode.length === 0 || typeof params.message !== "string") {
        throw new RequestError(-32602, "malformed elicitation/create params");
      }
      const scope = requestOwnerScopeOf(hooks, params, ctx.requestId);
      const child = requestChildOf(scope, params.sessionId);
      return createElicitationRequest<CreateElicitationResponse>(hooks, {
        mode: params.mode,
        message: params.message,
        params,
        requestId: ctx.requestId,
        signal: ctx.signal,
        scope,
        child,
      });
    })
    .onNotification(methods.client.elicitation.complete, (ctx) => {
      completeElicitationNotification(hooks, ctx.params);
    })
    .onNotification(methods.client.auth.statusUpdate, (ctx) => {
      hooks.authStatusUpdated?.(ctx.params);
    }));
}
