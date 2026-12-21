/** True for non-null, non-array objects (class and null-prototype instances included). */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True for a string with at least one code unit. */
export function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** True for any non-null object, arrays included (the `typeof === "object"` test). */
export function isObjectLike(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Field view of an unknown value for tolerant reads: the value itself when it
 * is an object (arrays included), otherwise an empty record. Every field read
 * matches an unchecked cast for non-null input; null and undefined read as
 * absent fields instead of throwing. */
export function fieldsOf(value: unknown): Record<string, unknown> {
  return isObjectLike(value) ? value : {};
}

/** The entries of an unknown array as field views (see `fieldsOf`); a
 * non-array yields an empty list. */
export function recordList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map((entry) => fieldsOf(entry)) : [];
}
