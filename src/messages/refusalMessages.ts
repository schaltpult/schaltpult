// Files, captured-body, attachment and paste refusals (messages refactor 4F).
// Pure: no DOM, no vscode, no node. Both hosts build the same catalog message
// from the same refusal; the web app's browser-only facts (an offline captured
// command) use the same helpers with its local sink.
//
// Keys: a files refusal is one entry per request and path; a captured refusal
// one per tool row and side; attachment refusals one per chat and, when the
// host named handles, one per handle. Upload notices keep the old strip rules:
// picker rejections accumulate (the caller supplies `nth`), a paste replaces.

import { MAX_ATTACHMENTS_PER_CHAT } from "../attachments/attachmentDraft.js";
import { boundedKeyPart, MAX_KEY_PART } from "./keyPart.js";
import { MAX_MESSAGE_KEY_LENGTH } from "./model.js";
import type { FilesRefusal } from "../files/contract.js";
import type { FilesRefusalRequest } from "../files/refusalCopy.js";
import type { CapturedRefusalReason } from "./catalog.js";
import type { StatusSink } from "./deliveryMessages.js";
import type { Failure } from "./failure.js";
import type { MessageScope, UserMessage } from "./model.js";

/**
 * A message raised for the acting tab of a shared server is keyed per tab too,
 * so a second tab on the same chat can neither replace nor clear it. The VS Code
 * panel and the web app's local sink have one view and pass no tab.
 */
export function tabScopedKey(key: string, tabId: string | undefined): string {
  return tabId === undefined ? key : `${key}:tab:${tabId}`;
}

function composerScope(chatId: string): MessageScope {
  return { kind: "field", chatId, field: "composer" };
}

function attachmentScope(chatId: string, attachmentId: string): MessageScope {
  return { kind: "field", chatId, field: `attachment:${attachmentId}` };
}

function chatScope(chatId: string, childId: string | undefined): MessageScope {
  return childId === undefined ? { kind: "chat", chatId } : { kind: "chat", chatId, childId };
}

// ---- files drawer -----------------------------------------------------------

/** A project-relative path is up to 1024 characters; the key must stay within the client's bound. */
export function filesRefusedKey(tabId: string, request: FilesRefusalRequest, path: string | undefined): string {
  const named = path === undefined ? "" : boundedKeyPart(path);
  return `files-refused:${tabId}:${request}:${named}`;
}

/** The typed failure behind a refused `files/read` or `files/list`; the frame stays for the drawer state. */
export function filesRefusedFailure(
  tabId: string,
  projectId: string,
  request: FilesRefusalRequest,
  path: string | undefined,
  reason: FilesRefusal,
): Failure {
  return {
    code: "files.refused",
    params: { reason, request, ...(path === undefined ? {} : { path }) },
    scope: { kind: "project", projectId },
    key: filesRefusedKey(tabId, request, path),
  };
}

// ---- captured bodies --------------------------------------------------------

export type CapturedSideRef = { kind: "diff"; diffIndex: number } | { kind: "raw"; field: "input" | "output" };

function capturedSideKey(side: CapturedSideRef): string {
  return side.kind === "diff" ? `diff:${side.diffIndex}` : `raw:${side.field}`;
}

/** One agent-supplied id bounded so the complete key stays within the client's limit. */
function capturedKey(prefix: string, chatId: string, toolCallId: string, suffix: string, tabId: string | undefined): string {
  const head = `${prefix}:${chatId}:`;
  const tail = `:${suffix}`;
  const tabSuffix = tabId === undefined ? "" : `:tab:${tabId}`;
  const budget = MAX_MESSAGE_KEY_LENGTH - head.length - tail.length - tabSuffix.length;
  return tabScopedKey(`${head}${boundedKeyPart(toolCallId, Math.min(MAX_KEY_PART, budget))}${tail}`, tabId);
}

export function capturedRefusedKey(chatId: string, toolCallId: string, side: CapturedSideRef, tabId?: string): string {
  return capturedKey("captured-refused", chatId, toolCallId, capturedSideKey(side), tabId);
}

export function capturedCopyFailedKey(chatId: string, toolCallId: string, field: "input" | "output", tabId?: string): string {
  return capturedKey("captured-copy-failed", chatId, toolCallId, field, tabId);
}

export type CapturedRefusal = {
  chatId: string;
  childId?: string;
  toolCallId: string;
  side: CapturedSideRef;
  reason: CapturedRefusalReason;
  targetTabId?: string;
};

/** One chat-scoped refusal entry; a diff keeps the row state and the bar carries the sentence. */
export function raiseCapturedRefused(sink: Pick<StatusSink, "raise">, refusal: CapturedRefusal): UserMessage | undefined {
  const scope = chatScope(refusal.chatId, refusal.childId);
  const key = capturedRefusedKey(refusal.chatId, refusal.toolCallId, refusal.side, refusal.targetTabId);
  if (refusal.side.kind === "raw") {
    // The row only knows the copy outcome, and its old sentence was the same fixed one.
    return sink.raise("captured.copy-failed", scope, undefined, {
      key: capturedCopyFailedKey(refusal.chatId, refusal.toolCallId, refusal.side.field, refusal.targetTabId),
      ...(refusal.targetTabId === undefined ? {} : { targetTabId: refusal.targetTabId }),
    });
  }
  return sink.raise("captured.refused", scope, { reason: refusal.reason }, {
    key,
    ...(refusal.targetTabId === undefined ? {} : { targetTabId: refusal.targetTabId }),
  });
}

/** A copy outcome that was not `copied` is one fixed sentence in the chat. */
export function raiseCapturedCopyOutcome(
  sink: Pick<StatusSink, "raise">,
  outcome: {
    chatId: string;
    childId?: string;
    toolCallId: string;
    field: "input" | "output";
    outcome: "copied" | "missing" | "no-adapter" | "failed";
    targetTabId?: string;
  },
): UserMessage | undefined {
  if (outcome.outcome === "copied") return undefined;
  return sink.raise("captured.copy-failed", chatScope(outcome.chatId, outcome.childId), undefined, {
    key: capturedCopyFailedKey(outcome.chatId, outcome.toolCallId, outcome.field, outcome.targetTabId),
    ...(outcome.targetTabId === undefined ? {} : { targetTabId: outcome.targetTabId }),
  });
}

// ---- attachments and paste --------------------------------------------------

export type AttachmentRefusalReason = "uri-only" | "old-runtime" | "unavailable";

/** One slot per chat when no handle is named; one slot per refused handle otherwise. */
export function attachmentRefusedKey(chatId: string, attachmentId?: string, tabId?: string): string {
  if (attachmentId === undefined) return tabScopedKey(`attachment-refused:${chatId}`, tabId);
  const head = `attachment-refused:${chatId}:`;
  const tabSuffix = tabId === undefined ? "" : `:tab:${tabId}`;
  const budget = MAX_MESSAGE_KEY_LENGTH - head.length - tabSuffix.length;
  return tabScopedKey(`${head}${boundedKeyPart(attachmentId, Math.min(MAX_KEY_PART, budget))}`, tabId);
}

/** `attachment-refused` as field messages: the composer, or each named chip. */
export function raiseAttachmentRefused(
  sink: Pick<StatusSink, "raise">,
  refusal: { chatId: string; reason: AttachmentRefusalReason; ids?: readonly string[]; targetTabId?: string },
): void {
  const code =
    refusal.reason === "uri-only" ? "attachment.uri-only"
      : refusal.reason === "old-runtime" ? "attachment.restart-unavailable"
        : "attachment.snapshot-unavailable";
  const ids = refusal.ids ?? [];
  const target = refusal.targetTabId === undefined ? {} : { targetTabId: refusal.targetTabId };
  if (ids.length === 0) {
    sink.raise(code, composerScope(refusal.chatId), undefined, { key: attachmentRefusedKey(refusal.chatId, undefined, refusal.targetTabId), ...target });
    return;
  }
  for (const id of ids) {
    sink.raise(code, attachmentScope(refusal.chatId, id), undefined, { key: attachmentRefusedKey(refusal.chatId, id, refusal.targetTabId), ...target });
  }
}

/** The keys an ingress producer raised, so an accepted upload retires them as the strip did. */
export function clearIngressNotices(sink: Pick<StatusSink, "clear">, keys: readonly string[]): void {
  for (const key of keys) sink.clear(key);
}

export function attachmentNotAddedKey(chatId: string, kind: "file" | "image", nth?: number, tabId?: string): string {
  const base = nth === undefined ? `attachment-not-added:${chatId}:${kind}` : `attachment-not-added:${chatId}:${kind}:${nth}`;
  return tabScopedKey(base, tabId);
}

/** The upload cap as one wrapped `not attached` notice. */
export function raiseAttachmentUploadCap(
  sink: Pick<StatusSink, "raise">,
  refusal: { chatId: string; kind: "file" | "image"; via: "file" | "pasted-image"; targetTabId?: string },
): UserMessage | undefined {
  return sink.raise("attachment.upload-cap", composerScope(refusal.chatId), {
    kind: refusal.kind,
    via: refusal.via,
    max: MAX_ATTACHMENTS_PER_CHAT,
  }, {
    key: attachmentNotAddedKey(refusal.chatId, refusal.kind, undefined, refusal.targetTabId),
    ...(refusal.targetTabId === undefined ? {} : { targetTabId: refusal.targetTabId }),
  });
}

/** `File not attached: …` / `Image not attached: …` for one rejected upload. */
export function raiseAttachmentNotAdded(
  sink: Pick<StatusSink, "raise">,
  refusal: { chatId: string; kind: "file" | "image"; reason: string; nth?: number; targetTabId?: string },
): UserMessage | undefined {
  return sink.raise("attachment.not-added", composerScope(refusal.chatId), { kind: refusal.kind, reason: refusal.reason }, {
    key: attachmentNotAddedKey(refusal.chatId, refusal.kind, refusal.nth, refusal.targetTabId),
    ...(refusal.targetTabId === undefined ? {} : { targetTabId: refusal.targetTabId }),
  });
}

export function attachmentCapKey(chatId: string): string {
  return `attachment-cap:${chatId}`;
}

export function attachmentUnknownKey(chatId: string): string {
  return `attachment-unknown:${chatId}`;
}

/** The native picker's truncation sentence ("… 2 files were not added."). */
export function raiseAttachmentCap(
  sink: Pick<StatusSink, "raise">,
  refusal: { chatId: string; dropped: number },
): UserMessage | undefined {
  return sink.raise("attachment.cap", composerScope(refusal.chatId), {
    dropped: refusal.dropped,
    max: MAX_ATTACHMENTS_PER_CHAT,
  }, { key: attachmentCapKey(refusal.chatId) });
}

/** A send whose id list named handles this draft no longer holds. */
export function raiseAttachmentUnknown(
  sink: Pick<StatusSink, "raise">,
  refusal: { chatId: string; count: number },
): UserMessage | undefined {
  return sink.raise("attachment.unknown", composerScope(refusal.chatId), { count: refusal.count }, {
    key: attachmentUnknownKey(refusal.chatId),
  });
}

// ---- whole-send refusals ----------------------------------------------------

/** The two attachment refusal classes with their own whole-send sentence. */
export function submissionRefusalCode(reason: string): "send.whole-refusal" | "send.restart-unavailable" | undefined {
  if (reason === "attachment-unrepresentable" || reason === "attachment-unavailable") return "send.whole-refusal";
  if (reason === "attachment-old-runtime") return "send.restart-unavailable";
  return undefined;
}

export function submissionRefusalKey(chatId: string, tabId?: string): string {
  return tabScopedKey(`submission-refusal:${chatId}`, tabId);
}

/**
 * A host refusal of `chat/send` that carries its own attachment copy. Every
 * other refusal keeps the delivery sentence (`delivery.not-accepted`).
 */
export function raiseSubmissionAttachmentRefusal(
  sink: Pick<StatusSink, "raise">,
  refusal: { chatId: string; reason: string; targetTabId?: string },
): UserMessage | undefined {
  const code = submissionRefusalCode(refusal.reason);
  if (code === undefined) return undefined;
  return sink.raise(code, composerScope(refusal.chatId), undefined, {
    key: submissionRefusalKey(refusal.chatId, refusal.targetTabId),
    ...(refusal.targetTabId === undefined ? {} : { targetTabId: refusal.targetTabId }),
  });
}
