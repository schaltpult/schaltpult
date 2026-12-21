// The shared strict-key policy. The one unknown-key
// rejection mechanism for ALL three intent validators. Dependency-free:
// the caller supplies its own verdict constructor, so each validator keeps
// its own rejection-shape while the reason string (`unexpected field: <key>`)
// and the always-allowed `command` key stay uniform.

/**
 * Returns the rejection reason for the first key outside `command` +
 * `allowed`, or undefined when every key is known. The `command` key is
 * always allowed.
 */
function firstUnknownKey(raw: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  for (const key of Object.keys(raw)) {
    if (key !== "command" && !allowed.includes(key)) return key;
  }
  return undefined;
}

/**
 * Convenience wrapper returning the structured reason string
 * `unexpected field: <key>` — the contract every validator surfaces.
 */
export function strictUnknownKeyReason(raw: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  const key = firstUnknownKey(raw, allowed);
  return key === undefined ? undefined : `unexpected field: ${key}`;
}
