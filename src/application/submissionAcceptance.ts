// Runtime-owned immutable submission acceptance. accept()
// is SYNCHRONOUS — it captures runtime/project/chat/context identity, the
// originating draft revision and the full text before any asynchronous
// delivery, so a late receipt or delivery failure can never alias newer
// input. Refusals create no records and produce no effects; identical-text
// actions stay distinct because identity is the action, not the payload.

import { createHash } from "node:crypto";
import { fieldsOf } from "../util/guards.js";
import type { Log } from "../util/log.js";
import type { SubmissionMode } from "../wire/protocol.js";

export type SubmissionIdentity = {
  runtimeId: string;
  projectId: string;
  chatId: string;
  tabId: string;
};

/** Descriptor only — bytes never enter the acceptance store. */
export type AttachmentDescriptor = {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly size?: number;
};

/** Why a submission definitely did not execute. */
export type FailureKind = "agent-refused" | "auth-required" | "session-gone" | "pre-delivery" | "busy";

/** The server-minted action id, or the explicit exhaustion state. */
export type ActionIdMint =
  | { readonly kind: "minted"; readonly actionId: string }
  | { readonly kind: "exhausted" };

export type SubmissionOutcome = "accepted" | "sent" | "failed" | "uncertain";

/** The immutable capture — frozen at accept time; only `outcome` settles. */
export type SubmissionAcceptanceRecord = {
  readonly identity: SubmissionIdentity;
  readonly actionId: string;
  readonly draftRevision: number;
  readonly text: string;
  readonly acceptedAt: number;
  readonly attachments: readonly AttachmentDescriptor[];
  /** v2 (D6c): the idempotency key minted at acceptance — host-side only; the
   * v1 wire never carries it. */
  readonly idempotencyKey?: string;
  /** Explicit submission mode; v1 busy send-now is recorded as queue. */
  readonly mode: SubmissionMode;
  /** The mode the caller asked for before busy routing; replay identity. */
  readonly requestedMode: SubmissionMode;
  outcome: SubmissionOutcome;
  error?: string;
  failureKind?: FailureKind;
};

export type AcceptanceRefusalReason =
  | "malformed-text"
  | "empty-text"
  | "text-too-large"
  | "malformed-action-id"
  | "draft-revision-out-of-range"
  | "malformed-attachments"
  | "counter-exhausted"
  | "malformed-mode"
  | "busy"
  | "action-conflict";

export type AcceptanceVerdict =
  | { status: "accepted"; record: SubmissionAcceptanceRecord }
  | { status: "replayed"; record: SubmissionAcceptanceRecord }
  | { status: "replayed-tombstone"; tombstone: SubmissionTombstone }
  | { status: "refused"; reason: AcceptanceRefusalReason };

/**
 * What survives acknowledgement — identity + settled outcome +
 * stable digests, never the payload. The digest still blocks reacceptance.
 */
export type SubmissionTombstone = {
  readonly identity: SubmissionIdentity;
  readonly actionId: string;
  readonly outcome: SubmissionOutcome;
  readonly digest: string;
  /** Digest of the attachment ids only — names and sizes stay off the tombstone. */
  readonly attachmentsDigest: string;
  /** The failed-work owner now holds the payload, so this
   * tombstone is a replay guard only and must not be re-projected. */
  readonly transferred?: true;
};

type AckOutcome =
  | { kind: "acked" }
  | { kind: "in-flight" }
  | { kind: "unknown" };

type AcceptanceDeps = {
  /** Live busy truth for the chat (turn running OR first send in flight). */
  busy(chatId: string): boolean;
  log: Log;
};

/** Same cap as the shared draft/send intent validators. */
const MAX_ACCEPTANCE_TEXT_CHARS = 100_000;
const MAX_ACTION_ID_CHARS = 128;
// Bounded descriptor lists and bounded fields.
const MAX_ATTACHMENT_DESCRIPTORS = 32;
const MAX_ATTACHMENT_ID_CHARS = 128;
const MAX_ATTACHMENT_NAME_CHARS = 512;
const MAX_ATTACHMENT_KIND_CHARS = 64;

const EMPTY_ATTACHMENTS: readonly AttachmentDescriptor[] = Object.freeze([]);
const EMPTY_ATTACHMENT_IDS: readonly string[] = Object.freeze([]);

function boundedString(value: unknown, maxChars: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxChars;
}

/** Frozen descriptor copy in field order {id, name, kind, size}, or malformed. */
function normalizeAttachments(
  input: readonly AttachmentDescriptor[] | undefined,
): readonly AttachmentDescriptor[] | "malformed" {
  if (input === undefined) return EMPTY_ATTACHMENTS;
  if (!Array.isArray(input) || input.length > MAX_ATTACHMENT_DESCRIPTORS) return "malformed";
  const out: AttachmentDescriptor[] = [];
  for (const descriptor of input) {
    if (descriptor === null || typeof descriptor !== "object") return "malformed";
    const { id, name, kind, size } = fieldsOf(descriptor);
    if (!boundedString(id, MAX_ATTACHMENT_ID_CHARS)) return "malformed";
    if (!boundedString(name, MAX_ATTACHMENT_NAME_CHARS)) return "malformed";
    if (!boundedString(kind, MAX_ATTACHMENT_KIND_CHARS)) return "malformed";
    if (size !== undefined && (!Number.isSafeInteger(size) || (size as number) < 0)) return "malformed";
    out.push(Object.freeze(
      size === undefined
        ? ({ id, name, kind } as const)
        : ({ id, name, kind, size: size as number } as const),
    ));
  }
  return Object.freeze(out);
}

/** Exact equality: no normalization, field order irrelevant, key set exact. */
function sameDescriptors(
  a: readonly AttachmentDescriptor[],
  b: readonly AttachmentDescriptor[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((left, index) => {
    const right = b[index]!;
    return left.id === right.id
      && left.name === right.name
      && left.kind === right.kind
      && left.size === right.size;
  });
}

/** Exact payload digest — UTF-8 bytes of the text, hex encoded. */
function payloadDigest(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

/** Attachment id digest in order — the tombstone's replay identity. */
function attachmentIdsDigest(ids: readonly string[]): string {
  return createHash("sha256").update(Buffer.from(JSON.stringify(ids), "utf8")).digest("hex");
}

function normalizeAttachmentIds(input: readonly string[] | undefined): readonly string[] | "malformed" {
  if (input === undefined) return EMPTY_ATTACHMENT_IDS;
  if (!Array.isArray(input) || input.length > MAX_ATTACHMENT_DESCRIPTORS) return "malformed";
  const out: string[] = [];
  for (const id of input) {
    if (!boundedString(id, MAX_ATTACHMENT_ID_CHARS)) return "malformed";
    out.push(id);
  }
  return Object.freeze(out);
}

type AcceptanceRequest = {
  identity: SubmissionIdentity;
  actionId: string;
  text: string;
  draftRevision: number;
  attachments?: readonly AttachmentDescriptor[];
  /** Attachment ids for a replay whose descriptors cannot be re-resolved. */
  attachmentIds?: readonly string[];
  /** Host-minted, never client-supplied. */
  idempotencyKey?: string;
  mode?: SubmissionMode;
  /** The caller-requested mode; defaults to `mode`. */
  requestedMode?: SubmissionMode;
};

type ValidatedRequest = {
  text: string;
  actionId: string;
  draftRevision: number;
  attachments: readonly AttachmentDescriptor[];
  attachmentIds: readonly string[];
  idempotencyKey?: string;
  mode: SubmissionMode;
  requestedMode: SubmissionMode;
};

/** The schema's 1–255 bound for `idempotencyKey`. */
const MAX_IDEMPOTENCY_KEY_CHARS = 255;

/** The one validation gate of accept(). */
function validate(request: AcceptanceRequest): ValidatedRequest | { refusal: AcceptanceRefusalReason } {
  if (typeof request.text !== "string") return { refusal: "malformed-text" };
  const attachments = normalizeAttachments(request.attachments);
  if (attachments === "malformed") return { refusal: "malformed-attachments" };
  const rawAttachmentIds = normalizeAttachmentIds(request.attachmentIds);
  if (rawAttachmentIds === "malformed") return { refusal: "malformed-attachments" };
  // Empty: whitespace-only text is nothing to send unless an
  // attachment descriptor rides the submission;
  // the text itself is never normalized.
  if ((request.text.length === 0 || request.text.trim().length === 0) && attachments.length === 0 && rawAttachmentIds.length === 0) {
    return { refusal: "empty-text" };
  }
  if (request.text.length > MAX_ACCEPTANCE_TEXT_CHARS) return { refusal: "text-too-large" };
  if (typeof request.actionId !== "string" || request.actionId.length === 0 || request.actionId.length > MAX_ACTION_ID_CHARS) {
    return { refusal: "malformed-action-id" };
  }
  if (request.mode !== undefined && request.mode !== "queue" && request.mode !== "send-now") {
    return { refusal: "malformed-mode" };
  }
  if (request.requestedMode !== undefined && request.requestedMode !== "queue" && request.requestedMode !== "send-now") {
    return { refusal: "malformed-mode" };
  }
  const mode = request.mode ?? "queue";
  const attachmentIds = request.attachments !== undefined
    ? attachments.map(attachment => attachment.id)
    : rawAttachmentIds;
  // Backstop: revision values beyond safe integers cannot alias.
  if (!Number.isSafeInteger(request.draftRevision) || request.draftRevision < 0) {
    return { refusal: "draft-revision-out-of-range" };
  }
  // A key is host-minted; an out-of-range one is a programming error, never a
  // user refusal. Drop it rather than reject the submission.
  const idempotencyKey =
    typeof request.idempotencyKey === "string"
    && request.idempotencyKey.length > 0
    && request.idempotencyKey.length <= MAX_IDEMPOTENCY_KEY_CHARS
      ? request.idempotencyKey
      : undefined;
  return {
    text: request.text,
    actionId: request.actionId,
    draftRevision: request.draftRevision,
    attachments,
    attachmentIds,
    idempotencyKey,
    mode,
    requestedMode: request.requestedMode ?? mode,
  };
}

export function createSubmissionAcceptance(deps: AcceptanceDeps) {
  const records = new Map<string, SubmissionAcceptanceRecord>();
  const tombstones = new Map<string, SubmissionTombstone>();
  /** Owner released while the record was in flight — tombstone on settle. */
  const pendingRelease = new Set<string>();
  let counter = 0;
  const key = (identity: SubmissionIdentity, actionId: string): string =>
    `${identity.runtimeId}|${identity.projectId}|${identity.chatId}|${actionId}`;

  /** Server-minted action ids; the counter cannot alias at precision limits. */
  function mintActionId(): ActionIdMint {
    if (counter >= Number.MAX_SAFE_INTEGER) return { kind: "exhausted" };
    counter += 1;
    return { kind: "minted", actionId: `action-${counter}` };
  }

  /** Replace a settled live record with its payload-free tombstone. */
  function tombstoneLive(
    recordKey: string,
    record: SubmissionAcceptanceRecord,
    transferred = false,
  ): SubmissionTombstone {
    const tombstone: SubmissionTombstone = Object.freeze({
      identity: record.identity,
      actionId: record.actionId,
      outcome: record.outcome,
      digest: payloadDigest(record.text),
      attachmentsDigest: attachmentIdsDigest(record.attachments.map(attachment => attachment.id)),
      ...(transferred ? { transferred: true as const } : {}),
    });
    records.delete(recordKey);
    tombstones.set(recordKey, tombstone);
    return tombstone;
  }

  /** The synchronous acceptance gate — never awaits, never mutates twice. */
  function accept(request: AcceptanceRequest): AcceptanceVerdict {
    const validated = validate(request);
    if ("refusal" in validated) {
      deps.log.warn(`submissionAcceptance: refused ${validated.refusal}`);
      return { status: "refused", reason: validated.refusal };
    }
    const recordKey = key(request.identity, validated.actionId);
    // Identity resolves before busy-ness: a replay of an action that is still
    // in flight must report its own record, never a fresh `busy` refusal.
    // An acknowledged action stays blocked — the digest decides
    // whether this is the same payload (replay) or a conflict.
    const previous = tombstones.get(recordKey);
    if (previous !== undefined) {
      if (
        previous.digest === payloadDigest(validated.text)
        && previous.attachmentsDigest === attachmentIdsDigest(validated.attachmentIds)
      ) {
        return { status: "replayed-tombstone", tombstone: previous };
      }
      deps.log.warn(`submissionAcceptance: acknowledged action id conflict on ${request.identity.chatId}`);
      return { status: "refused", reason: "action-conflict" };
    }
    const existing = records.get(recordKey);
    if (existing !== undefined) {
      // Action ID reuse: same captured payload replays the immutable record
      // without a second prompt; a different payload refuses.
      if (
        existing.text === validated.text
        && existing.draftRevision === validated.draftRevision
        && existing.requestedMode === validated.requestedMode
        && sameDescriptors(existing.attachments, validated.attachments)
      ) {
        return { status: "replayed", record: existing };
      }
      deps.log.warn(`submissionAcceptance: action id conflict on ${request.identity.chatId}`);
      return { status: "refused", reason: "action-conflict" };
    }
    if (deps.busy(request.identity.chatId)) return { status: "refused", reason: "busy" };
    const record: SubmissionAcceptanceRecord = {
      identity: request.identity,
      actionId: validated.actionId,
      draftRevision: validated.draftRevision,
      text: validated.text,
      acceptedAt: Date.now(),
      attachments: validated.attachments,
      ...(validated.idempotencyKey !== undefined ? { idempotencyKey: validated.idempotencyKey } : {}),
      mode: validated.mode,
      requestedMode: validated.requestedMode,
      outcome: "accepted",
    };
    records.set(recordKey, record);
    return { status: "accepted", record };
  }

  /**
   * Settle transitions only the outcome; the capture stays immutable.
   * `uncertain` is terminal: no transition leaves it.
   */
  function settle(
    record: SubmissionAcceptanceRecord,
    outcome: "sent" | "failed" | "uncertain",
    error?: string,
    failureKind?: FailureKind,
  ): SubmissionAcceptanceRecord {
    const recordKey = key(record.identity, record.actionId);
    const live = records.get(recordKey);
    if (live === undefined || live !== record || live.outcome !== "accepted") return record;
    live.outcome = outcome;
    if (error !== undefined) live.error = error;
    if (failureKind !== undefined) live.failureKind = failureKind;
    if (pendingRelease.delete(recordKey)) tombstoneLive(recordKey, live);
    return live;
  }

  /** Acknowledge a settled receipt — payload becomes a digest. */
  function ack(identity: SubmissionIdentity, actionId: string): AckOutcome {
    const recordKey = key(identity, actionId);
    const live = records.get(recordKey);
    if (live === undefined) return tombstones.has(recordKey) ? { kind: "acked" } : { kind: "unknown" };
    if (live.outcome === "accepted") return { kind: "in-flight" };
    tombstoneLive(recordKey, live);
    return { kind: "acked" };
  }

  /**
   * The destination (the failed-work owner) has taken the
   * payload — release the source in the same step. Only a settled
   * `failed`/`uncertain` record can be transferred; unknown or in-flight
   * returns false and touches nothing.
   */
  function transfer(identity: SubmissionIdentity, actionId: string): boolean {
    const recordKey = key(identity, actionId);
    const live = records.get(recordKey);
    if (live === undefined) return false;
    if (live.outcome !== "failed" && live.outcome !== "uncertain") return false;
    tombstoneLive(recordKey, live, true);
    return true;
  }

  /**
   * 51 gap: an explicitly dropped queued item (remove, clear, stop) releases
   * its capture without claiming a delivery outcome. No tombstone is written:
   * a later lookup answers `unknown`, never a false `sent`/`failed`.
   */
  function drop(record: SubmissionAcceptanceRecord): boolean {
    const recordKey = key(record.identity, record.actionId);
    const live = records.get(recordKey);
    if (live === undefined || live !== record || live.outcome !== "accepted") return false;
    records.delete(recordKey);
    pendingRelease.delete(recordKey);
    return true;
  }

  /** The user edited a message that still waits: the same action, a new text. */
  function amend(record: SubmissionAcceptanceRecord, text: string): SubmissionAcceptanceRecord {
    const recordKey = key(record.identity, record.actionId);
    if (records.get(recordKey) !== record || record.outcome !== "accepted") return record;
    const next: SubmissionAcceptanceRecord = { ...record, text };
    records.set(recordKey, next);
    return next;
  }

  /** Release every live record of an owner: settled now, in-flight on settle. */
  function releaseOwner(tabId: string): number {
    let released = 0;
    for (const [recordKey, record] of [...records]) {
      if (record.identity.tabId !== tabId) continue;
      if (record.outcome === "accepted") {
        pendingRelease.add(recordKey);
        continue;
      }
      tombstoneLive(recordKey, record);
      released += 1;
    }
    return released;
  }

  /** Live text length owned by a tab context — the character cap. */
  function pendingTextChars(tabId: string): number {
    let total = 0;
    for (const record of records.values()) {
      if (record.identity.tabId === tabId) total += record.text.length;
    }
    return total;
  }

  /** Live (payload-retaining) records in acceptance order. */
  function byOwner(tabId: string): SubmissionAcceptanceRecord[] {
    // The Map's insertion order IS acceptance order; a wall-clock sort
    // misorders same-millisecond records and can invert on a clock step.
    return [...records.values()]
      .filter(record => record.identity.tabId === tabId);
  }

  /** The payload-free uncertain outcomes of one owner. They are settled
   * and tombstoned, yet the notice they stand for must survive a resume. */
  function uncertainTombstonesByOwner(tabId: string): SubmissionTombstone[] {
    return [...tombstones.values()]
      .filter(tombstone =>
        tombstone.identity.tabId === tabId
        && tombstone.outcome === "uncertain"
        && tombstone.transferred !== true);
  }

  /** A retired chat keeps no notice: its tombstone has no reader left. */
  function retireChat(chatId: string): number {
    let dropped = 0;
    for (const [recordKey, tombstone] of [...tombstones]) {
      if (tombstone.identity.chatId !== chatId) continue;
      tombstones.delete(recordKey);
      dropped += 1;
    }
    return dropped;
  }

  return {
    accept,
    settle,
    byOwner,
    ack,
    releaseOwner,
    pendingTextChars,
    mintActionId,
    transfer,
    drop,
    amend,
    uncertainTombstonesByOwner,
    retireChat,
    record(identity: SubmissionIdentity, actionId: string): SubmissionAcceptanceRecord | undefined {
      return records.get(key(identity, actionId));
    },
    tombstone(identity: SubmissionIdentity, actionId: string): SubmissionTombstone | undefined {
      return tombstones.get(key(identity, actionId));
    },
  };
}

export type SubmissionAcceptance = ReturnType<typeof createSubmissionAcceptance>;
