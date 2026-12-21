// Usage patches: the op parser and the cumulative resolver. Split from
// reducer.ts unchanged.

import type { NormalizedUsage, Patch } from "../protocol/normalized.js";
import { isObjectLike } from "../util/guards.js";
import type { UsageInfo, UsageOp } from "./types.js";

/** Protocol §session usage updates, carried as patches. A `set` count that
 * is not a non-negative integer (raw v1 path) yields no envelope. */
export function usageOp(update: NormalizedUsage): UsageOp | null {
  const valid = (patch: Patch<number>): boolean => patch.kind !== "set" || isCount(patch.value);
  if (!valid(update.used) || !valid(update.size)) return null;
  if (update.used.kind === "keep" && update.size.kind === "keep" && update.cost.kind === "keep") return null;
  return { kind: "usage", used: update.used, size: update.size, cost: update.cost };
}

function isCount(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

function costOf(raw: unknown): UsageInfo["cost"] {
  if (!isObjectLike(raw)) return undefined;
  const { amount, currency } = raw;
  return typeof amount === "number" && typeof currency === "string" ? { amount, currency } : undefined;
}

/** Folds one usage op onto the last resolved info: keep → previous value,
 * clear → absent, set → value. A malformed `set` cost counts as keep,
 * matching the v2 adapter's salvage. */
export function resolveUsage(previous: UsageInfo | undefined, op: UsageOp): UsageInfo {
  const fold = <T>(patch: Patch<T>, last: T | undefined): T | undefined => {
    if (patch.kind === "set") return patch.value;
    return patch.kind === "clear" ? undefined : last;
  };
  const used = fold(op.used, previous?.used);
  const size = fold(op.size, previous?.size);
  const cost = op.cost.kind === "set" ? (costOf(op.cost.value) ?? previous?.cost) : fold(op.cost, previous?.cost);
  return {
    ...(used !== undefined ? { used } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(cost !== undefined ? { cost } : {}),
  };
}
