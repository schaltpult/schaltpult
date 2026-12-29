// Protocol-neutral update model. Every protocol version
// normalizes its wire traffic into this union at the connection, before the chat
// aggregate and the timeline reducer see it; the internal model is v2-shaped and the v1
// adapter projects into it. v2 traffic is never converted back to v1.
//
// `Patch<T>` is v2's three-state field: `keep` (field omitted), `clear`
// (explicit null) and `set` (concrete value). v1's null means keep, so the
// adapter emits clear only where v1's absence means an explicit "no value"
// (the usage cost). Never model a v2 patch field as `T | null | undefined`.

import type { ConfigOptionView, SlashCommandView } from "../domain/acpProjection.js";
import type { NormalizedDiff } from "./diff.js";
import type { SessionMessageChunkOps, SessionMessageOps, SubagentUpdateOps } from "./subagentWire.js";

export type Patch<T> =
  | { kind: "keep" }
  | { kind: "clear" }
  | { kind: "set"; value: T };

/** Explicit "unchanged" for object literals; assignable to every Patch<T>. */
export const KEEP: Patch<never> = { kind: "keep" };
/** Explicit "cleared" for object literals; assignable to every Patch<T>. */
export const CLEAR: Patch<never> = { kind: "clear" };
export const set = <T>(value: T): Patch<T> => ({ kind: "set", value });

/** Fold one tri-state patch onto the current value: keep preserves, clear
 *  removes, set replaces. */
export function applyPatch<T>(current: T | undefined, patch: Patch<T>): T | undefined {
  if (patch.kind === "keep") return current;
  if (patch.kind === "clear") return undefined;
  return patch.value;
}

/** Whether applying the patch changes the field (`keep` never does). */
export function patchChanged<T>(
  patch: Patch<T>,
): patch is { kind: "clear" } | { kind: "set"; value: T } {
  return patch.kind !== "keep";
}

/** `applyPatch` plus the `changed` flag consumers report as progress. */
export function applyPatchDetailed<T>(
  current: T | undefined,
  patch: Patch<T>,
): { value: T | undefined; changed: boolean } {
  return { value: applyPatch(current, patch), changed: patchChanged(patch) };
}

export type NormalizedRole = "user" | "agent" | "thought";

/** Content block as the renderer consumes it; extra fields stay verbatim for
 * the host-side validators (image ingress reads data/mimeType). */
export type NormalizedContentBlock = { type: string; text?: string; [field: string]: unknown };

/** One `ToolCallContent` entry (`{type:"content"|"diff"|"terminal",...}`). */
export type NormalizedToolContent = {
  type: string;
  content?: NormalizedContentBlock;
  /** Present on a v2 `type: "diff"` item: the neutral diff form. v1 adapters
   *  keep the raw `path`/`oldText`/`newText` item unchanged. */
  diff?: NormalizedDiff;
  [field: string]: unknown;
};

/** Tool-call upsert fields. Every field is required so "unchanged" is an
 * explicit `KEEP`, never an accidental omission. `name` is the one exception:
 * v1 traffic never mapped it (the adapter predates the field), so v1 omits it
 * while v2 always carries a tri-state value. */
export type NormalizedToolFields = {
  title: Patch<string>;
  kind: Patch<string>;
  status: Patch<string>;
  content: Patch<NormalizedToolContent[]>;
  locations: Patch<unknown>;
  rawInput: Patch<unknown>;
  rawOutput: Patch<unknown>;
  name?: Patch<string>;
  /** v2: `capabilities.cancel` support marker; absent on v1 (which has no
   *  item-cancel control). A concrete object replaces the whole marker. */
  capabilities?: Patch<NormalizedItemCapabilities>;
};

/** Client-initiated controls an item advertises (v2 `capabilities`). */
export type NormalizedItemCapabilities = { cancel: boolean };

/** One plan entry with its version vocabulary resolved. `null` preserves the
 *  position of an entry the normaliser rejected, so the reducer's in-order
 *  skip count and 100-entry cap stay unchanged. v2 sets the known flags; v1
 *  omits them (closed vocabulary). */
export type NormalizedPlanEntry = {
  content: string;
  status: string;
  priority: string;
  statusKnown?: boolean;
  priorityKnown?: boolean;
};

/** `type` is the v2 tagged-union discriminator (`items` on v1). */
export type NormalizedPlan = {
  /** Absent for v1's `plan`: that one belongs to the current user turn. */
  planId?: string;
  type: string;
  entries: Patch<readonly (NormalizedPlanEntry | null)[]>;
  markdown: Patch<string>;
  /** The file that holds a Markdown plan, as the agent reports it. */
  path?: string;
  /** Full `plan` payload for a custom/future `type`, preserved
   *  verbatim so it can be forwarded or displayed generically (V5). */
  raw?: unknown;
};

export type NormalizedTerminalSize = { cols: number; rows: number };
export type NormalizedTerminalExitStatus = { exitCode: number | null; signal: string | null };

/** Agent-owned display terminal; fields patch like tool calls,
 * except `output` which is a byte snapshot. `output` is the raw base64
 * `TerminalOutput.data` string; V6 decodes it. */
export type NormalizedTerminalFields = {
  command: Patch<string>;
  cwd: Patch<string>;
  size: Patch<NormalizedTerminalSize>;
  output: Patch<string>;
  exitStatus: Patch<NormalizedTerminalExitStatus>;
  /** v2 only, patched like the other fields; absent means no update. */
  capabilities?: Patch<NormalizedItemCapabilities>;
};

export type NormalizedMessage = {
  kind: "message";
  role: NormalizedRole;
  messageId: string;
  content: Patch<readonly NormalizedContentBlock[]>;
};

export type NormalizedMessageChunk = {
  kind: "messageChunk";
  role: NormalizedRole;
  messageId?: string;
  /** v2 only: the chunk belongs to the message with this id, wherever its row
   *  is. A v1 chunk continues the open run only. */
  keyed?: true;
  append: NormalizedContentBlock;
};

export type NormalizedTool = {
  kind: "tool";
  toolCallId: string;
  /** v1: `tool_call` creates, `tool_call_update` never does. v2: every
   * upsert may create (first seen id). */
  create: boolean;
  /** v2 only: an update for a known id patches it (v1's duplicate creation
   * stays a no-op). Set by the v2 normalizer on every tool upsert. */
  upsert?: boolean;
  fields: NormalizedToolFields;
};

/** v2 `tool_call_content_chunk`: appends one content item (V5). */
export type NormalizedToolContentChunk = {
  kind: "toolContentChunk";
  toolCallId: string;
  append: NormalizedToolContent;
};

export type NormalizedForegroundState = {
  kind: "foregroundState";
  /** Stable values: running | idle | requires_action. Open for future ones. */
  state: string;
  stopReason?: string;
  error?: unknown;
  background?: readonly unknown[];
  /** v2 only: every field of a custom/future state discriminator, preserved
   *  verbatim (the open-enum rule); absent for the known states. */
  statePayload?: Record<string, unknown>;
};

type NormalizedCommands = {
  kind: "commands";
  /** `keep`: the reported list was malformed. */
  commands: Patch<SlashCommandView[]>;
};
/** `configOptionUpdate` and the v1 legacy modes update share one variant. */
export type NormalizedOptions = {
  kind: "options";
  /** `keep`: a mode update, or a malformed list. */
  configOptions: Patch<ConfigOptionView[]>;
  currentModeId: Patch<string>;
};
export type NormalizedUsage = {
  kind: "usage";
  /** v2: omitted = keep, `null` = clear, a non-negative integer = replace; v1 always sets. */
  used: Patch<number>;
  size: Patch<number>;
  cost: Patch<unknown>;
};
export type NormalizedSessionInfo = {
  kind: "sessionInfo";
  title: Patch<string>;
  updatedAt: Patch<string>;
};

/** An agent notice; the severity is an open enum. */
export type NormalizedNotice = { severity: string; title: string; description?: string };

/** One position in the session history. */
export type NormalizedCursor = { cursorId: string; anchor?: unknown; capabilities?: unknown };

/** A context compaction, keyed by its id; the first update creates it as `in_progress`. */
export type NormalizedCompaction = {
  kind: "compaction";
  compactionId: string;
  status: Patch<string>;
  summary: Patch<readonly NormalizedContentBlock[]>;
  error: Patch<string>;
};

export type NormalizedUpdate =
  | NormalizedMessage
  | NormalizedMessageChunk
  | NormalizedTool
  | NormalizedToolContentChunk
  | { kind: "plan"; plan: NormalizedPlan }
  | { kind: "planRemoved"; planId: string }
  | NormalizedForegroundState
  | { kind: "terminal"; terminalId: string; fields: NormalizedTerminalFields }
  | { kind: "terminalChunk"; terminalId: string; data: string }
  | NormalizedCommands
  | NormalizedOptions
  | NormalizedUsage
  | NormalizedSessionInfo
  | { kind: "notice"; notice: NormalizedNotice }
  | NormalizedCompaction
  | { kind: "compactionChunk"; compactionId: string; append: NormalizedContentBlock }
  | { kind: "replayComplete" }
  | { kind: "subagent"; ops: SubagentUpdateOps }
  | { kind: "sessionMessage"; ops: SessionMessageOps }
  | { kind: "sessionMessageChunk"; ops: SessionMessageChunkOps }
  | { kind: "cursor"; cursor: NormalizedCursor }
  | { kind: "rewound"; cursorId: string }
  | { kind: "unknown"; variant: string; update: unknown };

/** One update on its session, as the connection hands it to the chat. */
export type SessionUpdateParams = { sessionId: string; update: NormalizedUpdate };
