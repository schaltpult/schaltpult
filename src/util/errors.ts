// Error predicates over SDK RequestError. Pure classification —
// these never log and never inspect env values.

import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { isObjectLike } from "./guards.js";

const AUTH_REQUIRED_CODE = -32000;
const REQUEST_CANCELLED_CODE = -32800;
export const RESOURCE_NOT_FOUND_CODE = -32002;
/** The agent reached a usage limit of the account (draft RFD "Quotas and Limits"). */
export const QUOTA_EXCEEDED_CODE = -32003;
/** JSON-RPC invalid-params: the agent rejected the request itself. */
export const INVALID_PARAMS_CODE = -32602;

const SESSION_GONE_RE =
  /\bno such session\b(?!\s+(?:option|mode|config)\w*)|session not found|unknown session (?:id|identifier)\b|session no longer exists|\bsession\b(?![^.]{0,48}\b(?:not|never|cannot|can't|will|would|should|may)\b)[^.]{0,48}\b(?:expired|closed|gone)\b/i;
const AUTH_INTENT_RE = /\bauthenticat\w*|\b(?:log[\s-]?in|login)\b|unauthorized|credential|api\s?key/i;

function asRequestError(e: unknown): RequestError | null {
  return e instanceof RequestError ? e : null;
}

/** The agent answered the request, with an error. */
export function isRequestError(e: unknown): boolean {
  return asRequestError(e) !== null;
}

function sessionIdOf(data: unknown): string | undefined {
  if (!isObjectLike(data)) return undefined;
  const sid = data.sessionId;
  return typeof sid === "string" ? sid : undefined;
}

/** Agent answered a request with "authentication required" (-32000). */
export function isAuthRequired(e: unknown): boolean {
  const re = asRequestError(e);
  return re !== null && re.code === AUTH_REQUIRED_CODE;
}

/** Broader: any error whose shape indicates the user should authenticate. */
export function isAuthIntent(e: unknown): boolean {
  if (isAuthRequired(e)) return true;
  const re = asRequestError(e);
  if (re === null) return false;
  // A cancellation or a gone session is never an authentication problem.
  if (re.code === REQUEST_CANCELLED_CODE || re.code === RESOURCE_NOT_FOUND_CODE) return false;
  return AUTH_INTENT_RE.test(re.message);
}

/** The request was cancelled — user Stop or `$/cancel_request` (-32800). */
export function isUserCancellation(e: unknown): boolean {
  const re = asRequestError(e);
  if (re === null) return false;
  return re.code === REQUEST_CANCELLED_CODE;
}

/** The agent reports the session no longer exists.
 *  A `-32002` is authoritative: with an expected id, only that id (or no id)
 *  is gone; a mismatched id never reaches the prose fallback. */
export function isSessionGone(e: unknown, expectedSessionId?: string): boolean {
  const re = asRequestError(e);
  if (re === null) return false;
  if (re.code === RESOURCE_NOT_FOUND_CODE) {
    const sid = sessionIdOf(re.data);
    if (sid === undefined) return true;
    return expectedSessionId === undefined || sid === expectedSessionId;
  }
  return SESSION_GONE_RE.test(re.message);
}

/** `poolId` and `meterId` name an entry of the agent's `quota/status`. */
export type ReachedLimit = { resetsAt?: number; poolId?: string; meterId?: string };

/** The usage limit an error reports, with its reset time (epoch ms) when the
 * agent named one. Takes the plain error of an idle `state_update` too.
 * Decided by the code alone, never by the text. */
export function quotaExceededOf(e: unknown): ReachedLimit | undefined {
  if (!isObjectLike(e) || e.code !== QUOTA_EXCEEDED_CODE) return undefined;
  const { resetsAt: raw, poolId, meterId } = isObjectLike(e.data) ? e.data as Record<string, unknown> : {} as Record<string, unknown>;
  const resetsAt = typeof raw === "string" ? Date.parse(raw) : Number.NaN;
  return {
    ...(Number.isFinite(resetsAt) && resetsAt > 0 ? { resetsAt } : {}),
    ...(typeof poolId === "string" ? { poolId } : {}),
    ...(typeof meterId === "string" ? { meterId } : {}),
  };
}

/** Only the authoritative `-32002`, for a caller that must not act on prose. */
export function isSessionNotFound(e: unknown, expectedSessionId: string): boolean {
  return asRequestError(e)?.code === RESOURCE_NOT_FOUND_CODE && isSessionGone(e, expectedSessionId);
}

/**
 * Errors thrown after the prompt RPC was issued — the
 * bytes may have reached the agent. The marker is set at the single catch
 * around `session/prompt`, so nothing infers this from silence or message text.
 */
const postRequestErrors = new WeakSet<object>();

export function markPostRequest(error: unknown): void {
  if (typeof error === "object" && error !== null) postRequestErrors.add(error);
}

/** Errors whose prompt failure was already logged at error level by the delivery path. */
const loggedPromptFailures = new WeakSet<object>();

export function markPromptFailureLogged(error: unknown): void {
  if (typeof error === "object" && error !== null) loggedPromptFailures.add(error);
}

export function isPromptFailureLogged(error: unknown): boolean {
  return typeof error === "object" && error !== null && loggedPromptFailures.has(error);
}

export type PromptFailureClassification =
  | {
      outcome: "failed";
      failureKind: "agent-refused" | "auth-required" | "session-gone" | "pre-delivery";
    }
  | { outcome: "uncertain" }
  | { outcome: "cancelled" };

/**
 * One pure classification for a prompt failure.
 * Unmarked objects failed before the RPC (definite no execution). A marked
 * RequestError is an agent answer only definite when its class proves the
 * request never ran; any other marked error is a transport close or an
 * unprovable answer, so execution is uncertain. A non-object throw is
 * conservative: uncertainty, never a definite claim.
 */
export function classifyPromptFailure(error: unknown): PromptFailureClassification {
  if (typeof error !== "object" || error === null) return { outcome: "uncertain" };
  if (!postRequestErrors.has(error)) return { outcome: "failed", failureKind: "pre-delivery" };
  if (isUserCancellation(error)) return { outcome: "cancelled" };
  if (error instanceof RequestError) {
    if (isAuthRequired(error)) return { outcome: "failed", failureKind: "auth-required" };
    // Only the authoritative -32002 proves non-execution. A prose match
    // on any other code (e.g. a -32603 "upstream session expired") may follow
    // tool side effects; the prose fallback stays for routing and UI copy.
    if (error.code === RESOURCE_NOT_FOUND_CODE && isSessionGone(error)) {
      return { outcome: "failed", failureKind: "session-gone" };
    }
    // Only an error that proves the request was never executed is definite.
    // Any other agent answer can follow streamed output and tool side effects,
    // so restoring the text and inviting a re-send could execute them twice.
    // A usage limit gets here only on v2, where an error answer means that the
    // message was not inserted; on v1 it ends the turn (promptDelivery).
    if (error.code === INVALID_PARAMS_CODE || error.code === QUOTA_EXCEEDED_CODE) return { outcome: "failed", failureKind: "agent-refused" };
    return { outcome: "uncertain" };
  }
  return { outcome: "uncertain" };
}
