// v1 → normalized adapter. Pure: no state, no SDK import. The
// v1 wire is the SDK-parsed `session/update` payload; each update becomes
// zero or one normalized update (an array so a future version may split one
// frame, and so malformed known variants can be dropped for that item).
//
// Fidelity notes (INV-A):
// - v1 null/undefined means "keep" on update fields, so this adapter emits
//   KEEP and never CLEAR.
// - `tool_call` is the only v1 creator; a stray `tool_call_update` must not
//   create a row (v2 differs: first-seen id creates).
// - Variants the client did not opt in to (`prompt_suggestions_update`, ...)
//   stay `unknown`, so the reducer shows them as unsupported.
// - The v1 prompt response becomes foreground `idle` in the aggregate, not
//   here: it is not a session/update payload.

import {
  CLEAR,
  KEEP,
  set,
  type NormalizedContentBlock,
  type NormalizedMessageChunk,
  type NormalizedPlanEntry,
  type NormalizedRole,
  type NormalizedToolContent,
  type NormalizedToolFields,
  type NormalizedUpdate,
  type Patch,
} from "../normalized.js";
import { parseAvailableCommands, parseConfigOptions } from "../../domain/acpProjection.js";
import { isPlainObject } from "../../util/guards.js";
import { normalizeCompaction } from "../compaction.js";
import {
  normalizeCursor,
  normalizeNotice,
  normalizePlanRemoved,
  normalizePlanUpdate,
  normalizeSessionMessage,
  normalizeSessionMessageChunk,
  normalizeSubagent,
} from "../sharedUpdates.js";
import { PLAN_PRIORITIES, V1_PLAN_STATUSES } from "../planVocabulary.js";

type V1Update = Record<string, unknown> & { sessionUpdate: string };

function isUsageCost(value: unknown): value is { amount: number; currency: string } {
  return isPlainObject(value) && typeof value.amount === "number" && typeof value.currency === "string";
}

/** v1 nullable optional-update semantics: omitted/null means unchanged. */
function concrete(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/** A reported list; malformed means unchanged. */
function listOf<T>(parsed: T[] | undefined): Patch<T[]> {
  return parsed === undefined ? KEEP : set(parsed);
}

function messageChunk(role: NormalizedRole, update: V1Update): NormalizedUpdate[] {
  const messageId = update.messageId;
  if (messageId !== undefined && messageId !== null && typeof messageId !== "string") return [];
  const raw = update.content;
  if (!isPlainObject(raw) || typeof raw.type !== "string") return [];
  const chunk: NormalizedMessageChunk = {
    kind: "messageChunk",
    role,
    ...(typeof messageId === "string" ? { messageId } : {}),
    append: raw as NormalizedContentBlock,
  };
  return [chunk];
}

/** Flatten a v1 tool content list; malformed entries are dropped for that
 * entry exactly as the reducer's toolContent did. A single block is accepted
 * (defensive — the protocol carries an array). */
function toolContent(raw: unknown): NormalizedToolContent[] {
  const list = Array.isArray(raw) ? raw : [raw];
  const out: NormalizedToolContent[] = [];
  for (const entry of list) {
    if (!isPlainObject(entry) || typeof entry.type !== "string") continue;
    out.push(entry as NormalizedToolContent);
  }
  return out;
}

function toolUpdate(update: V1Update, create: boolean): NormalizedUpdate[] {
  if (typeof update.toolCallId !== "string") return [];
  const fields: NormalizedToolFields = {
    title: typeof update.title === "string" ? set(update.title) : KEEP,
    kind: typeof update.kind === "string" ? set(update.kind) : KEEP,
    status: typeof update.status === "string" ? set(update.status) : KEEP,
    content: concrete(update.content) ? set(toolContent(update.content)) : KEEP,
    // Creation keeps today's quirk: a null `locations` on tool_call became
    // `locations: []`. Updates never treated null as a concrete value.
    locations: create
      ? (update.locations === undefined ? KEEP : set(update.locations))
      : (concrete(update.locations) ? set(update.locations) : KEEP),
    rawInput: concrete(update.rawInput) ? set(update.rawInput) : KEEP,
    rawOutput: concrete(update.rawOutput) ? set(update.rawOutput) : KEEP,
  };
  return [{ kind: "tool", toolCallId: update.toolCallId, create, fields }];
}

/** Resolve v1's closed vocabulary per entry, in place: every rejected entry
 *  becomes `null` so the reducer skips and counts it at the same position. */
function planEntries(raw: readonly unknown[]): (NormalizedPlanEntry | null)[] {
  return raw.map((entry) => {
    if (!isPlainObject(entry)) return null;
    const { content, status, priority } = entry;
    if (typeof content !== "string" || content.length === 0) return null;
    if (typeof status !== "string" || !V1_PLAN_STATUSES.has(status)) return null;
    if (typeof priority !== "string" || !PLAN_PRIORITIES.has(priority)) return null;
    return { content, status, priority };
  });
}

export function normalizeV1Update(raw: unknown): NormalizedUpdate[] {
  if (!isPlainObject(raw) || typeof raw.sessionUpdate !== "string") return [];
  const update = raw as V1Update;
  switch (update.sessionUpdate) {
    case "user_message_chunk":
      return messageChunk("user", update);
    case "agent_message_chunk":
      return messageChunk("agent", update);
    case "agent_thought_chunk":
      return messageChunk("thought", update);

    case "tool_call":
      return toolUpdate(update, true);
    case "tool_call_update":
      return toolUpdate(update, false);

    case "plan":
      // The reducer returns null for a malformed entries payload without
      // cutting the open run; `KEEP` preserves that.
      return [{
        kind: "plan",
        plan: {
          type: "items",
          entries: Array.isArray(update.entries) ? set(planEntries(update.entries)) : KEEP,
          markdown: KEEP,
        },
      }];

    case "plan_update":
      return normalizePlanUpdate(update, planEntries);
    case "plan_removed":
      return normalizePlanRemoved(update);

    case "notice":
      return normalizeNotice(update);

    case "available_commands_update":
      return [{ kind: "commands", commands: listOf(parseAvailableCommands(update.availableCommands)) }];

    case "current_mode_update":
      return [{
        kind: "options",
        configOptions: KEEP,
        currentModeId: typeof update.currentModeId === "string" ? set(update.currentModeId) : KEEP,
      }];
    case "config_option_update":
      return [{ kind: "options", configOptions: listOf(parseConfigOptions(update.configOptions)), currentModeId: KEEP }];

    case "usage_update":
      // v1 replaces the whole usage record; an absent cost means "no cost",
      // which maps to an explicit clear rather than "keep the previous cost".
      // Raw used/size typed at the wire boundary; the reducer's set check
      // drops a non-integer or negative one.
      return [{
        kind: "usage",
        used: set(update.used as number),
        size: set(update.size as number),
        cost: isUsageCost(update.cost) ? set(update.cost) : CLEAR,
      }];

    case "session_info_update":
      return [{
        kind: "sessionInfo",
        title: typeof update.title === "string" ? set(update.title) : KEEP,
        updatedAt: typeof update.updatedAt === "string" ? set(update.updatedAt) : KEEP,
      }];

    case "cursor_update":
      return normalizeCursor(update);

    case "subagent_update":
      return normalizeSubagent(update);
    case "session_message":
      return normalizeSessionMessage(update);
    case "session_message_chunk":
      return normalizeSessionMessageChunk(update);

    case "compaction_update":
    case "compaction_summary_chunk":
      return normalizeCompaction(update);

    case "token_usage":
      // Token counts of one model call; no surface shows them.
      return [];

    default:
      return [{ kind: "unknown", variant: update.sessionUpdate, update }];
  }
}
