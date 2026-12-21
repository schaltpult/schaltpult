// Protocol-neutral `elicitation/create` tail: after the version-specific
// handler has validated the wire params and resolved the owner scope, this
// parses the mode payload, registers the card and tracks the request. Both the
// v1 connection and the v2 handlers call it.

import type { AgentRequestPort } from "../connection/agentRequestTypes.js";
import { parseElicitationSchema } from "../presentation/elicitationForm.js";
import type { RequestIdKind, RequestOwnerScope } from "../subagents/interactions.js";
import type { UrlWarning } from "../wire/protocol.js";

/** The host ports the elicitation tail needs. */
export type ElicitationRequestHooks = Pick<
  AgentRequestPort,
  "registerInteraction" | "trackAgentRequest" | "dismissInteraction"
>;

export type ElicitationChild = {
  childId: string;
  childSessionId: string;
  idKind: RequestIdKind;
};

/** Already-validated `elicitation/create` params plus the resolved owner. */
export type ElicitationRequest = {
  mode: string;
  message: string;
  /** Raw record; only `requestedSchema`, `url` and `elicitationId` are read. */
  params: Record<string, unknown>;
  requestId: string | number | null;
  signal: AbortSignal | undefined;
  scope: RequestOwnerScope;
  child: ElicitationChild | undefined;
};

/** `R` is the version's `CreateElicitationResponse`; the v2 variant carries a
 * required unknown-variant marker, so the handler supplies its wire type. */
export function createElicitationRequest<R extends { action: string }>(
  hooks: ElicitationRequestHooks,
  request: ElicitationRequest,
): Promise<R> {
  const parsed = request.mode === "form" ? parseElicitationSchema(request.params.requestedSchema) : undefined;
  const urlView = request.mode === "url" ? parseUrlView(request.params.url) : undefined;
  const elicitationId = typeof request.params.elicitationId === "string"
    ? request.params.elicitationId.slice(0, 256)
    : undefined;
  try {
    hooks.registerInteraction({
      kind: "elicitation",
      requestId: String(request.requestId),
      wireRequestId: request.requestId ?? String(request.requestId),
      ...(request.child !== undefined ? { child: request.child } : {}),
      mode: request.mode,
      message: request.message,
      ...(parsed !== undefined
        ? {
            fields: parsed.fields,
            required: parsed.required,
            unsupportedRequired: parsed.unsupportedRequired,
            ...(parsed.unconstructableReason !== undefined
              ? { unconstructable: parsed.unconstructableReason }
              : {}),
          }
        : {}),
      ...(urlView !== undefined ? urlView : {}),
      ...(elicitationId !== undefined ? { elicitationId } : {}),
    });
  } catch {
    // A card that cannot be constructed settles this request cancelled.
    return Promise.resolve({ action: "cancel" } as R);
  }
  // Custom/unknown mode strings stay tracked (must not crash the handler);
  // their visible fallback is the permission card.
  return new Promise<R>((resolve) => {
    hooks.trackAgentRequest<R>(String(request.requestId), {
      responder: {
        respond: (response) => resolve(response),
        respondWithError: () => resolve({ action: "cancel" } as R),
      },
      cancelledResult: { action: "cancel" } as R,
      signal: request.signal,
      onAbort: "cancelled",
      onDismiss: (id) => hooks.dismissInteraction(id, request.scope),
    }, request.scope);
  });
}

/** Precompute the URL's display/safety parts host-side — the
 * renderer has no URL parser; the host re-checks http/https before the opener
 * runs regardless. Warnings are facts (wording lives in the renderer) and
 * never gate opening: the scheme check does. Malformed URLs render as text,
 * never openable. */
export function parseUrlView(raw: unknown):
  | { url: string; urlHost?: string; urlOpenable: boolean; urlWarnings: readonly UrlWarning[] }
  | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  if (raw.length > 2048) {
    // Never an empty URL card — keep a truncated display string with
    // the opener disabled, mirroring the malformed-URL fallback contract.
    return { url: `${raw.slice(0, 2048)}…`, urlOpenable: false, urlWarnings: [] };
  }
  try {
    const u = new URL(raw);
    const openable = u.protocol === "http:" || u.protocol === "https:";
    // Computed post-normalization: URL() folds alternate IPv4 spellings and
    // lowercases the host before these checks see it.
    const warnings: UrlWarning[] = [];
    if (u.protocol === "http:") warnings.push("non-https");
    if (u.username !== "" || u.password !== "") warnings.push("userinfo");
    const hostname = u.hostname.toLowerCase();
    if (hostname.split(".").some((label) => label.startsWith("xn--"))) warnings.push("punycode");
    if (hostname.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) warnings.push("ip-literal");
    return {
      url: raw,
      urlHost: u.host.length > 0 ? u.host : undefined,
      urlOpenable: openable,
      urlWarnings: warnings,
    };
  } catch {
    return { url: raw, urlOpenable: false, urlWarnings: [] };
  }
}

