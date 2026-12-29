// v2 tri-state field patches. Every malformed policy is named: scalar and
// collection patches salvage a malformed present value as keep, while optional
// object patches drop the field/update.

import {
  CLEAR,
  KEEP,
  set,
  type NormalizedContentBlock,
  type NormalizedItemCapabilities,
  type NormalizedUpdate,
  type Patch,
} from "../../normalized.js";
import { dropOnMalformed, isContentBlock, keepOnMalformed } from "../../patchFields.js";
import { isPlainObject } from "../../../util/guards.js";

export type V2Update = Record<string, unknown> & { sessionUpdate: string };

/** Drop one update (not a whole notification). */
export function drop(): NormalizedUpdate[] {
  return [];
}

/** Three-state scalar: omitted = keep, null = clear, string = set; a present
 *  malformed value salvages as keep. */
export function stringPatch(update: V2Update, key: string): Patch<string> {
  return keepOnMalformed(update[key], (value) => typeof value === "string" ? value : undefined);
}

/** Three-state arbitrary JSON: the protocol cannot store a literal null, so
 *  null always means clear. */
export function anyPatch(update: V2Update, key: string): Patch<unknown> {
  if (!(key in update)) return KEEP;
  const value = update[key];
  return value === null ? CLEAR : set(value);
}

/** Three-state collection: absent = keep, null/[] = clear, array = replace. */
export function arrayPatch(update: V2Update, key: string): Patch<readonly unknown[]> {
  return keepOnMalformed(update[key], (value) =>
    Array.isArray(value) ? (value.length === 0 ? null : value) : undefined);
}

/** Three-state content-block list: absent = keep, null = clear, non-array =
 *  keep, a list with no valid blocks = clear, else replace. */
export function contentBlocksPatch(raw: unknown): Patch<readonly NormalizedContentBlock[]> {
  return keepOnMalformed(raw, (value) => {
    if (!Array.isArray(value)) return undefined;
    const blocks = value.filter(isContentBlock);
    return blocks.length === 0 ? null : blocks;
  });
}

/** Optional `capabilities` patch: absent = no update, null = clear, object =
 *  replace. `cancel` is supported only as a concrete object marker (spec). */
export function capabilitiesPatch(update: V2Update): Patch<NormalizedItemCapabilities> | undefined {
  if (!("capabilities" in update) || update.capabilities === undefined) return undefined;
  return dropOnMalformed(update.capabilities, (value) =>
    isPlainObject(value) ? { cancel: isPlainObject(value.cancel) } : undefined);
}
