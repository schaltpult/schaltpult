// Pure agent config core — form validation,
// write-target scope decision, merge planning. Args are a
// literal string array end-to-end; the text tokenizer is gone.
// Pure module: never imports vscode; callers pass already-read inspect() values.

import { isAgentProtocol, type AgentProtocol } from "../domain/agentProtocol.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import { cloneDictionary, getOwnValue, setOwnValue } from "../storage/dictionary.js";
import { isPlainObject } from "../util/guards.js";
import {
  checkHiddenOptions,
  MAX_HIDDEN_OPTIONS,
  MAX_HIDDEN_OPTION_LENGTH,
  parseAgentDefinition,
} from "./agentDefinitionParse.js";
import { noopLog, type Log } from "../util/log.js";

export type InspectLike<T = Record<string, AgentDefinition>> = {
  workspaceFolderValue?: T;
  workspaceValue?: T;
  globalValue?: T;
};

export type WriteTarget = { target: "folder" | "workspace" | "user" };

/**
 * The write-back target is the highest-precedence scope that already
 * defines `schaltpult.agents` (folder → workspace), else the user scope.
 */
export function resolveWriteTarget(inspection: InspectLike<unknown>): WriteTarget {
  if (inspection.workspaceFolderValue !== undefined) return { target: "folder" };
  if (inspection.workspaceValue !== undefined) return { target: "workspace" };
  return { target: "user" };
}

function scopeObject(inspection: InspectLike<unknown>): Record<string, AgentDefinition> | undefined {
  if (inspection.workspaceFolderValue !== undefined) return asAgents(inspection.workspaceFolderValue);
  if (inspection.workspaceValue !== undefined) return asAgents(inspection.workspaceValue);
  if (inspection.globalValue !== undefined) return asAgents(inspection.globalValue);
  return undefined;
}

function asAgents(v: unknown): Record<string, AgentDefinition> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, AgentDefinition>)
    : undefined;
}

export type ScopeName = WriteTarget["target"];

const SCOPE_PRECEDENCE: readonly ScopeName[] = ["folder", "workspace", "user"];

/** Which editable fields a form controls; fields it does not edit keep their
 * stored value when an incoming definition omits them. */
export type AgentFormCapabilities = {
  env: boolean;
  protocol: boolean;
  hiddenOptions: boolean;
};

/** VS Code's literal form edits name, displayName, command and args only. */
const LITERAL_FORM_CAPABILITIES: AgentFormCapabilities = {
  env: false,
  protocol: false,
  hiddenOptions: false,
};

/** The standalone management form edits env, protocol and hiddenOptions. */
export const MANAGEMENT_FORM_CAPABILITIES: AgentFormCapabilities = {
  env: true,
  protocol: true,
  hiddenOptions: true,
};

/** A stored save payload may omit protocol; env and hiddenOptions omission clears. */
export const STORED_SAVE_CAPABILITIES: AgentFormCapabilities = {
  env: true,
  protocol: false,
  hiddenOptions: true,
};

export type AgentFormValues = {
  command: string;
  displayName: string;
  /** Omitted omits the `args` key; supplied writes the argv verbatim. */
  args?: string[];
  env?: Record<string, string>;
  protocol?: AgentProtocol;
  hiddenOptions?: string[];
};

/** The one form-values → agent-definition conversion. Capabilities only decide
 * whether `env` is read; explicit protocol/hiddenOptions values are written. */
export function agentDefinitionFromForm(
  values: AgentFormValues,
  capabilities: AgentFormCapabilities,
): AgentDefinition {
  const env = values.env;
  return {
    command: values.command,
    ...(values.args !== undefined ? { args: [...values.args] } : {}),
    ...(capabilities.env && env !== undefined && Object.keys(env).length > 0 ? { env: { ...env } } : {}),
    ...(values.displayName.length > 0 ? { displayName: values.displayName } : {}),
    ...(values.protocol !== undefined ? { protocol: values.protocol } : {}),
    ...(values.hiddenOptions !== undefined && values.hiddenOptions.length > 0
      ? { hiddenOptions: [...values.hiddenOptions] }
      : {}),
  };
}

/** The one keep-omitted-fields rule: each field the form does not edit keeps
 * the stored value when the incoming definition omits it. */
export function preserveOmittedAgentFields(
  stored: AgentDefinition | undefined,
  next: AgentDefinition,
  capabilities: AgentFormCapabilities,
): AgentDefinition {
  if (stored === undefined) return next;
  const preserved: AgentDefinition = { ...next };
  if (!capabilities.env && next.env === undefined && stored.env !== undefined) {
    preserved.env = { ...stored.env };
  }
  if (!capabilities.protocol && next.protocol === undefined && isAgentProtocol(stored.protocol)) {
    preserved.protocol = stored.protocol;
  }
  if (!capabilities.hiddenOptions && next.hiddenOptions === undefined && stored.hiddenOptions !== undefined) {
    preserved.hiddenOptions = [...stored.hiddenOptions];
  }
  return preserved;
}

/** Own `schaltpult.agents` object of ONE named scope — not the merged effective value. */
export function scopeObjectFor(
  inspection: InspectLike<unknown>,
  scope: ScopeName,
): Record<string, AgentDefinition> | undefined {
  const raw =
    scope === "folder" ? inspection.workspaceFolderValue
      : scope === "workspace" ? inspection.workspaceValue
        : inspection.globalValue;
  return asAgents(raw);
}

/**
 * The scope whose OWN object defines `name`, resolved per key
 * (folder → workspace → user) — never the highest-precedence nonempty map,
 * which can shadow an unrelated lower-scope key.
 */
function resolveDefiningScope(
  inspection: InspectLike<unknown>,
  name: string,
): ScopeName | undefined {
  for (const scope of SCOPE_PRECEDENCE) {
    const own = scopeObjectFor(inspection, scope);
    if (own !== undefined && Object.prototype.hasOwnProperty.call(own, name)) {
      return scope;
    }
  }
  return undefined;
}

/**
 * Clone-and-mutate the TARGET scope's own object (never the folder-overridden
 * effective value, never sibling scopes) — `update()`
 * replaces the whole `schaltpult.agents` value, so a write not derived from the
 * target scope's own inspected object would clobber sibling agent definitions.
 * Stored `env`/`protocol` to preserve come from the edited key's defining scope
 * (target scope when it defines the key, else per-key precedence
 * folder → workspace → user). `opts.deleteOldKey` folds a rename into one write
 * in the scope that defines the old key (falling back to the write target when
 * no scope defines it).
 */
export function planAgentWrite(
  inspection: InspectLike<unknown>,
  name: string,
  agentDefinition: AgentDefinition,
  log: Log = noopLog,
  opts?: { deleteOldKey?: string },
): { target: WriteTarget["target"]; merged: Record<string, AgentDefinition> } {
  const renameTarget = opts?.deleteOldKey !== undefined
    ? resolveDefiningScope(inspection, opts.deleteOldKey)
    : undefined;
  const target = renameTarget ?? resolveWriteTarget(inspection).target;
  const base = renameTarget !== undefined ? scopeObjectFor(inspection, renameTarget) : scopeObject(inspection);
  if (inspection !== undefined && base === undefined) {
    log.warn(`agentConfig: target scope for "${name}" has a non-object schaltpult.agents value; starting fresh`);
  }
  const merged: Record<string, AgentDefinition> = cloneDictionary(base ?? {});
  if (opts?.deleteOldKey !== undefined) delete merged[opts.deleteOldKey];
  const editedKey = opts?.deleteOldKey ?? name;
  const definingScope = resolveDefiningScope(inspection, editedKey);
  const existing = definingScope === undefined
    ? undefined
    : getOwnValue(scopeObjectFor(inspection, definingScope), editedKey);
  const next = preserveOmittedAgentFields(existing, agentDefinition, LITERAL_FORM_CAPABILITIES);
  setOwnValue(merged, name, {
    ...next,
    ...(next.args ? { args: [...next.args] } : {}),
  });
  return { target, merged };
}

export type RemovalPlan =
  | { ok: true; target: ScopeName; merged: Record<string, AgentDefinition>; reveals?: ScopeName }
  | { ok: false; refuse: "not-found" };

/**
 * Delete exactly one key from the scope that defines it. Refuses when the
 * name does not exist or is not defined in any settings scope —
 * no disable/hidden semantics in v1.
 */
export function planAgentRemoval(
  inspection: InspectLike<unknown>,
  name: string,
  effectiveCatalogNames: readonly string[],
  log: Log = noopLog,
): RemovalPlan {
  if (!effectiveCatalogNames.includes(name)) {
    return { ok: false, refuse: "not-found" };
  }
  const target = resolveDefiningScope(inspection, name);
  if (target === undefined) {
    log.warn(`agentConfig: "${name}" not defined in any settings scope`);
    return { ok: false, refuse: "not-found" };
  }
  const base = scopeObjectFor(inspection, target);
  const merged: Record<string, AgentDefinition> = cloneDictionary(base ?? {});
  delete merged[name];
  // Removing a higher-scope override makes the next scope that still defines
  // the key effective again — that outcome is reported, never silent.
  let reveals: ScopeName | undefined;
  for (const scope of SCOPE_PRECEDENCE.slice(SCOPE_PRECEDENCE.indexOf(target) + 1)) {
    const own = scopeObjectFor(inspection, scope);
    if (own !== undefined && Object.prototype.hasOwnProperty.call(own, name)) {
      reveals = scope;
      break;
    }
  }
  return reveals === undefined ? { ok: true, target, merged } : { ok: true, target, merged, reveals };
}

/**
 * Literal-array form DTO — `args` is the exact ordered argv,
 * never tokenized text. Zero elements = no arguments; [""] = one empty
 * argument — never collapsed or treated as missing state.
 */
export type AgentLiteralFormValues = {
  name: string;
  displayName: string;
  command: string;
  args: string[];
  /** The standalone management form edits env explicitly; omitted means
   * "no env section", never an empty override. */
  env?: Record<string, string>;
  /** Optional here because the VS Code literal form has no control; the
   * standalone management form always supplies it. */
  protocol?: AgentProtocol;
  /** Session option ids hidden from the chat's options UI; display only. */
  hiddenOptions?: string[];
};

export type LiteralFormErrors = Partial<Record<"name" | "displayName" | "command" | "args" | "env" | "protocol" | "hiddenOptions", string>>;

/**
 * Host-side form validation. Name rule (settings key inside `schaltpult.agents`):
 * non-empty, no ".", no leading/trailing whitespace. Errors keep the
 * entered values — the caller re-pushes the view with them echoed.
 * Pure literal-vector form validation — same name/command
 * rules as the text form; `args` is validated as data (every element a
 * string), never tokenized. Zero and [""] are both valid and distinct.
 */
export function validateLiteralAgentForm(
  values: AgentLiteralFormValues,
): { ok: true } | { ok: false; errors: LiteralFormErrors } {
  const errors: LiteralFormErrors = {};
  const name = values.name;
  if (name.length === 0) errors.name = "Name is required";
  else if (name.includes(".")) errors.name = "Name must not contain '.'";
  else if (name !== name.trim()) errors.name = "Name must not have leading or trailing whitespace";
  if (values.command.trim().length === 0) errors.command = "Command is required";
  if (!Array.isArray(values.args)) {
    errors.args = "Arguments must be an array of strings";
  } else {
    for (const element of values.args) {
      if (typeof element !== "string") {
        errors.args = "Arguments must be an array of strings";
        break;
      }
    }
  }
  if (values.env !== undefined) {
    const env = values.env;
    if (typeof env !== "object" || env === null || Array.isArray(env)) {
      errors.env = "Environment must be a key/value map";
    } else {
      for (const [key, value] of Object.entries(env)) {
        if (key.length === 0) { errors.env = "Environment keys must not be empty"; break; }
        if (typeof value !== "string") { errors.env = "Environment values must be strings"; break; }
      }
    }
  }
  if (values.protocol !== undefined && !isAgentProtocol(values.protocol)) {
    errors.protocol = 'Protocol must be "v1", "v2" or "auto"';
  }
  if (values.hiddenOptions !== undefined) {
    const fault = checkHiddenOptions(values.hiddenOptions);
    if (fault === "not-string-array") errors.hiddenOptions = "Hidden options must be an array of strings";
    else if (fault === "invalid-entry") {
      errors.hiddenOptions = `Hidden options must be non-empty strings of at most ${MAX_HIDDEN_OPTION_LENGTH} characters`;
    } else if (fault === "too-many") {
      errors.hiddenOptions = `Hidden options must have at most ${MAX_HIDDEN_OPTIONS} entries`;
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true };
}

/** The agent definition the VS Code literal form writes. `protocol` is written
 * explicitly (even "v1") so an edit can switch back from v2; a form that did
 * not supply one leaves the stored selection to `planAgentWrite`. */
export function literalFormToAgentDefinition(values: AgentLiteralFormValues): AgentDefinition {
  return agentDefinitionFromForm(
    {
      command: values.command,
      displayName: values.displayName,
      ...(values.args.length > 0 ? { args: values.args } : {}),
      ...(values.env !== undefined ? { env: values.env } : {}),
      ...(values.protocol !== undefined ? { protocol: values.protocol } : {}),
      ...(values.hiddenOptions !== undefined ? { hiddenOptions: values.hiddenOptions } : {}),
    },
    LITERAL_FORM_CAPABILITIES,
  );
}

/** The management form DTO — the literal form plus explicit env. */
export type ManagementFormValues = AgentLiteralFormValues & {
  env: Record<string, string>;
  protocol: AgentProtocol;
  hiddenOptions: string[];
};

export type AgentDefinitionToManagementResult =
  | { ok: true; values: ManagementFormValues }
  | { ok: false; error: string };

/**
 * Project a stored agent definition into the management form. Anything
 * the structured form cannot represent is an explicit refusal — the raw-JSON
 * path is offered instead of silently dropping fields.
 */
export function agentDefinitionToManagementForm(agentDefinition: unknown): AgentDefinitionToManagementResult {
  const parsed = parseAgentDefinition(agentDefinition, {
    order: ["command", "displayName", "protocol", "args", "env", "hiddenOptions"],
  });
  if (!parsed.ok) {
    const fault = parsed.fault;
    if (fault.field === "entry") return { ok: false, error: "stored agent definition is not an object" };
    if (fault.field === "command") return { ok: false, error: "stored agent definition has no string command" };
    if (fault.field === "displayName") return { ok: false, error: "stored agent definition has a non-string displayName" };
    if (fault.field === "protocol") return { ok: false, error: 'stored agent definition has an invalid protocol (must be "v1", "v2" or "auto")' };
    if (fault.field === "args") return { ok: false, error: "stored agent definition args are not an array of strings" };
    if (fault.field === "hiddenOptions") {
      return {
        ok: false,
        error: fault.kind === "too-many"
          ? `stored agent definition hiddenOptions exceeds ${MAX_HIDDEN_OPTIONS} entries`
          : `stored agent definition hiddenOptions must be an array of non-empty strings of at most ${MAX_HIDDEN_OPTION_LENGTH} characters`,
      };
    }
    return {
      ok: false,
      error: fault.kind === "not-map"
        ? "stored agent definition env is not a key/value map"
        : "stored agent definition env values are not strings",
    };
  }
  const value = parsed.value;
  return {
    ok: true,
    values: {
      name: "",
      displayName: value.displayName ?? "",
      command: value.command,
      args: value.args === undefined ? [] : [...value.args],
      env: value.env === undefined ? {} : { ...value.env },
      protocol: value.protocol ?? "v1",
      hiddenOptions: value.hiddenOptions === undefined ? [] : [...value.hiddenOptions],
    },
  };
}

/**
 * The raw-JSON editor's projection into the management form. Every known key
 * is either absent or of its literal type — a wrong-typed value is an
 * explicit refusal, never a default (the stores' "never coerces" rule);
 * unknown keys are ignored. Element rules (argv strings, env values) stay
 * with validateLiteralAgentForm, which the caller runs on the result.
 * `pinnedName` is the definition being edited: the text may repeat its name
 * but never change it — the structured form's readOnly name.
 */
export function rawJsonToManagementForm(
  raw: unknown,
  opts: { fallbackName: string; pinnedName?: string },
): AgentDefinitionToManagementResult {
  if (!isPlainObject(raw)) return { ok: false, error: "raw JSON must be an object" };
  for (const [key, label] of [["name", "Name"], ["displayName", "Display name"], ["command", "Command"]] as const) {
    if (raw[key] !== undefined && typeof raw[key] !== "string") return { ok: false, error: `${label} must be a string` };
  }
  if (raw.args !== undefined && !Array.isArray(raw.args)) return { ok: false, error: "Arguments must be an array of strings" };
  if (raw.env !== undefined && !isPlainObject(raw.env)) return { ok: false, error: "Environment must be a key/value map" };
  if (raw.protocol !== undefined && !isAgentProtocol(raw.protocol)) return { ok: false, error: 'Protocol must be "v1", "v2" or "auto"' };
  if (raw.hiddenOptions !== undefined && !Array.isArray(raw.hiddenOptions)) return { ok: false, error: "Hidden options must be an array of strings" };
  if (opts.pinnedName !== undefined && typeof raw.name === "string" && raw.name !== opts.pinnedName) {
    return { ok: false, error: `Name cannot change while editing "${opts.pinnedName}"` };
  }
  return {
    ok: true,
    values: {
      name: typeof raw.name === "string" ? raw.name : opts.fallbackName,
      displayName: typeof raw.displayName === "string" ? raw.displayName : "",
      command: typeof raw.command === "string" ? raw.command : "",
      // Element types are the validator's: it runs before anything commits.
      args: Array.isArray(raw.args) ? [...(raw.args as string[])] : [],
      env: isPlainObject(raw.env) ? { ...(raw.env as Record<string, string>) } : {},
      protocol: isAgentProtocol(raw.protocol) ? raw.protocol : "v1",
      hiddenOptions: Array.isArray(raw.hiddenOptions) ? [...(raw.hiddenOptions as string[])] : [],
    },
  };
}
