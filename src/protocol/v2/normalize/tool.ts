// v2 tool calls: `tool_call_update` is the only upsert; every field is
// tri-state and the first update for an id creates the row.

import type { NormalizedToolContent, NormalizedToolFields, NormalizedUpdate, Patch } from "../../normalized.js";
import { keepOnMalformed, isContentBlock } from "../../patchFields.js";
import { isPlainObject, nonEmptyString } from "../../../util/guards.js";
import { structuredDiffOf } from "./diff.js";
import { anyPatch, arrayPatch, capabilitiesPatch, drop, stringPatch, type V2Update } from "./patches.js";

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
  return keepOnMalformed(update.content, (value) => {
    if (!Array.isArray(value)) return undefined;
    const items = value.map(toolContentItem).filter((item): item is NormalizedToolContent => item !== undefined);
    return items.length === 0 ? null : items;
  });
}

export function toolUpdate(update: V2Update): NormalizedUpdate[] {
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

export function toolContentChunk(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.toolCallId)) return drop();
  const content = toolContentItem(update.content);
  if (content === undefined) return drop();
  return [{ kind: "toolContentChunk", toolCallId: update.toolCallId, append: content }];
}
