// One structural parse of a stored `schaltpult.agents` entry. Faults are
// reported structurally, never as text: each caller keeps its own diagnostics,
// its own check order and its own projection (decision 2 — the catalog coerces
// args, the forms reject them). Pure module: webview-safe, no node/vscode.

import { isAgentProtocol } from "../domain/agentProtocol.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import { isPlainObject } from "../util/guards.js";

/** Fields a caller can fault-check, in that caller's own precedence order. */
type AgentDefinitionCheckField = "command" | "args" | "env" | "displayName" | "protocol" | "hiddenOptions";

export const MAX_HIDDEN_OPTIONS = 64;
export const MAX_HIDDEN_OPTION_LENGTH = 256;

/** First-occurrence order preserved; duplicates removed. */
export function dedupeHiddenOptions(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export type HiddenOptionsFault = "not-string-array" | "invalid-entry" | "too-many";

/** The canonical hidden-options check: undefined = absent is valid. Entries
 * are deduplicated before the count bound; callers keep their own sentence. */
export function checkHiddenOptions(raw: unknown): HiddenOptionsFault | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return "not-string-array";
  for (const entry of raw) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > MAX_HIDDEN_OPTION_LENGTH) {
      return "invalid-entry";
    }
  }
  return dedupeHiddenOptions(raw as string[]).length > MAX_HIDDEN_OPTIONS ? "too-many" : undefined;
}

type AgentDefinitionFault =
  | { field: "entry"; kind: "not-object" }
  | { field: "command"; kind: "missing" }
  | { field: "args"; kind: "not-string-array" }
  | { field: "env"; kind: "not-map" | "non-string-values" }
  | { field: "displayName"; kind: "not-string" }
  | { field: "protocol"; kind: "invalid" }
  | { field: "hiddenOptions"; kind: "not-string-array" | "invalid-entry" | "too-many" };

export type ParseAgentDefinitionOptions = {
  /** Fields to fault-check; the first fault in this order wins. Only listed
   * fields are projected, so a caller that never reads a field never touches it.
   * Defaults to command, args, env, displayName, protocol, hiddenOptions. */
  order?: readonly AgentDefinitionCheckField[];
  /** Any array is accepted for `args`; elements are projected with String (catalog). */
  coerceArgs?: boolean;
  /** `args`/`env`/`displayName`/`hiddenOptions` are never faults: malformed
   * values are dropped on projection and env values are not inspected (catalog). */
  lenientOptional?: boolean;
};

export type ParseAgentDefinitionResult =
  | { ok: true; value: AgentDefinition }
  | { ok: false; fault: AgentDefinitionFault };

const DEFAULT_ORDER: readonly AgentDefinitionCheckField[] = [
  "command",
  "args",
  "env",
  "displayName",
  "protocol",
  "hiddenOptions",
];

function checkField(
  raw: Record<string, unknown>,
  field: AgentDefinitionCheckField,
  lenientOptional: boolean,
): AgentDefinitionFault | undefined {
  if (lenientOptional && field !== "command" && field !== "protocol") return undefined;
  switch (field) {
    case "command":
      return typeof raw.command !== "string" || raw.command.length === 0
        ? { field, kind: "missing" }
        : undefined;
    case "args":
      return raw.args !== undefined && (!Array.isArray(raw.args) || raw.args.some((a) => typeof a !== "string"))
        ? { field, kind: "not-string-array" }
        : undefined;
    case "env":
      if (raw.env === undefined) return undefined;
      if (!isPlainObject(raw.env)) return { field, kind: "not-map" };
      return Object.values(raw.env).some((value) => typeof value !== "string")
        ? { field, kind: "non-string-values" }
        : undefined;
    case "displayName":
      return raw.displayName !== undefined && typeof raw.displayName !== "string"
        ? { field, kind: "not-string" }
        : undefined;
    case "protocol":
      return raw.protocol !== undefined && !isAgentProtocol(raw.protocol)
        ? { field, kind: "invalid" }
        : undefined;
    case "hiddenOptions": {
      const fault = checkHiddenOptions(raw.hiddenOptions);
      return fault === undefined ? undefined : { field, kind: fault };
    }
  }
}

/** Strict callers reach here after validation; lenient callers drop malformed
 * entries and truncate to the bound. An empty outcome omits the field. */
function projectHiddenOptions(raw: unknown, lenient: boolean): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const entries = lenient
    ? raw.filter((value): value is string =>
      typeof value === "string" && value.length > 0 && value.length <= MAX_HIDDEN_OPTION_LENGTH)
    : raw as string[];
  const deduped = dedupeHiddenOptions(entries).slice(0, MAX_HIDDEN_OPTIONS);
  return deduped.length > 0 ? deduped : undefined;
}

function project(
  raw: Record<string, unknown>,
  order: readonly AgentDefinitionCheckField[],
  options: ParseAgentDefinitionOptions,
): AgentDefinition {
  const lenient = options.lenientOptional === true;
  const coerceArgs = options.coerceArgs === true;
  const projected = (field: AgentDefinitionCheckField): boolean => order.includes(field);
  const value: AgentDefinition = { command: raw.command as string };
  if (projected("args")) {
    const args = raw.args;
    if (lenient ? Array.isArray(args) : args !== undefined) {
      value.args = coerceArgs ? (args as unknown[]).map(String) : [...(args as string[])];
    }
  }
  if (projected("env")) {
    const env = raw.env;
    // Lenient env stays the same object (the catalog carries it verbatim);
    // strict callers get a fresh map.
    if (lenient ? isPlainObject(env) : env !== undefined) {
      value.env = lenient ? (env as Record<string, string>) : { ...(env as Record<string, string>) };
    }
  }
  if (projected("displayName")) {
    const displayName = raw.displayName;
    if (lenient ? typeof displayName === "string" : displayName !== undefined) {
      value.displayName = displayName as string;
    }
  }
  if (projected("protocol")) {
    const protocol = raw.protocol;
    if (lenient ? isAgentProtocol(protocol) : protocol !== undefined) {
      value.protocol = protocol as AgentDefinition["protocol"];
    }
  }
  if (projected("hiddenOptions")) {
    const rawHidden = raw.hiddenOptions;
    if (lenient ? Array.isArray(rawHidden) : rawHidden !== undefined) {
      const hidden = projectHiddenOptions(rawHidden, lenient);
      if (hidden !== undefined) value.hiddenOptions = hidden;
    }
  }
  return value;
}

/**
 * Parses one raw entry into the known agent-definition fields. `ok: false`
 * reports the caller's first fault in the caller's own check order; the text
 * that fault becomes stays with the caller.
 */
export function parseAgentDefinition(
  raw: unknown,
  options: ParseAgentDefinitionOptions = {},
): ParseAgentDefinitionResult {
  if (!isPlainObject(raw)) return { ok: false, fault: { field: "entry", kind: "not-object" } };
  const order = options.order ?? DEFAULT_ORDER;
  for (const field of order) {
    const fault = checkField(raw, field, options.lenientOptional === true);
    if (fault !== undefined) return { ok: false, fault };
  }
  return { ok: true, value: project(raw, order, options) };
}
