// V7: v2 draft subagent members normalized into the same internal child events
// the v1 adapter (`../subagentWire.ts`) produces. Pure: no SDK import, no
// state. The v2 mirror (`sessionUpdateMirror.ts`) validates the frame first;
// every field used here is guarded again (INV-B), and a malformed known member
// is dropped for that update while unknown extra fields are ignored.
//
// Field-by-field, v1 draft (RFD) vs v2 draft:
//
// | field                          | v1 draft                       | v2 draft                          |
// | ------------------------------ | ------------------------------ | --------------------------------- |
// | subagent_update.sessionId      | required                       | required — same                   |
// | title / description            | omitted=keep, null=clear, str  | same                              |
// | capabilities                   | whole-field replace; `cancel`  | same; `_meta` inside is key-level |
// |                                | is a positive object marker     | patched (unused by this client)   |
// | state                          | whole-field replace; running/   | same `StateUpdate` shape; `unknown`|
// |                                | requires_action/idle(+usage)/   | is baseline here and `background` |
// |                                | unknown/custom snapshots        | + `_meta` are extra fields        |
// | cwd / additionalDirectories    | omitted=keep, null=clear, value | same; the v2 mirror validates     |
// |                                | (absolute path enforced at the  | absolute paths on the wire        |
// |                                | presentation layer)             |                                   |
// | top-level _meta                | replaces the stored object      | patches stored metadata by key    |
// |                                | whole                           | (no consumer in this client)      |
// | capability negotiation         | client advertises `subagents:{}`| baseline; no client marker        |
//
// | session_message field          | v1 draft                       | v2 draft                          |
// | ------------------------------ | ------------------------------ | --------------------------------- |
// | messageId                      | required                       | required — same                   |
// | sender/recipientSessionId      | optional nullable patch        | same                              |
// | sender/recipientMessageId      | optional nullable patch        | same                              |
// | content                        | omitted=keep, null/[]=clear,    | same                              |
// |                                | array=replace                  |                                   |
// | _meta                          | replaces whole                 | key-level patch (no consumer)     |
// | session_message_chunk.content  | one block, required            | same                              |
// | session_message_chunk._meta    | chunk-scoped                   | same                              |
//
// v2 differences that matter here: `_meta` patch granularity (the internal
// record keeps an object and nothing reads it) and the v1 client capability
// (v2 sends none — `v2InitializeRequest`). Everything else maps one to one.

import type { NormalizedForegroundState } from "../normalized.js";
import type {
  ContentBlockWithFields,
  DirectoriesPatch,
  DirectoryPatch,
  Patch,
  SessionMessageChunkOps,
  SessionMessageOps,
  SessionMessageWire,
  StateView,
  SubagentUpdateOps,
  ContentBlockView,
} from "../subagentWire.js";
import { isPlainObject, nonEmptyString } from "../../util/guards.js";

/** A raw v2 update as the mirror hands it over (payload values already
 *  defaulted/stripped by the generated parser). */
type V2Update = Record<string, unknown> & { sessionUpdate: string };

/** Optional nullable scalar: undefined = unchanged, null = clear, string =
 *  set. Any other type is malformed for a known field. */
function stringPatch(update: V2Update, key: string): Patch<string> | undefined {
  if (!(key in update)) return { kind: "unchanged" };
  const value = update[key];
  if (value === undefined) return { kind: "unchanged" };
  if (value === null) return { kind: "clear" };
  return typeof value === "string" ? { kind: "set", value } : undefined;
}

function metaPatch(value: unknown): Patch<Record<string, unknown>> {
  if (value === undefined) return { kind: "unchanged" };
  if (value === null) return { kind: "clear" };
  return isPlainObject(value) ? { kind: "set", value } : { kind: "clear" };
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
  if (update.state === "running") return { kind: "set", value: { kind: "running" } };
  if (update.state === "requires_action") return { kind: "set", value: { kind: "requires_action" } };
  if (update.state === "idle") {
    // The v2 idle `usage` is an unstable end-turn field the normalized model
    // does not carry; omitting it keeps the child outcome truthful.
    return { kind: "set", value: { kind: "idle", stopReason: update.stopReason ?? null } };
  }
  if (update.state === "unknown") return { kind: "set", value: { kind: "unknown" } };
  return {
    kind: "set",
    value: {
      kind: "unknown-discriminator",
      tag: update.state,
      payload: update.statePayload ?? {},
    },
  };
}

function statePatch(update: V2Update): Patch<StateView> | undefined {
  if (!("state" in update) || update.state === undefined) return { kind: "unchanged" };
  if (update.state === null) return { kind: "clear" };
  if (!isPlainObject(update.state)) return undefined;
  const view = stateViewOf(update.state);
  return view !== undefined ? { kind: "set", value: view } : undefined;
}

function cwdPatch(value: unknown): DirectoryPatch {
  if (value === undefined) return { kind: "unchanged" };
  if (value === null) return { kind: "clear" };
  return typeof value === "string" ? { kind: "set", value } : { kind: "unchanged" };
}

function directoriesPatch(value: unknown): DirectoriesPatch {
  if (value === undefined) return { kind: "unchanged" };
  if (value === null) return { kind: "clear" };
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    return { kind: "unchanged" };
  }
  return { kind: "set", value: value as string[] };
}

type RawState = { [field: string]: unknown; state: string };
type RawCapabilities = { cancel?: {} | null; _meta?: Record<string, unknown> | null };

function rawStateOf(value: unknown): RawState | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!isPlainObject(value) || typeof value.state !== "string") return undefined;
  return { ...value, state: value.state };
}

function rawCapabilitiesOf(value: unknown): RawCapabilities | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!isPlainObject(value)) return undefined;
  const out: RawCapabilities = {};
  if ("cancel" in value) out.cancel = isPlainObject(value.cancel) ? value.cancel : null;
  if (isPlainObject(value._meta)) out._meta = value._meta;
  else if (value._meta === null) out._meta = null;
  return out;
}

/**
 * v2 `subagent_update` → the association ops v1 already produces. `undefined`
 * means the member is malformed for a known field and is dropped for this
 * update (INV-B), never attached to a child.
 */
export function adaptV2SubagentUpdate(raw: unknown): SubagentUpdateOps | undefined {
  if (!isPlainObject(raw) || raw.sessionUpdate !== "subagent_update") return undefined;
  const update = raw as V2Update;
  if (!nonEmptyString(update.sessionId)) return undefined;

  const title = stringPatch(update, "title");
  const description = stringPatch(update, "description");
  if (title === undefined || description === undefined) return undefined;

  let capabilities: Patch<Record<string, unknown>>;
  if (!("capabilities" in update) || update.capabilities === undefined) {
    capabilities = { kind: "unchanged" };
  } else if (update.capabilities === null) {
    capabilities = { kind: "clear" };
  } else if (isPlainObject(update.capabilities)) {
    capabilities = { kind: "set", value: update.capabilities };
  } else {
    return undefined;
  }

  const state = statePatch(update);
  if (state === undefined) return undefined;

  const rawCapabilities = rawCapabilitiesOf(update.capabilities);
  const rawState = rawStateOf(update.state);
  const rawMeta = isPlainObject(update._meta) ? update._meta : update._meta === null ? null : undefined;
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
    raw: {
      sessionUpdate: "subagent_update",
      sessionId: update.sessionId,
      ...(typeof update.title === "string" || update.title === null ? { title: update.title } : {}),
      ...(typeof update.description === "string" || update.description === null
        ? { description: update.description }
        : {}),
      ...(rawCapabilities !== undefined ? { capabilities: rawCapabilities } : {}),
      ...(rawState !== undefined ? { state: rawState } : {}),
      ...(typeof update.cwd === "string" || update.cwd === null ? { cwd: update.cwd } : {}),
      ...(Array.isArray(update.additionalDirectories) || update.additionalDirectories === null
        ? { additionalDirectories: update.additionalDirectories as string[] | null }
        : {}),
      ...(rawMeta !== undefined ? { _meta: rawMeta } : {}),
    },
  };
}

function identityPatch(update: V2Update, key: string): Patch<string> | undefined {
  if (!(key in update) || update[key] === undefined) return { kind: "unchanged" };
  const value = update[key];
  if (value === null) return { kind: "clear" };
  return typeof value === "string" ? { kind: "set", value } : undefined;
}

function contentBlocks(value: unknown): ContentBlockView[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const blocks: ContentBlockView[] = [];
  for (const entry of value) {
    if (!isPlainObject(entry) || !nonEmptyString(entry.type)) continue;
    blocks.push(entry as ContentBlockWithFields);
  }
  return blocks;
}

function rawIdentity(update: V2Update, key: string): string | null | undefined {
  const value = update[key];
  return typeof value === "string" || value === null ? value : undefined;
}

/** v2 `session_message` → the directed-message upsert ops. */
export function adaptV2SessionMessage(raw: unknown): SessionMessageOps | undefined {
  if (!isPlainObject(raw) || raw.sessionUpdate !== "session_message") return undefined;
  const update = raw as V2Update;
  if (!nonEmptyString(update.messageId)) return undefined;

  const senderSessionId = identityPatch(update, "senderSessionId");
  const recipientSessionId = identityPatch(update, "recipientSessionId");
  const senderMessageId = identityPatch(update, "senderMessageId");
  const recipientMessageId = identityPatch(update, "recipientMessageId");
  if (senderSessionId === undefined || recipientSessionId === undefined
    || senderMessageId === undefined || recipientMessageId === undefined) {
    return undefined;
  }

  let content: Patch<ReadonlyArray<ContentBlockView>>;
  if (!("content" in update) || update.content === undefined) content = { kind: "unchanged" };
  else if (update.content === null) content = { kind: "clear" };
  else {
    const blocks = contentBlocks(update.content);
    if (blocks === undefined) return undefined;
    content = blocks.length === 0 ? { kind: "clear" } : { kind: "set", value: blocks };
  }

  return {
    messageId: update.messageId,
    senderSessionId,
    recipientSessionId,
    senderMessageId,
    recipientMessageId,
    content,
    _meta: metaPatch(update._meta),
    raw: {
      sessionUpdate: "session_message",
      messageId: update.messageId,
      ...(rawIdentity(update, "senderSessionId") !== undefined
        ? { senderSessionId: rawIdentity(update, "senderSessionId") }
        : {}),
      ...(rawIdentity(update, "recipientSessionId") !== undefined
        ? { recipientSessionId: rawIdentity(update, "recipientSessionId") }
        : {}),
      ...(rawIdentity(update, "senderMessageId") !== undefined
        ? { senderMessageId: rawIdentity(update, "senderMessageId") }
        : {}),
      ...(rawIdentity(update, "recipientMessageId") !== undefined
        ? { recipientMessageId: rawIdentity(update, "recipientMessageId") }
        : {}),
      ...(update.content === null
        ? { content: null }
        : Array.isArray(update.content) ? { content: contentBlocks(update.content) } : {}),
      ...(isPlainObject(update._meta) ? { _meta: update._meta } : update._meta === null ? { _meta: null } : {}),
    } satisfies SessionMessageWire,
  };
}

/** v2 `session_message_chunk` → one appended directed content block. */
export function adaptV2SessionMessageChunk(raw: unknown): SessionMessageChunkOps | undefined {
  if (!isPlainObject(raw) || raw.sessionUpdate !== "session_message_chunk") return undefined;
  const update = raw as V2Update;
  if (!nonEmptyString(update.messageId) || !isPlainObject(update.content)) return undefined;
  if (!nonEmptyString(update.content.type)) return undefined;
  return {
    messageId: update.messageId,
    contentBlock: update.content as ContentBlockWithFields,
    _meta: update._meta === null || isPlainObject(update._meta) ? update._meta : undefined,
    raw: {
      sessionUpdate: "session_message_chunk",
      messageId: update.messageId,
      content: update.content as ContentBlockWithFields,
      ...(update._meta !== undefined ? { _meta: update._meta as Record<string, unknown> | null } : {}),
    },
  };
}
