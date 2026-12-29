// What the aggregate says when the agent reports a failure (messages refactor 4A,
// proposal 4a). Pure: no DOM, no vscode, no node. The aggregate asks this module
// for the catalog code, its parameters and the agent's own text; it never
// composes a sentence itself.

import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { CATALOG, messageTextUnchecked } from "../messages/catalog.js";
import type { MessageCode, MessageScope, Severity } from "../messages/model.js";
import { classifyError } from "../messages/errorClassification.js";
import { classifyPromptFailure } from "../util/errors.js";
import type { ErrorContext } from "../messages/errorClassification.js";
import { isObjectLike } from "../util/guards.js";

/** The row tone a severity earns; success and info rows carry none (and raise no bar entry). */
export function toneOf(severity: Severity): "error" | "warning" | undefined {
  return severity === "error" || severity === "warning" ? severity : undefined;
}

/** A short stable digest (FNV-1a, 32 bit) used in message keys, never for security. */
function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** Stop reasons that end a turn without a notice of their own. */
const SILENT_STOP_REASONS: ReadonlySet<string> = new Set(["end_turn", "cancelled", "error"]);

const KNOWN_STOP_CODES: Readonly<Record<string, MessageCode>> = {
  refusal: "stop.refusal",
  max_tokens: "stop.max-tokens",
  max_turn_requests: "stop.max-turn-requests",
};

/**
 * The record a settled turn's stop reason earns. `end_turn`, `cancelled` (its own
 * notice) and `error` (its own path) earn none; a reason this client does not
 * know says so instead of ending silently.
 */
export function stopReasonRecord(reason: string | undefined): { code: MessageCode; params?: { reason: string } } | undefined {
  if (reason === undefined || reason === "" || SILENT_STOP_REASONS.has(reason)) return undefined;
  const known = KNOWN_STOP_CODES[reason];
  if (known !== undefined) return { code: known };
  return { code: "stop.unknown", params: { reason } };
}

/** A JSON-RPC error as a plain object, or one that lacks the standard fields (kept as text). */
function asRpcShape(error: unknown): unknown {
  if (error instanceof RequestError) return error;
  if (!isObjectLike(error)) return error;
  const { code, message, data } = error;
  if (typeof message !== "string" || message.length === 0) return error;
  return new RequestError(typeof code === "number" ? code : -32603, message, data);
}

type AgentFailureRecord = {
  code: MessageCode;
  params: Record<string, unknown>;
  /** The agent's own `message`, not yet redacted. */
  detail?: string;
};

/**
 * The record for an error the agent reported: classified by (channel, operation,
 * JSON-RPC code), with the delivery outcome of proposal 4a rule 7 for a failed
 * prompt. `agentName` is the display name; `protocol` is the connection's version.
 */
export function agentFailureRecord(
  error: unknown,
  context: {
    channel: ErrorContext["channel"];
    operation: ErrorContext["operation"];
    agentName: string;
    protocol: 1 | 2 | undefined;
  },
): AgentFailureRecord {
  const shaped = asRpcShape(error);
  const classified = classifyError(shaped, {
    channel: context.channel,
    operation: context.operation,
    agentName: context.agentName,
  });
  let code = classified.code;
  // After insertion (a stop reason) the turn ran: the generic headline stands and no
  // resend is offered. A response to the prompt request says whether it was inserted.
  if (code === "agent.error" && context.channel === "response" && context.operation === "prompt") {
    if (context.protocol === 2 && shaped instanceof RequestError) code = "prompt.not-sent";
    else if (classifyPromptFailure(shaped).outcome === "uncertain") code = "prompt.uncertain";
  }
  return {
    code,
    params: classified.params,
    ...(classified.detail === undefined ? {} : { detail: classified.detail }),
  };
}

/** The record for a prompt failure on the given channel: the prompt context
 * object was repeated at every prompt-failure site. */
export function promptFailureRecord(
  error: unknown,
  channel: ErrorContext["channel"],
  context: { agentName: string; protocol: 1 | 2 | undefined },
): AgentFailureRecord {
  return agentFailureRecord(error, {
    channel,
    operation: "prompt",
    agentName: context.agentName,
    protocol: context.protocol,
  });
}

/** The sentence of a record (catalog copy; params are the ones the code takes). */
export function recordText(code: MessageCode, params: unknown): string {
  return messageTextUnchecked(code, params);
}

/** The catalog severity of a code. */
export function severityOf(code: MessageCode): Severity {
  return CATALOG[code].severity;
}

/** The scope of a chat (or one of its subagents). */
export function chatScope(chatId: string, childId?: string): Extract<MessageScope, { kind: "chat" }> {
  return childId === undefined ? { kind: "chat", chatId } : { kind: "chat", chatId, childId };
}

/** What the aggregate writes for one failure: a catalog code with its parameters and the agent's own text. */
export type RecordSpec = { code: MessageCode; params?: unknown; detail?: string };

/**
 * The key of a record message: the same code, scope, turn and text merge into one
 * entry with a count (proposal 4a rule 5). `discriminator` is the agent's detail,
 * or the sentence itself when our own text is what distinguishes two failures.
 */
export function recordKey(code: MessageCode, scope: Extract<MessageScope, { kind: "chat" }>, turnToken: number, discriminator: string): string {
  const who = scope.childId === undefined ? scope.chatId : `${scope.chatId}:${scope.childId}`;
  return `${code}:${who}:${turnToken}:${shortHash(discriminator)}`;
}

/** The key of an agent `notice` update: merged by the hash of its title. */
export function noticeKey(scope: Extract<MessageScope, { kind: "chat" }>, title: string): string {
  const who = scope.childId === undefined ? scope.chatId : `${scope.chatId}:${scope.childId}`;
  return `agent.notice:${who}:${shortHash(title)}`;
}

/** The three severities an agent `notice` may carry; anything else is shown as info. */
export function noticeSeverity(value: unknown): Severity {
  return value === "warning" || value === "error" ? value : "info";
}
