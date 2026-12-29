// Shared structural allow-list oracle for sanitization suites (independent-oracle
// style): every key and leaf type is pinned; substring bans are only a secondary
// check, never the whole gate.
import assert from "node:assert/strict";

export type SanitizationOracle = {
  /** Allowed keys per path; `""` is the root. Arrays recurse at the same path. */
  allowedKeys: Readonly<Record<string, readonly string[]>>;
  /** Paths whose keys are dynamic names (an agent name, say); their children
   * are checked against `${path}.*`. */
  dynamicPrefixes?: readonly string[];
};

/** Every structural violation found in `value` under `oracle` (empty = valid). */
export function collectFindings(
  value: unknown,
  path: string,
  findings: string[],
  oracle: SanitizationOracle,
): void {
  if (Array.isArray(value)) {
    for (const item of value) collectFindings(item, path, findings, oracle);
    return;
  }
  if (typeof value === "object" && value !== null) {
    const allowed = oracle.allowedKeys[path] ?? [];
    const dynamic = oracle.dynamicPrefixes?.includes(path) === true;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (!dynamic && !allowed.includes(key)) {
        findings.push(`unexpected key "${key}" under "${path}"`);
      }
      collectFindings(child, dynamic ? `${path}.*` : path === "" ? key : `${path}.${key}`, findings, oracle);
    }
    return;
  }
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    findings.push(`non-primitive leaf at "${path}": ${typeof value}`);
  }
}

export function assertStructuralAllowList(value: unknown, serialized: string, oracle: SanitizationOracle): void {
  const findings: string[] = [];
  collectFindings(value, "", findings, oracle);
  assert.deepStrictEqual(findings, [], `structural violations in: ${serialized}`);
}
