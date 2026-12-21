// Plan entry vocabularies shared by the v1/v2 normalisers and the reducer.
// v1's status set is closed; v2's enums are open, so v2 also records whether
// a value is in a known vocabulary (`statusKnown` / `priorityKnown`).

/** Statuses the reducer renders with a glyph and label (PLAN_STATUS_VIEWS). */
export const PLAN_STATUSES = ["completed", "in_progress", "pending", "cancelled"] as const;
/** Membership view of PLAN_STATUSES for the normalisers. */
export const PLAN_STATUS_KEYS: ReadonlySet<string> = new Set(PLAN_STATUSES);

export const PLAN_PRIORITIES: ReadonlySet<string> = new Set(["high", "medium", "low"]);

/** v1's closed status vocabulary; `cancelled` is v2-only. */
export const V1_PLAN_STATUSES: ReadonlySet<string> = new Set(["pending", "in_progress", "completed"]);
