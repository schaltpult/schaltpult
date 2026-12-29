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
//
// The field families live in ./normalize/*; this file is the dispatch.

import type { NormalizedUpdate } from "../normalized.js";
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
import type { V2Update } from "./normalize/patches.js";
import { toolContentChunk, toolUpdate } from "./normalize/tool.js";
import { terminalChunk, terminalUpdate } from "./normalize/terminal.js";
import { planEntries } from "./normalize/plan.js";
import { foregroundState } from "./normalize/state.js";
import {
  commandsUpdate,
  configOptionsUpdate,
  messageChunk,
  messageUpsert,
  sessionInfoUpdate,
  usageUpdate,
} from "./normalize/lists.js";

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
      return normalizePlanUpdate(update, planEntries);
    case "plan_removed":
      return normalizePlanRemoved(update);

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
      return normalizeNotice(update);
    case "compaction_update":
    case "compaction_summary_chunk":
      return normalizeCompaction(update);
    case "subagent_update":
      return normalizeSubagent(update);
    case "session_message":
      return normalizeSessionMessage(update);
    case "session_message_chunk":
      return normalizeSessionMessageChunk(update);

    case "cursor_update":
      return normalizeCursor(update);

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
