// Explicit malformed-value policies for the tri-state `Patch<T>` field family
// shared by the protocol adapters. Every field is absent (keep), null (clear)
// or concrete; a *present* but malformed value is either salvaged as keep
// (`keepOnMalformed`) or drops the whole update (`dropOnMalformed`). Naming the
// policy at each call site keeps the per-version differences deliberate.
// Pure: no SDK/Node/vscode imports.

import { CLEAR, KEEP, set, type NormalizedContentBlock, type Patch } from "./normalized.js";
import { isPlainObject, nonEmptyString } from "../util/guards.js";

/** `undefined` = malformed, `null` = clear, a value = set. */
export type FieldValue<T> = T | null | undefined;

export type FieldParser<T> = (value: unknown) => FieldValue<T>;

/** A parsed content-block guard shared by every adapter. */
export function isContentBlock(value: unknown): value is NormalizedContentBlock {
  return isPlainObject(value) && nonEmptyString(value.type);
}

/** The usage-cost shape both adapters and the usage resolver accept. */
export function isUsageCost(value: unknown): value is { amount: number; currency: string } {
  return isPlainObject(value) && typeof value.amount === "number" && typeof value.currency === "string";
}

/** absent/undefined = keep, null = clear, parsed = set, malformed = keep. */
export function keepOnMalformed<T>(raw: unknown, parse: FieldParser<T>): Patch<T> {
  if (raw === undefined) return KEEP;
  if (raw === null) return CLEAR;
  const value = parse(raw);
  if (value === undefined) return KEEP;
  return value === null ? CLEAR : set(value);
}

/** absent/undefined = keep, null = clear, parsed = set, malformed = drop
 *  the whole update (`undefined`). */
export function dropOnMalformed<T>(raw: unknown, parse: FieldParser<T>): Patch<T> | undefined {
  if (raw === undefined) return KEEP;
  if (raw === null) return CLEAR;
  const value = parse(raw);
  if (value === undefined) return undefined;
  return value === null ? CLEAR : set(value);
}
