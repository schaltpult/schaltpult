// Draft wire ops for the subagents RFD. The zod schemas
// here run INSIDE the SDK parser slot (via the generated SessionUpdate
// mirror). Pure module: zod only — no SDK/Node/vscode imports.
//
// SDK 2.4.0 shipped the RFD `cwd`/`additionalDirectories` fields natively
// (plain string / string[] | null); this schema keeps the upstream wire
// shape and adds only the still-draft `title`/`description`. The RFD's
// absolute-path MUST is enforced at the presentation layer
// (childNode.applyDirectories: diagnosed, never presented), not on the wire.

import * as z from "zod/v4";

/** Absolute POSIX / Windows-drive / UNC directory (childNode validation). */
export function isAbsoluteDirectory(value: string): boolean {
  return /^([a-zA-Z]:[\\/]|[\\/])/.test(value);
}

/** Nullable wire value → explicit op. Whole-field semantics by construction. */
export type Patch<T> = { kind: "unchanged" } | { kind: "clear" } | { kind: "set"; value: T };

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
type SubagentStateWire = z.infer<typeof zStateWire>;

export type ContentBlockView = { type: string };

/**
 * The draft `subagent_update` member: the SDK 2.4.0 upstream field set
 * (cwd / additionalDirectories included, plain shape) plus the still-draft
 * title/description. Validated in the parser slot — ops adaptation runs
 * here, never in a handler.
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
export type SubagentUpdateWire = z.infer<typeof subagentUpdateSchema>;

/**
 * Narrowing guard for the mirror's session_message member. The mirror already
 * validated the frame; this schema exists only so the parser can obtain the
 * typed value WITHOUT a cast (no unchecked casts on draft fields).
 */
export const sessionMessageWireSchema = z.object({
  sessionUpdate: z.literal("session_message"),
  messageId: z.string(),
  senderSessionId: z.string().nullish(),
  recipientSessionId: z.string().nullish(),
  senderMessageId: z.string().nullish(),
  recipientMessageId: z.string().nullish(),
  // LooseObject keeps block fields (text/data/…) — content must
  // survive the narrowing schema verbatim.
  content: z.array(z.looseObject({ type: z.string() })).nullish(),
  _meta: zMetaWire,
});
export type SessionMessageWire = z.infer<typeof sessionMessageWireSchema>;

/**
 * Narrowing guard for the chunk member. Chunk ops carry NO
 * participant/reference fields — identity and cross-view references belong
 * to whole-message upserts only.
 */
export const sessionMessageChunkWireSchema = z.object({
  sessionUpdate: z.literal("session_message_chunk"),
  messageId: z.string(),
  content: z.looseObject({ type: z.string() }),
  _meta: zMetaWire,
});
export type SessionMessageChunkWire = z.infer<typeof sessionMessageChunkWireSchema>;

export type SubagentUpdateOps = {
  childSessionId: string;
  title: Patch<string>;
  description: Patch<string>;
  capabilities: Patch<Record<string, unknown>>;
  state: Patch<StateView>;
  dirs: { cwd: DirectoryPatch; additionalDirectories: DirectoriesPatch };
  _meta: Patch<Record<string, unknown>>;
  raw: SubagentUpdateWire;
};

/** A chunk content block with its fields intact ({type} plus text/data/...). */
export type ContentBlockWithFields = { type: string } & Record<string, unknown>;

export type SessionMessageChunkOps = {
  messageId: string;
  contentBlock: ContentBlockWithFields;
  /** Chunk metadata belongs to THIS chunk — it never patches message _meta. */
  _meta: Record<string, unknown> | null | undefined;
  raw: SessionMessageChunkWire;
};

export type SessionMessageOps = {
  messageId: string;
  senderSessionId: Patch<string>;
  recipientSessionId: Patch<string>;
  senderMessageId: Patch<string>;
  recipientMessageId: Patch<string>;
  content: Patch<ReadonlyArray<ContentBlockView>>;
  _meta: Patch<Record<string, unknown>>;
  raw: SessionMessageWire;
};

function patchOf<T>(value: T | null | undefined): Patch<T> {
  if (value === undefined) return { kind: "unchanged" };
  if (value === null) return { kind: "clear" };
  return { kind: "set", value };
}

function adaptState(raw: SubagentStateWire): StateView {
  if (raw === undefined || raw === null) throw new Error("adaptState: caller must handle null/omitted");
  const { state, ...rest } = raw;
  if (state === "running") return { kind: "running" };
  if (state === "requires_action") return { kind: "requires_action" };
  if (state === "idle") {
    const stopReason = rest.stopReason;
    return {
      kind: "idle",
      stopReason: typeof stopReason === "string" || stopReason === null ? stopReason : undefined,
      usage: rest.usage,
    };
  }
  if (state === "unknown") return { kind: "unknown" };
  return { kind: "unknown-discriminator", tag: state, payload: rest };
}

function adaptStatePatch(value: SubagentStateWire): Patch<StateView> {
  if (value === undefined) return { kind: "unchanged" };
  if (value === null) return { kind: "clear" };
  return { kind: "set", value: adaptState(value) };
}

export function adaptSubagentUpdate(raw: SubagentUpdateWire): SubagentUpdateOps {
  return {
    childSessionId: raw.sessionId,
    title: patchOf(raw.title),
    description: patchOf(raw.description),
    capabilities: patchOf(raw.capabilities),
    state: adaptStatePatch(raw.state),
    dirs: {
      cwd: patchOf(raw.cwd),
      additionalDirectories: patchOf(raw.additionalDirectories),
    },
    _meta: patchOf(raw._meta),
    raw,
  };
}

export function adaptSessionMessageChunk(raw: SessionMessageChunkWire): SessionMessageChunkOps {
  return {
    messageId: raw.messageId,
    contentBlock: raw.content,
    _meta: raw._meta,
    raw,
  };
}

export function adaptSessionMessage(raw: SessionMessageWire): SessionMessageOps {
  return {
    messageId: raw.messageId,
    senderSessionId: patchOf(raw.senderSessionId),
    recipientSessionId: patchOf(raw.recipientSessionId),
    senderMessageId: patchOf(raw.senderMessageId),
    recipientMessageId: patchOf(raw.recipientMessageId),
    content: patchOf(raw.content),
    _meta: patchOf(raw._meta),
    raw,
  };
}

