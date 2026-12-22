// Protocol-neutral update model. Every protocol version
// normalizes its wire traffic into this union before the timeline reducer and
// the chat aggregate consume it; the internal model is v2-shaped and the v1
// adapter projects into it. v2 traffic is never converted back to v1.
//
// `Patch<T>` is v2's three-state field: `keep` (field omitted), `clear`
// (explicit null) and `set` (concrete value). v1's null means keep, so the
// adapter emits clear only where v1's absence means an explicit "no value"
// (the usage cost). Never model a v2 patch field as `T | null | undefined`.

import type { NormalizedDiff } from "./diff.js";
import { isPlainObject } from "../util/guards.js";

export type Patch<T> =
  | { kind: "keep" }
  | { kind: "clear" }
  | { kind: "set"; value: T };

/** Explicit "unchanged" for object literals; assignable to every Patch<T>. */
export const KEEP: Patch<never> = { kind: "keep" };
/** Explicit "cleared" for object literals; assignable to every Patch<T>. */
export const CLEAR: Patch<never> = { kind: "clear" };
export const set = <T>(value: T): Patch<T> => ({ kind: "set", value });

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
  planId: string;
  type: string;
  entries: Patch<readonly (NormalizedPlanEntry | null)[]>;
  markdown: Patch<string>;
  /** v2 only: the agent owns `planId`, so the reducer stores it on the row
   *  and a snapshot restore rebinds later updates to the same plan. Absent
   *  for v1's synthetic per-turn id. */
  agentOwned?: true;
  /** v2 only: full `plan` payload for a custom/future `type`, preserved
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
  /** Absent only on anonymous v1 messages; v2 requires it. */
  messageId?: string;
  content: Patch<readonly NormalizedContentBlock[]>;
};

export type NormalizedMessageChunk = {
  kind: "messageChunk";
  role: NormalizedRole;
  messageId?: string;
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

export type NormalizedCommands = {
  kind: "commands";
  commands: Patch<unknown>;
  /** v2 only: command `type`s other than the slash-command `command` (custom
   *  values or `skill`). The entries stay in `commands`; this marks the ones a
   *  slash-command projection must not render. */
  otherTypes?: readonly string[];
};
/** `configOptionUpdate` and the v1 legacy modes update share one variant. */
export type NormalizedOptions = {
  kind: "options";
  configOptions: Patch<unknown>;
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
  | { kind: "notice"; notice: unknown }
  | { kind: "compaction"; compaction: unknown }
  | { kind: "replayComplete" }
  | { kind: "subagent"; update: unknown }
  | { kind: "sessionMessage"; update: unknown }
  | { kind: "cursor"; update: unknown }
  | { kind: "rewound"; cursorId: string }
  | { kind: "unknown"; variant: string; update: unknown };

/** Shape discriminator for the reducer seam: v1 wire updates always carry a
 * `sessionUpdate` tag, normalized updates always carry `kind` and never do. */
export function isNormalizedUpdate(value: unknown): value is NormalizedUpdate {
  if (!isPlainObject(value)) return false;
  const candidate = value;
  return typeof candidate.kind === "string" && typeof candidate.sessionUpdate !== "string";
}
