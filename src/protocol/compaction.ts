// Session compaction: both protocol versions send the same two updates, so one
// adapter serves both. v1 requires `status` on every update; v2 patches it.

import { nonEmptyString } from "../util/guards.js";
import type { NormalizedUpdate } from "./normalized.js";
import { isContentBlock, keepOnMalformed } from "./patchFields.js";

/** Omitted (or malformed) = keep, null = clear, a valid value = replace. */
const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

export function normalizeCompaction(update: Record<string, unknown>): NormalizedUpdate[] {
  const { compactionId } = update;
  if (!nonEmptyString(compactionId)) return [];
  if (update.sessionUpdate === "compaction_summary_chunk") {
    return isContentBlock(update.content) ? [{ kind: "compactionChunk", compactionId, append: update.content }] : [];
  }
  return [{
    kind: "compaction",
    compactionId,
    status: keepOnMalformed(update.status, text),
    summary: keepOnMalformed(update.summary, value => Array.isArray(value) ? value.filter(isContentBlock) : undefined),
    error: keepOnMalformed(update.error, text),
  }];
}
