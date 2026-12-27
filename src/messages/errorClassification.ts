// Catalog-aware error classification: one pure mapping from an SDK
// RequestError (or a plain JSON-RPC error object) to a catalog message code.
// The catalog-free predicates live in util/errors.ts.

import { RequestError } from "@agentclientprotocol/sdk/unstable";
import {
  INVALID_PARAMS_CODE,
  QUOTA_EXCEEDED_CODE,
  RESOURCE_NOT_FOUND_CODE,
  classifyPromptFailure,
  isAuthIntent,
  isAuthRequired,
  isSessionGone,
  isUserCancellation,
} from "../util/errors.js";
import { isObjectLike } from "../util/guards.js";
import { CATALOG } from "./catalog.js";
import type { MessageCode, Severity } from "./model.js";

const METHOD_NOT_FOUND_CODE = -32601;
/** Unsupported protocol version; `data` carries `requested` and `supported`. */
const UNSUPPORTED_VERSION_CODE = -32022;

// ---------------------------------------------------------------------------
// classifyError — one classification by (channel, operation, JSON-RPC code).
// Proposal 4a. The text heuristics (`isAuthIntent`, the session-gone prose in
// `isSessionGone`) are reached only from `classifyByTextFallback`, for agents
// that answer with a non-standard code.
// ---------------------------------------------------------------------------

export type ErrorContext = {
  /** Where the error surfaced: a response, an idle `stopReason:"error"`, outside the protocol, or locally. */
  channel: "response" | "stop-reason" | "process" | "local";
  operation:
    | "prompt"
    | "session-open"
    | "session-resume"
    | "session-load"
    | "set-option"
    | "authenticate"
    | "list"
    | "cancel"
    | "other";
  agentName?: string;
  expectedSessionId?: string;
};

export type ErrorClassification = {
  code: MessageCode;
  severity: Severity;
  retryable: boolean;
  /** Catalog parameters for `code`; `agent` is always present. */
  params: Record<string, unknown>;
  /** The agent's `message`, trimmed. Never derived from `data`. */
  detail?: string;
  rpcCode?: number;
};

/** Fallback name used in catalog copy when the agent is unknown. */
const UNNAMED_AGENT = "The agent";

/** Noun phrase for "{agent} does not support {operation}." */
const OPERATION_PHRASE: Record<ErrorContext["operation"], string> = {
  prompt: "this prompt",
  "session-open": "opening sessions",
  "session-resume": "resuming sessions",
  "session-load": "loading sessions",
  "set-option": "changing options",
  authenticate: "authentication",
  list: "listing sessions",
  cancel: "cancelling",
  other: "this request",
};

/** A plain JSON-RPC error object, as carried by a v2 idle `state_update` with `stopReason:"error"`. */
function asRpcError(e: unknown): RequestError | null {
  if (e instanceof RequestError) return e;
  if (!isObjectLike(e)) return null;
  const { code, message, data } = e;
  if (typeof code !== "number" || typeof message !== "string") return null;
  return new RequestError(code, message, data);
}

function trimmedOrUndefined(text: string): string | undefined {
  const trimmed = text.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Detail text of any thrown value; `data` is never consulted. */
function detailOf(error: unknown, rpc: RequestError | null): string | undefined {
  if (rpc !== null) return trimmedOrUndefined(rpc.message);
  if (error instanceof Error) return trimmedOrUndefined(error.message);
  if (typeof error === "string") return trimmedOrUndefined(error);
  return undefined;
}

/** The versions of a well-formed `-32022` `data`; undefined when malformed. */
function protocolVersionsOf(data: unknown): { requested: number; supported: number[] } | undefined {
  if (!isObjectLike(data)) return undefined;
  const { requested, supported } = data;
  if (typeof requested !== "number") return undefined;
  if (!Array.isArray(supported) || !supported.every((v) => typeof v === "number")) return undefined;
  return { requested, supported: supported as number[] };
}

/** Legacy fallback for agents that use a non-standard code. The only caller of the text heuristics. */
function classifyByTextFallback(rpc: RequestError, expectedSessionId?: string): MessageCode | undefined {
  if (isAuthIntent(rpc)) return "agent.auth-required";
  if (isSessionGone(rpc, expectedSessionId)) return "agent.session-gone";
  return undefined;
}

function codeOf(rpc: RequestError | null, expectedSessionId?: string): MessageCode {
  if (rpc === null) return "agent.error";
  if (isUserCancellation(rpc)) return "agent.cancelled";
  if (isAuthRequired(rpc)) return "agent.auth-required";
  switch (rpc.code) {
    case RESOURCE_NOT_FOUND_CODE:
      // Authoritative: a mismatched session id is some other session, never the prose fallback.
      return isSessionGone(rpc, expectedSessionId) ? "agent.session-gone" : "agent.error";
    case INVALID_PARAMS_CODE:
      return "agent.rejected-request";
    case QUOTA_EXCEEDED_CODE:
      return "agent.quota-exceeded";
    case METHOD_NOT_FOUND_CODE:
      return "agent.unsupported";
    case UNSUPPORTED_VERSION_CODE:
      return "agent.protocol-mismatch";
    default:
      return classifyByTextFallback(rpc, expectedSessionId) ?? "agent.error";
  }
}

/** Retry follows the operation, never a guess about whether the error is temporary. */
function isRetryable(error: unknown, code: MessageCode, context: ErrorContext): boolean {
  if (code === "agent.cancelled") return false;
  if (code === "agent.unsupported" || code === "agent.rejected-request" || code === "agent.protocol-mismatch") {
    return false;
  }
  switch (context.operation) {
    case "set-option":
    case "list":
    case "session-open":
    case "session-resume":
    case "session-load":
    case "authenticate":
      return true;
    case "prompt":
      // After insertion (stop-reason) the turn ran: never resend. A response to the
      // prompt request is retryable only when the existing prompt classification
      // proves the request did not execute.
      return context.channel === "response" && classifyPromptFailure(error).outcome === "failed";
    case "cancel":
    case "other":
      return false;
  }
}

/**
 * Classify one error by (channel, operation, JSON-RPC code). Accepts SDK
 * `RequestError` instances and plain `{ code, message, data? }` objects; anything
 * else is the generic `agent.error`. Pure: user text comes from the catalog, the
 * agent's own `message` is only ever `detail`, and `data` is never shown.
 */
export function classifyError(error: unknown, context: ErrorContext): ErrorClassification {
  const rpc = asRpcError(error);
  const code = codeOf(rpc, context.expectedSessionId);
  const agent = context.agentName ?? UNNAMED_AGENT;
  const params: Record<string, unknown> = { agent };
  if (code === "agent.unsupported") params.operation = OPERATION_PHRASE[context.operation];
  if (code === "agent.protocol-mismatch" && rpc !== null) {
    const versions = protocolVersionsOf(rpc.data);
    if (versions !== undefined) {
      params.requested = versions.requested;
      params.supported = versions.supported;
    }
  }
  const rpcCode = rpc?.code;
  const result: ErrorClassification = {
    code,
    severity: CATALOG[code].severity,
    retryable: isRetryable(error, code, context),
    params,
  };
  const detail = detailOf(error, rpc);
  if (detail !== undefined) result.detail = detail;
  if (rpcCode !== undefined) result.rpcCode = rpcCode;
  return result;
}
