// v2 plans use the open vocabulary policy: unknown statuses/priorities stay
// and carry `*Known` flags. The entry skeleton is shared with v1.

import type { NormalizedPlanEntry } from "../../normalized.js";
import { planEntriesWith, V2_PLAN_ENTRIES_POLICY } from "../../sharedUpdates.js";

export function planEntries(raw: readonly unknown[]): (NormalizedPlanEntry | null)[] {
  return planEntriesWith(raw, V2_PLAN_ENTRIES_POLICY);
}
