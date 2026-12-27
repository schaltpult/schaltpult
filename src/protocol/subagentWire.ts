// The draft subagent members (`subagent_update`, `session_message`,
// `session_message_chunk`) and their one adapter into explicit patch ops. Both
// protocol versions carry the same fields, so both normalizers use this module.
// The generated mirrors validate a frame first; every field used here is guarded
// again, and a malformed known member is dropped for that update while unknown
// extra fields are ignored. Pure module: zod only — no SDK/Node/vscode imports.
//
// Two differences between the versions stay outside: v2 patches `_meta` by key
// and v1 replaces it whole (nothing reads it by key), and only a v1 client
// advertises `subagents: {}` (it is baseline on v2).
//
// The SDK ships `cwd`/`additionalDirectories` as plain strings; this schema
// keeps that shape and adds only the still-draft `title`/`description`. The
// RFD's absolute-path MUST is enforced at the presentation layer
// (childNode.applyDirectories: diagnosed, never presented), not on the wire.

import * as z from "zod/v4";
import { CLEAR, KEEP, set, type NormalizedForegroundState, type Patch } from "./normalized.js";
import { isPlainObject, nonEmptyString } from "../util/guards.js";

/** Absolute POSIX / Windows-drive / UNC directory (childNode validation). */
export function isAbsoluteDirectory(value: string): boolean {
  return /^([a-zA-Z]:[\\/]|[\\/])/.test(value);
}

/** Explicit internal op for a single directory (never a nullable wire value). */
export type DirectoryPatch = Patch<string>;
/** Explicit internal op for the directories list (whole-field replace). */
export type DirectoriesPatch = Patch<string[]>;

/** Draft state view: the four known snapshots plus an opaque custom tag. */
export type StateView =
  | { kind: "running" }
  | { kind: "requires_action" }
  | { kind: "idle"; stopReason: string | null | undefined; usage?: unknown }
  | { kind: "unknown" }
  | { kind: "unknown-discriminator"; tag: string; payload: Record<string, unknown> };

const zMetaWire = z.record(z.string(), z.unknown()).nullish();

const zCapabilitiesWire = z
  .object({ cancel: z.object({}).nullish(), _meta: zMetaWire })
  .nullish();

const zStateWire = z.looseObject({ state: z.string() }).nullish();

export type ContentBlockView = { type: string };

/**
 * The draft `subagent_update` member: the SDK 2.4.0 upstream field set
 * (cwd / additionalDirectories included, plain shape) plus the still-draft
 * title/description. Validated in the parser slot.
 */
export const subagentUpdateSchema = z.looseObject({
  sessionUpdate: z.literal("subagent_update"),
  sessionId: z.string(),
  title: z.string().nullish(),
  description: z.string().nullish(),
  capabilities: zCapabilitiesWire,
  state: zStateWire,
  _meta: zMetaWire,
  cwd: z.string().nullish(),
  additionalDirectories: z.array(z.string()).nullish(),
});

export type SubagentUpdateOps = {
  childSessionId: string;
  title: Patch<string>;
  description: Patch<string>;
  capabilities: Patch<Record<string, unknown>>;
  state: Patch<StateView>;
  dirs: { cwd: DirectoryPatch; additionalDirectories: DirectoriesPatch };
  _meta: Patch<Record<string, unknown>>;
};

/** A chunk content block with its fields intact ({type} plus text/data/...). */
export type ContentBlockWithFields = { type: string } & Record<string, unknown>;

export type SessionMessageChunkOps = {
  messageId: string;
  contentBlock: ContentBlockWithFields;
  /** Chunk metadata belongs to THIS chunk — it never patches message _meta. */
  _meta: Record<string, unknown> | null | undefined;
};

export type SessionMessageOps = {
  messageId: string;
  senderSessionId: Patch<string>;
  recipientSessionId: Patch<string>;
  senderMessageId: Patch<string>;
  recipientMessageId: Patch<string>;
  content: Patch<ReadonlyArray<ContentBlockView>>;
  _meta: Patch<Record<string, unknown>>;
};

const isContentBlock = (value: unknown): value is ContentBlockWithFields => isPlainObject(value) && nonEmptyString(value.type);
const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

/** Optional nullable scalar: undefined = unchanged, null = clear, string =
 *  set. Any other type is malformed for a known field. */
function stringPatch(update: Record<string, unknown>, key: string): Patch<string> | undefined {
  if (!(key in update)) return KEEP;
  const value = update[key];
  if (value === undefined) return KEEP;
  if (value === null) return CLEAR;
  return typeof value === "string" ? set(value) : undefined;
}

function metaPatch(value: unknown): Patch<Record<string, unknown>> {
  if (value === undefined) return KEEP;
  if (value === null) return CLEAR;
  return isPlainObject(value) ? set(value) : CLEAR;
}

/** `StateUpdate` → the internal snapshot view. `background`/`_meta` are not
 *  part of the child work-state model; `usage` is retained for the idle
 *  outcome like v1. A custom discriminator keeps its payload verbatim. */
function stateViewOf(raw: Record<string, unknown>): StateView | undefined {
  const state = raw.state;
  if (typeof state !== "string" || state.length === 0) return undefined;
  if (state === "running") return { kind: "running" };
  if (state === "requires_action") return { kind: "requires_action" };
  if (state === "unknown") return { kind: "unknown" };
  if (state === "idle") {
    const stopReason = raw.stopReason;
    return {
      kind: "idle",
      stopReason: typeof stopReason === "string" || stopReason === null ? stopReason : undefined,
      usage: "usage" in raw && raw.usage !== null ? raw.usage : undefined,
    };
  }
  const { state: _tag, ...payload } = raw;
  return { kind: "unknown-discriminator", tag: state, payload };
}

/** A `state_update` on the child's own v2 stream, as one whole-field patch. */
export function statePatchOfForeground(update: NormalizedForegroundState): Patch<StateView> {
  if (update.state === "running") return set({ kind: "running" });
  if (update.state === "requires_action") return set({ kind: "requires_action" });
  if (update.state === "idle") {
    // The v2 idle `usage` is an unstable end-turn field the normalized model
    // does not carry; omitting it keeps the child outcome truthful.
    return { kind: "set", value: { kind: "idle", stopReason: update.stopReason ?? null } };
  }
  if (update.state === "unknown") return set({ kind: "unknown" });
  return {
    kind: "set",
    value: {
      kind: "unknown-discriminator",
      tag: update.state,
      payload: update.statePayload ?? {},
    },
  };
}

function statePatch(update: Record<string, unknown>): Patch<StateView> | undefined {
  if (!("state" in update) || update.state === undefined) return KEEP;
  if (update.state === null) return CLEAR;
  if (!isPlainObject(update.state)) return undefined;
  const view = stateViewOf(update.state);
  return view !== undefined ? set(view) : undefined;
}

function cwdPatch(value: unknown): DirectoryPatch {
  if (value === undefined) return KEEP;
  if (value === null) return CLEAR;
  return typeof value === "string" ? set(value) : KEEP;
}

function directoriesPatch(value: unknown): DirectoriesPatch {
  if (value === undefined) return KEEP;
  if (value === null) return CLEAR;
  return isStringList(value) ? set(value) : KEEP;
}

/**
 * `subagent_update` → the association ops. `undefined`
 * means the member is malformed for a known field and is dropped for this
 * update (INV-B), never attached to a child.
 */
export function adaptSubagentUpdate(update: unknown): SubagentUpdateOps | undefined {
  if (!isPlainObject(update) || update.sessionUpdate !== "subagent_update") return undefined;
  if (!nonEmptyString(update.sessionId)) return undefined;

  const title = stringPatch(update, "title");
  const description = stringPatch(update, "description");
  if (title === undefined || description === undefined) return undefined;

  let capabilities: Patch<Record<string, unknown>>;
  if (!("capabilities" in update) || update.capabilities === undefined) {
    capabilities = KEEP;
  } else if (update.capabilities === null) {
    capabilities = CLEAR;
  } else if (isPlainObject(update.capabilities)) {
    capabilities = set(update.capabilities);
  } else {
    return undefined;
  }

  const state = statePatch(update);
  if (state === undefined) return undefined;

  return {
    childSessionId: update.sessionId,
    title,
    description,
    capabilities,
    state,
    dirs: {
      cwd: cwdPatch(update.cwd),
      additionalDirectories: directoriesPatch(update.additionalDirectories),
    },
    _meta: metaPatch(update._meta),
  };
}

/** `session_message` → the directed-message upsert ops. */
export function adaptSessionMessage(update: unknown): SessionMessageOps | undefined {
  if (!isPlainObject(update) || update.sessionUpdate !== "session_message") return undefined;
  if (!nonEmptyString(update.messageId)) return undefined;

  const senderSessionId = stringPatch(update, "senderSessionId");
  const recipientSessionId = stringPatch(update, "recipientSessionId");
  const senderMessageId = stringPatch(update, "senderMessageId");
  const recipientMessageId = stringPatch(update, "recipientMessageId");
  if (senderSessionId === undefined || recipientSessionId === undefined
    || senderMessageId === undefined || recipientMessageId === undefined) {
    return undefined;
  }

  let content: Patch<ReadonlyArray<ContentBlockView>>;
  if (!("content" in update) || update.content === undefined) content = KEEP;
  else if (update.content === null) content = CLEAR;
  else {
    if (!Array.isArray(update.content)) return undefined;
    const blocks = update.content.filter(isContentBlock);
    content = blocks.length === 0 ? CLEAR : set(blocks);
  }

  return {
    messageId: update.messageId,
    senderSessionId,
    recipientSessionId,
    senderMessageId,
    recipientMessageId,
    content,
    _meta: metaPatch(update._meta),
  };
}

/** `session_message_chunk` → one appended directed content block. */
export function adaptSessionMessageChunk(update: unknown): SessionMessageChunkOps | undefined {
  if (!isPlainObject(update) || update.sessionUpdate !== "session_message_chunk") return undefined;
  if (!nonEmptyString(update.messageId) || !isContentBlock(update.content)) return undefined;
  return {
    messageId: update.messageId,
    contentBlock: update.content,
    _meta: update._meta === null || isPlainObject(update._meta) ? update._meta : undefined,
  };
}
