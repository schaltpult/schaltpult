// Session compaction: both protocol versions send the same two updates, so one
// adapter serves both. v1 requires `status` on every update; v2 patches it.

import { isPlainObject, nonEmptyString } from "../util/guards.js";
import { CLEAR, KEEP, set, type NormalizedContentBlock, type NormalizedUpdate, type Patch } from "./normalized.js";

function isContentBlock(value: unknown): value is NormalizedContentBlock {
  return isPlainObject(value) && nonEmptyString(value.type);
}

/** Omitted (or malformed) = keep, null = clear, a valid value = replace. */
function patchOf<T>(value: unknown, parse: (value: unknown) => T | undefined): Patch<T> {
  if (value === null) return CLEAR;
  const parsed = parse(value);
  return parsed === undefined ? KEEP : set(parsed);
}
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
    status: patchOf(update.status, text),
    summary: patchOf(update.summary, value => Array.isArray(value) ? value.filter(isContentBlock) : undefined),
    error: patchOf(update.error, text),
  }];
}
