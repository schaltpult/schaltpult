// v2 → normalized adapter. Pure: no SDK import, no state. The
// input is the mirror-parsed update (or a raw payload in tests); every field
// this adapter uses is shape-guarded again (INV-B), so a malformed known
// variant is dropped for that item with a diagnostic and unknown variants are
// preserved verbatim for the reducer's diagnostic default.
//
// Semantics that differ from v1 on purpose:
// - `messageId` is required on every message update and chunk;
// - `tool_call_update` is the only tool variant and the first one creates;
// - every upsert field is three-state: omitted = keep, null = clear, value =
//   set (empty collections clear, as the protocol spells out);
// - `_meta` is ignored: the timeline reducer stores no entity metadata today.
//
// Terminal output stays base64 here; V6 owns the streaming decoder.

import {
  CLEAR,
  KEEP,
  set,
  type NormalizedContentBlock,
  type NormalizedItemCapabilities,
  type NormalizedMessageChunk,
  type NormalizedPlan,
  type NormalizedPlanEntry,
  type NormalizedRole,
  type NormalizedTerminalExitStatus,
  type NormalizedTerminalFields,
  type NormalizedTerminalSize,
  type NormalizedToolContent,
  type NormalizedToolFields,
  type NormalizedUpdate,
  type Patch,
} from "../normalized.js";
import type { NormalizedDiff, NormalizedDiffChange, NormalizedDiffPatch } from "../diff.js";
import { isPlainObject, nonEmptyString } from "../../util/guards.js";
import { PLAN_PRIORITIES, PLAN_STATUS_KEYS } from "../planVocabulary.js";

type V2Update = Record<string, unknown> & { sessionUpdate: string };

function isContentBlock(value: unknown): value is NormalizedContentBlock {
  return isPlainObject(value) && typeof value.type === "string" && value.type.length > 0;
}

/** Drop one update (not a whole notification). */
function drop(): NormalizedUpdate[] {
  return [];
}

/** Three-state scalar: omitted = keep, null = clear, string = set. */
function stringPatch(update: V2Update, key: string): Patch<string> {
  if (!(key in update)) return KEEP;
  const value = update[key];
  if (value === null) return CLEAR;
  return typeof value === "string" ? set(value) : KEEP;
}

/** Three-state arbitrary JSON: the protocol cannot store a literal null, so
 *  null always means clear. */
function anyPatch(update: V2Update, key: string): Patch<unknown> {
  if (!(key in update)) return KEEP;
  const value = update[key];
  return value === null ? CLEAR : set(value);
}

/** Three-state collection: absent = keep, null/[] = clear, array = replace. */
function arrayPatch(update: V2Update, key: string): Patch<readonly unknown[]> {
  if (!(key in update)) return KEEP;
  const value = update[key];
  if (value === null) return CLEAR;
  return Array.isArray(value) ? (value.length === 0 ? CLEAR : set(value)) : KEEP;
}

// --- messages ---------------------------------------------------------------

function messageUpsert(role: NormalizedRole, update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.messageId)) return drop();
  let content: Patch<readonly NormalizedContentBlock[]>;
  if (!("content" in update)) {
    content = KEEP;
  } else if (update.content === null) {
    content = CLEAR;
  } else if (Array.isArray(update.content)) {
    const blocks = update.content.filter(isContentBlock);
    content = blocks.length === 0 ? CLEAR : set(blocks);
  } else {
    // `content` is optional: a malformed value salvages as omitted (KEEP),
    // matching the mirror's x-deserialize-default-on-error slot.
    content = KEEP;
  }
  return [{ kind: "message", role, messageId: update.messageId, content }];
}

function messageChunk(role: NormalizedRole, update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.messageId)) return drop();
  if (!isContentBlock(update.content)) return drop();
  const chunk: NormalizedMessageChunk = {
    kind: "messageChunk",
    role,
    messageId: update.messageId,
    append: update.content,
  };
  return [chunk];
}

// --- diffs ------------------------------------------------------------------

function diffChangeOf(raw: unknown): NormalizedDiffChange | undefined {
  if (!isPlainObject(raw) || !nonEmptyString(raw.operation)) return undefined;
  const operation = raw.operation;
  const path = nonEmptyString(raw.path) ? raw.path : undefined;
  const oldPath = nonEmptyString(raw.oldPath) ? raw.oldPath : undefined;
  const fileType = nonEmptyString(raw.fileType) ? raw.fileType : undefined;
  const mimeType = nonEmptyString(raw.mimeType) ? raw.mimeType : undefined;
  const known = operation === "add" || operation === "delete" || operation === "modify"
    || operation === "move" || operation === "copy";
  if (known) {
    if (path === undefined) return undefined;
    if ((operation === "move" || operation === "copy") && oldPath === undefined) return undefined;
    return {
      operation,
      path,
      ...(oldPath !== undefined ? { oldPath } : {}),
      ...(fileType !== undefined ? { fileType } : {}),
      ...(mimeType !== undefined ? { mimeType } : {}),
    };
  }
  // Custom/future operation: preserve the whole change (spec: show generically,
  // using path/oldPath when present).
  return {
    operation,
    ...(path !== undefined ? { path } : {}),
    ...(oldPath !== undefined ? { oldPath } : {}),
    ...(fileType !== undefined ? { fileType } : {}),
    ...(mimeType !== undefined ? { mimeType } : {}),
    raw,
  };
}

function diffPatchOf(raw: unknown): NormalizedDiffPatch | undefined {
  if (!isPlainObject(raw) || !nonEmptyString(raw.format) || typeof raw.text !== "string") return undefined;
  return { format: raw.format, text: raw.text };
}

/** A v2 diff item; undefined when `changes` has no usable entry. */
function structuredDiffOf(raw: Record<string, unknown>): NormalizedDiff | undefined {
  if (!Array.isArray(raw.changes)) return undefined;
  const changes = raw.changes.map(diffChangeOf).filter((c): c is NormalizedDiffChange => c !== undefined);
  if (changes.length === 0) return undefined;
  const patch = diffPatchOf(raw.patch);
  return { kind: "structured", changes, ...(patch !== undefined ? { patch } : {}) };
}

// --- tool calls -------------------------------------------------------------

function toolContentItem(raw: unknown): NormalizedToolContent | undefined {
  if (!isPlainObject(raw) || !nonEmptyString(raw.type)) return undefined;
  switch (raw.type) {
    case "content":
      return isContentBlock(raw.content) ? { ...raw, type: "content", content: raw.content } : undefined;
    case "diff": {
      const diff = structuredDiffOf(raw);
      return diff !== undefined ? { ...raw, type: "diff", diff } : undefined;
    }
    case "terminal":
      return nonEmptyString(raw.terminalId)
        ? { ...raw, type: "terminal", terminalId: raw.terminalId }
        : undefined;
    case "session":
      return nonEmptyString(raw.sessionId)
        ? { ...raw, type: "session", sessionId: raw.sessionId }
        : undefined;
    default:
      // Custom/future content is preserved for storage/forwarding (extensibility).
      return { ...raw, type: raw.type };
  }
}

function toolContentPatch(update: V2Update): Patch<NormalizedToolContent[]> {
  if (!("content" in update)) return KEEP;
  const value = update.content;
  if (value === null) return CLEAR;
  if (!Array.isArray(value)) return KEEP;
  const items = value.map(toolContentItem).filter((item): item is NormalizedToolContent => item !== undefined);
  return items.length === 0 ? CLEAR : set(items);
}

/** Optional `capabilities` patch: absent = no update, null = clear, object =
 *  replace. `cancel` is supported only as a concrete object marker (spec). */
function capabilitiesPatch(update: V2Update): Patch<NormalizedItemCapabilities> | undefined {
  if (!("capabilities" in update)) return undefined;
  const value = update.capabilities;
  if (value === null) return CLEAR;
  if (!isPlainObject(value)) return undefined;
  return set({ cancel: isPlainObject(value.cancel) });
}

function toolUpdate(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.toolCallId)) return drop();
  const capabilities = capabilitiesPatch(update);
  const fields: NormalizedToolFields = {
    title: stringPatch(update, "title"),
    kind: stringPatch(update, "kind"),
    status: stringPatch(update, "status"),
    content: toolContentPatch(update),
    locations: arrayPatch(update, "locations"),
    rawInput: anyPatch(update, "rawInput"),
    rawOutput: anyPatch(update, "rawOutput"),
    name: stringPatch(update, "name"),
    ...(capabilities !== undefined ? { capabilities } : {}),
  };
  // v2 has no separate creation notification: the first update for an id
  // creates the row, later ones patch it. `create` therefore means "may
  // create" on v2; the consumer decides by looking the id up (V5 reducer).
  return [{ kind: "tool", toolCallId: update.toolCallId, create: true, upsert: true, fields }];
}

function toolContentChunk(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.toolCallId)) return drop();
  const content = toolContentItem(update.content);
  if (content === undefined) return drop();
  return [{ kind: "toolContentChunk", toolCallId: update.toolCallId, append: content }];
}

// --- terminals --------------------------------------------------------------

function terminalSizeOf(raw: unknown): NormalizedTerminalSize | undefined {
  if (!isPlainObject(raw)) return undefined;
  const { cols, rows } = raw;
  if (typeof cols !== "number" || typeof rows !== "number") return undefined;
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols <= 0 || rows <= 0) return undefined;
  return { cols, rows };
}

function terminalOutputSnapshotOf(raw: unknown): string | undefined {
  if (!isPlainObject(raw) || typeof raw.data !== "string") return undefined;
  // Raw base64 by design; V6 decodes per terminal with a streaming decoder.
  return raw.data;
}

function terminalExitStatusOf(raw: unknown): NormalizedTerminalExitStatus | undefined {
  if (!isPlainObject(raw)) return undefined;
  const exitCode = raw.exitCode;
  const signal = raw.signal;
  if (exitCode !== undefined && exitCode !== null && !Number.isInteger(exitCode)) return undefined;
  if (signal !== undefined && signal !== null && typeof signal !== "string") return undefined;
  return {
    exitCode: typeof exitCode === "number" ? exitCode : null,
    signal: typeof signal === "string" ? signal : null,
  };
}

/** Three-state terminal field: omitted = keep, null = clear, parsed = set.
 *  An unparseable value keeps the current field. */
function terminalFieldPatch<T>(update: V2Update, key: string, parse: (raw: unknown) => T | undefined): Patch<T> {
  if (!(key in update)) return KEEP;
  const raw = update[key];
  if (raw === null) return CLEAR;
  const value = parse(raw);
  return value !== undefined ? set(value) : KEEP;
}

function terminalSizePatch(update: V2Update): Patch<NormalizedTerminalSize> {
  return terminalFieldPatch(update, "size", terminalSizeOf);
}

function terminalOutputPatch(update: V2Update): Patch<string> {
  return terminalFieldPatch(update, "output", terminalOutputSnapshotOf);
}

function terminalExitStatusPatch(update: V2Update): Patch<NormalizedTerminalExitStatus> {
  return terminalFieldPatch(update, "exitStatus", terminalExitStatusOf);
}

function terminalUpdate(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.terminalId)) return drop();
  const capabilities = capabilitiesPatch(update);
  const fields: NormalizedTerminalFields = {
    command: stringPatch(update, "command"),
    cwd: stringPatch(update, "cwd"),
    size: terminalSizePatch(update),
    output: terminalOutputPatch(update),
    exitStatus: terminalExitStatusPatch(update),
    ...(capabilities !== undefined ? { capabilities } : {}),
  };
  return [{ kind: "terminal", terminalId: update.terminalId, fields }];
}

function terminalChunk(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.terminalId)) return drop();
  if (typeof update.data !== "string") return drop();
  return [{ kind: "terminalChunk", terminalId: update.terminalId, data: update.data }];
}

// --- plans ------------------------------------------------------------------

/** Resolve v2's open vocabulary per entry, in place: every rejected entry
 *  becomes `null` so the reducer skips and counts it at the same position. */
function planEntries(raw: readonly unknown[]): (NormalizedPlanEntry | null)[] {
  return raw.map((entry) => {
    if (!isPlainObject(entry)) return null;
    const { content, status, priority } = entry;
    if (typeof content !== "string" || content.length === 0) return null;
    if (typeof status !== "string" || status.length === 0) return null;
    if (typeof priority !== "string" || priority.length === 0) return null;
    return {
      content,
      status,
      priority,
      statusKnown: PLAN_STATUS_KEYS.has(status),
      priorityKnown: PLAN_PRIORITIES.has(priority),
    };
  });
}

function planUpdate(update: V2Update): NormalizedUpdate[] {
  const plan = update.plan;
  if (!isPlainObject(plan) || !nonEmptyString(plan.planId) || !nonEmptyString(plan.type)) {
    return drop();
  }
  const planId = plan.planId;
  if (plan.type === "items") {
    if (!Array.isArray(plan.entries)) return drop();
    return [{
      kind: "plan",
      plan: { planId, type: "items", entries: set(planEntries(plan.entries)), markdown: CLEAR, agentOwned: true },
    }];
  }
  if (plan.type === "markdown") {
    if (typeof plan.content !== "string") return drop();
    return [{
      kind: "plan",
      plan: { planId, type: "markdown", entries: CLEAR, markdown: set(plan.content), agentOwned: true },
    }];
  }
  // Custom/future content type: it still replaces the plan with this id; the
  // raw payload is kept for forwarding or a generic display (extensibility).
  const normalized: NormalizedPlan = {
    planId,
    type: plan.type,
    entries: CLEAR,
    markdown: CLEAR,
    agentOwned: true,
    raw: plan,
  };
  return [{ kind: "plan", plan: normalized }];
}

function planRemoved(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.planId)) return drop();
  return [{ kind: "planRemoved", planId: update.planId }];
}

// --- foreground state -------------------------------------------------------

function foregroundState(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.state)) return drop();
  // The idle stop reason is lenient by spec: missing/null/non-string means no
  // stop reason; the state itself still applies. Unknown values stay as-is.
  const stopReason = typeof update.stopReason === "string" ? update.stopReason : undefined;
  const error = "error" in update ? update.error : undefined;
  const background = Array.isArray(update.background) ? update.background : undefined;
  const known = update.state === "running" || update.state === "idle"
    || update.state === "requires_action" || update.state === "unknown";
  // Open-enum rule: a custom discriminator keeps its payload for the child
  // work-state view (the known states carry their fields above).
  const { state: _state, sessionUpdate: _tag, ...statePayload } = update;
  return [{
    kind: "foregroundState",
    state: update.state,
    ...(stopReason !== undefined ? { stopReason } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(background !== undefined ? { background } : {}),
    ...(known ? {} : { statePayload }),
  }];
}

// --- commands / options / usage / info --------------------------------------

type ParsedCommand = { entry: Record<string, unknown>; type: string };

function commandEntry(raw: unknown): ParsedCommand | undefined {
  if (!isPlainObject(raw) || !nonEmptyString(raw.type)) return undefined;
  if (typeof raw.name !== "string" || typeof raw.description !== "string") return undefined;
  if (raw.input !== undefined && raw.input !== null) {
    if (!isPlainObject(raw.input) || !nonEmptyString(raw.input.type)) return undefined;
    // Known text input requires its hint; unknown input types are preserved.
    if (raw.input.type === "text" && typeof raw.input.hint !== "string") return undefined;
  }
  return { entry: raw, type: raw.type };
}

function commandsUpdate(update: V2Update): NormalizedUpdate[] {
  if (!Array.isArray(update.availableCommands)) return drop();
  const commands: Record<string, unknown>[] = [];
  const otherTypes: string[] = [];
  for (const raw of update.availableCommands) {
    const parsed = commandEntry(raw);
    if (parsed === undefined) continue; // skip-invalid-items salvage
    commands.push(parsed.entry);
    if (parsed.type !== "command" && !otherTypes.includes(parsed.type)) otherTypes.push(parsed.type);
  }
  return [{
    kind: "commands",
    commands: set(commands),
    ...(otherTypes.length > 0 ? { otherTypes } : {}),
  }];
}

function configOptionsUpdate(update: V2Update): NormalizedUpdate[] {
  if (!Array.isArray(update.configOptions)) return drop();
  // v2 has no modes source; the list always arrives as configOptions.
  return [{ kind: "options", configOptions: set(update.configOptions), currentModeId: KEEP }];
}

/** v2 usage `used`/`size`: omitted = keep, `null` = clear, a non-negative
 * integer = set; anything else present returns undefined (update dropped). */
function usageCount(update: V2Update, field: "used" | "size"): Patch<number> | undefined {
  if (!(field in update)) return KEEP;
  const value = update[field];
  if (value === null) return CLEAR;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? set(value) : undefined;
}

function usageUpdate(update: V2Update): NormalizedUpdate[] {
  // A malformed present value invalidates the whole update.
  const used = usageCount(update, "used");
  const size = usageCount(update, "size");
  if (used === undefined || size === undefined) return drop();
  let cost: Patch<unknown>;
  if (!("cost" in update)) cost = KEEP;
  else if (update.cost === null) cost = CLEAR;
  else if (isPlainObject(update.cost) && typeof update.cost.amount === "number" && typeof update.cost.currency === "string") {
    cost = set(update.cost);
  } else {
    cost = KEEP; // malformed cost salvages as omitted, matching the mirror
  }
  return [{ kind: "usage", used, size, cost }];
}

function sessionInfoUpdate(update: V2Update): NormalizedUpdate[] {
  return [{
    kind: "sessionInfo",
    title: stringPatch(update, "title"),
    updatedAt: stringPatch(update, "updatedAt"),
  }];
}

// --- remaining variants -----------------------------------------------------

function notice(update: V2Update): NormalizedUpdate[] {
  // severity is an open enum; title is the required stand-alone text.
  if (!nonEmptyString(update.severity) || !nonEmptyString(update.title)) {
    return drop();
  }
  return [{ kind: "notice", notice: update }];
}

function compaction(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.compactionId)) return drop();
  if (update.sessionUpdate === "compaction_summary_chunk" && !isContentBlock(update.content)) {
    return drop();
  }
  return [{ kind: "compaction", compaction: update }];
}

function subagent(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.sessionId)) return drop();
  return [{ kind: "subagent", update }];
}

function sessionMessage(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.messageId)) return drop();
  if (update.sessionUpdate === "session_message_chunk" && !isContentBlock(update.content)) {
    return drop();
  }
  return [{ kind: "sessionMessage", update }];
}

export function normalizeV2Update(raw: unknown): NormalizedUpdate[] {
  if (!isPlainObject(raw) || typeof raw.sessionUpdate !== "string") return [];
  const update = raw as V2Update;
  switch (update.sessionUpdate) {
    case "user_message":
      return messageUpsert("user", update);
    case "agent_message":
      return messageUpsert("agent", update);
    case "agent_thought":
      return messageUpsert("thought", update);
    case "user_message_chunk":
      return messageChunk("user", update);
    case "agent_message_chunk":
      return messageChunk("agent", update);
    case "agent_thought_chunk":
      return messageChunk("thought", update);

    case "tool_call_update":
      return toolUpdate(update);
    case "tool_call_content_chunk":
      return toolContentChunk(update);

    case "terminal_update":
      return terminalUpdate(update);
    case "terminal_output_chunk":
      return terminalChunk(update);

    case "plan_update":
      return planUpdate(update);
    case "plan_removed":
      return planRemoved(update);

    case "state_update":
      return foregroundState(update);
    case "replay_complete":
      return [{ kind: "replayComplete" }];

    case "available_commands_update":
      return commandsUpdate(update);
    case "config_option_update":
      return configOptionsUpdate(update);
    case "usage_update":
      return usageUpdate(update);
    case "session_info_update":
      return sessionInfoUpdate(update);

    case "notice":
      return notice(update);
    case "compaction_update":
    case "compaction_summary_chunk":
      return compaction(update);
    case "subagent_update":
      return subagent(update);
    case "session_message":
    case "session_message_chunk":
      return sessionMessage(update);

    case "cursor_update":
      return typeof update.cursorId === "string" ? [{ kind: "cursor", update }] : [];

    case "token_usage":
      // Token counts of one model call, sent without an opt-in; no surface shows them.
      return [];

    case "session_rewound":
      return typeof update.cursorId === "string" ? [{ kind: "rewound", cursorId: update.cursorId }] : [];

    default:
      // Unknown and custom (`_`-prefixed) variants: preserved for diagnostics
      // and for a later stage that may understand them.
      return [{ kind: "unknown", variant: update.sessionUpdate, update }];
  }
}
