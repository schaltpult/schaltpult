// S-3: the shared intent-verdict leaf for the host-owned validators.
// Dependency-free (types only) so the webview bundle can import it. Reason
// strings stay with the caller: every validator keeps its own wording.

type Rejection = { accepted: false; reason: string };

export type Verdict<I> = { accepted: true; intent: I } | Rejection;

/** Assignable to every `Verdict<I>` (it is that union's false branch). */
export function reject(reason: string): Rejection {
  return { accepted: false, reason };
}

/** The field's non-empty string value, or `non-string <field>`. */
export function nonEmptyString(raw: Record<string, unknown>, field: string): string | Rejection {
  const value = raw[field];
  if (typeof value !== "string" || value.length === 0) return reject(`non-string ${field}`);
  return value;
}

/** A string field within `max` characters, or `reason`. Empty is rejected
 * unless `allowEmpty` says otherwise. */
export function boundedString(
  raw: Record<string, unknown>,
  field: string,
  max: number,
  reason: string,
  options: { allowEmpty?: boolean } = {},
): string | Rejection {
  const value = raw[field];
  if (typeof value !== "string" || (!options.allowEmpty && value.length === 0) || value.length > max) {
    return reject(reason);
  }
  return value;
}

/** A base64 payload field bounded by length before decode, or the caller's
 * reason for each failure kind. */
export function boundedBase64(
  raw: Record<string, unknown>,
  field: string,
  max: number,
  reasons: { missing: string; tooLong: string; malformed: string },
): string | Rejection {
  const value = raw[field];
  if (typeof value !== "string" || value.length === 0) return reject(reasons.missing);
  if (value.length > max) return reject(reasons.tooLong);
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return reject(reasons.malformed);
  return value;
}

/** A non-empty string field present in `allowed`, or `non-string <field>` /
 * `notListedReason`. */
export function memberOf(
  raw: Record<string, unknown>,
  field: string,
  allowed: readonly string[],
  notListedReason: string,
): string | Rejection {
  const value = nonEmptyString(raw, field);
  if (typeof value !== "string") return value;
  if (!allowed.includes(value)) return reject(notListedReason);
  return value;
}
