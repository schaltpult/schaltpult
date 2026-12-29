// v2 messages plus the reported-list updates (commands, options, usage, info).

import {
  KEEP,
  set,
  type NormalizedMessageChunk,
  type NormalizedRole,
  type NormalizedUpdate,
  type Patch,
} from "../../normalized.js";
import { dropOnMalformed, isContentBlock, isUsageCost, keepOnMalformed } from "../../patchFields.js";
import { configOptionViewsV2, parseAvailableCommandsV2 } from "../../../domain/acpProjection.js";
import { nonEmptyString } from "../../../util/guards.js";
import { contentBlocksPatch, drop, stringPatch, type V2Update } from "./patches.js";

// --- messages ---------------------------------------------------------------

export function messageUpsert(role: NormalizedRole, update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.messageId)) return drop();
  const content = "content" in update ? contentBlocksPatch(update.content) : KEEP;
  return [{ kind: "message", role, messageId: update.messageId, content }];
}

export function messageChunk(role: NormalizedRole, update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.messageId)) return drop();
  if (!isContentBlock(update.content)) return drop();
  const chunk: NormalizedMessageChunk = {
    kind: "messageChunk",
    role,
    messageId: update.messageId,
    keyed: true,
    append: update.content,
  };
  return [chunk];
}

// --- commands / options / usage / info --------------------------------------

export function commandsUpdate(update: V2Update): NormalizedUpdate[] {
  const commands = parseAvailableCommandsV2(update.availableCommands);
  return commands === undefined ? drop() : [{ kind: "commands", commands: set(commands) }];
}

export function configOptionsUpdate(update: V2Update): NormalizedUpdate[] {
  // v2 has no modes source; the list always arrives as configOptions.
  const options = configOptionViewsV2(update.configOptions);
  return options === undefined ? drop() : [{ kind: "options", configOptions: set(options), currentModeId: KEEP }];
}

/** v2 usage `used`/`size`: omitted = keep, `null` = clear, a non-negative
 * integer = set; anything else present returns undefined (update dropped). */
function usageCount(update: V2Update, field: "used" | "size"): Patch<number> | undefined {
  return dropOnMalformed(update[field], (value) =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined);
}

export function usageUpdate(update: V2Update): NormalizedUpdate[] {
  // A malformed present value invalidates the whole update.
  const used = usageCount(update, "used");
  const size = usageCount(update, "size");
  if (used === undefined || size === undefined) return drop();
  const cost = "cost" in update
    ? keepOnMalformed(update.cost, (value) => isUsageCost(value) ? value : undefined)
    : KEEP;
  return [{ kind: "usage", used, size, cost }];
}

export function sessionInfoUpdate(update: V2Update): NormalizedUpdate[] {
  return [{
    kind: "sessionInfo",
    title: stringPatch(update, "title"),
    updatedAt: stringPatch(update, "updatedAt"),
  }];
}
