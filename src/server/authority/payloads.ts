// N-3: the strict payload validators, key lists and bounds the per-command
// authorizers share. Moved verbatim out of commandAuthority.ts (their bodies
// are unchanged); only the exports are new.
import type { AgentDefinition } from "../../connection/spawnTypes.js";
import { MAX_INACTIVITY_WARNING_SECONDS } from "../../host/turnWatchdog.js";
import { parsePartialFormValues } from "../../application/partialForms.js";
import { MAX_CHILD_ID_LENGTH } from "../../subagents/restrictedActions.js";
import { MAX_TOOL_CALL_ID_LENGTH } from "../../domain/acpProjection.js";
import { validateSettingValue } from "../settings.js";
import { isSettingsKey, settingAllowsScope, type SettingsKey } from "../../domain/settingsCatalog.js";
import {
  checkHiddenOptions,
  dedupeHiddenOptions,
  MAX_HIDDEN_OPTIONS,
  MAX_HIDDEN_OPTION_LENGTH,
} from "../../discovery/agentDefinitionParse.js";
import type { AuthorityFacts, CommandPayloads } from "./types.js";
import { browserKeysOf } from "../../wire/browserCommands.js";
import { isPlainObject } from "../../util/guards.js";

/** Explicit bounds for configuration payloads. */
export const MAX_AGENT_DEFINITION_BYTES = 64 * 1024;
export const MAX_ARGS = 256;
export const MAX_ENV_KEYS = 128;
export const MAX_NAME_LENGTH = 256;
export const AGENT_DEFINITION_KEYS: readonly string[] = ["command", "args", "env", "displayName", "protocol", "hiddenOptions"];
/** The chat/anchor anchor bound, reused so both reports share one ceiling. */
export const MAX_ANCHOR_ITEM_ID = 256;
export const MAX_URL_RESULT_REASON = 200;
/** The exact shape a minted ticket can have. */
export const CLONE_TICKET_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;
/** The exact shape an item or recovery id can have. */
export const FAILED_ID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_FAILED_CHAT_ID = 256;
export const MAX_CAPTURED_TOKEN = 256;
export const MAX_FILE_WIRE_PATH = 1_024;
/** The one line ceiling stored locations are also sanitized to. */
export const MAX_FILE_LINE = 10_000_000;

export function invalidAgentDefinitionSave(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

/** The reason to refuse an envelope with a key its command does not declare. */
export function checkKeys(envelope: Record<string, unknown>, command: Parameters<typeof browserKeysOf>[0], ...also: string[]): string | undefined {
  const allowed = browserKeysOf(command);
  for (const key of Object.keys(envelope)) {
    if (!allowed.includes(key) && !also.includes(key)) return `${command} has unknown key "${key}"`;
  }
  return undefined;
}

export function checkName(value: unknown, command: string): { ok: true; name: string } | { ok: false; reason: string } {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_NAME_LENGTH) {
    return { ok: false, reason: `${command} needs a bounded non-empty name` };
  }
  if (value.includes(".") || value !== value.trim()) return { ok: false, reason: `${command} name has an invalid form` };
  return { ok: true, name: value };
}

export function validateAgentDefinitionRemovePayload(
  envelope: Record<string, unknown>,
): PayloadResult<CommandPayloads["configuration/agent-definition-remove"]> {
  const keys = checkKeys(envelope, "configuration/agent-definition-remove");
  if (keys !== undefined) return invalidAgentDefinitionSave(keys);
  if (envelope.scope !== "project") {
    return invalidAgentDefinitionSave("configuration/agent-definition-remove removes a project override only");
  }
  const name = checkName(envelope.name, "configuration/agent-definition-remove");
  if (!name.ok) return invalidAgentDefinitionSave(name.reason);
  const expectedRevision = envelope.expectedRevision;
  if (expectedRevision !== null && (typeof expectedRevision !== "string" || expectedRevision.length === 0)) {
    return invalidAgentDefinitionSave("configuration/agent-definition-remove needs expectedRevision null or a non-empty string");
  }
  return { ok: true, payload: { scope: "project", name: name.name, expectedRevision } };
}

/** 53: shape gate only. Lexical containment is the reader's job and
 * happens with zero filesystem calls. */
export function validateFilesReadPayload(
  envelope: Record<string, unknown>,
): PayloadResult<CommandPayloads["files/read"]> {
  const keys = checkKeys(envelope, "files/read");
  if (keys !== undefined) return { ok: false, reason: keys };
  const path = envelope.path;
  if (typeof path !== "string" || path.length > MAX_FILE_WIRE_PATH) {
    return { ok: false, reason: "files/read needs a bounded string path" };
  }
  const line = envelope.line;
  if (line !== undefined) {
    if (typeof line !== "number" || !Number.isInteger(line) || line < 1 || line > MAX_FILE_LINE) {
      return { ok: false, reason: "files/read line must be a positive integer" };
    }
  }
  return { ok: true, payload: line === undefined ? { path } : { path, line } };
}

export function validateFilesListPayload(
  envelope: Record<string, unknown>,
): PayloadResult<CommandPayloads["files/list"]> {
  const keys = checkKeys(envelope, "files/list");
  if (keys !== undefined) return { ok: false, reason: keys };
  const path = envelope.path;
  if (typeof path !== "string" || path.length > MAX_FILE_WIRE_PATH) {
    return { ok: false, reason: "files/list needs a bounded string path" };
  }
  return { ok: true, payload: { path } };
}

/** Fail-closed shape gate. Text, paths and tokens are unknown
 * keys and are refused before any store mint. */
/** The additive child claim of a captured command. Absent is
 * the root/displayed scope; a present id must equal this connection's own
 * displayed child — scope is never a client claim. */
export function capturedChildClaim(
  envelope: Record<string, unknown>,
  facts: AuthorityFacts,
  command: string,
): { ok: true; childId?: string } | { ok: false; reason: string } {
  const raw = envelope.childId;
  if (raw === undefined) return { ok: true };
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_CHILD_ID_LENGTH) {
    return { ok: false, reason: `${command} childId must be a bounded non-empty string` };
  }
  const displayed = facts.displayedChildId?.();
  if (displayed === undefined || displayed !== raw) {
    return { ok: false, reason: `${command} for a child that is not displayed` };
  }
  return { ok: true, childId: raw };
}

type CapturedCommand = "captured/body" | "captured/copy" | "captured/copy-result";

/** The part every captured command shares: strict keys, then one raw field of one tool call. */
function capturedField(
  envelope: Record<string, unknown>,
  command: CapturedCommand,
): PayloadResult<{ toolCallId: string; field: "input" | "output" }> {
  const keys = checkKeys(envelope, command);
  if (keys !== undefined) return { ok: false, reason: keys };
  const { toolCallId, field } = envelope;
  if (typeof toolCallId !== "string" || toolCallId.trim() === "" || toolCallId.length > MAX_TOOL_CALL_ID_LENGTH) {
    return { ok: false, reason: `${command} needs a bounded non-empty tool call id` };
  }
  if (field !== "input" && field !== "output") return { ok: false, reason: `${command} field must be input or output` };
  return { ok: true, payload: { toolCallId, field } };
}

export function validateCapturedBodyPayload(envelope: Record<string, unknown>): PayloadResult<CommandPayloads["captured/body"]> {
  return capturedField(envelope, "captured/body");
}

/** A token is a bounded opaque name, never body text. */
export function validateCapturedHandlePayload(envelope: Record<string, unknown>): PayloadResult<CommandPayloads["captured/copy"]> {
  const field = capturedField(envelope, "captured/copy");
  if (!field.ok) return field;
  const { token } = envelope;
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_CAPTURED_TOKEN) {
    return { ok: false, reason: "captured/copy needs a bounded opaque handle" };
  }
  return { ok: true, payload: { token, ...field.payload } };
}

/** The page says only what its clipboard write did. */
export function validateCapturedCopyResultPayload(envelope: Record<string, unknown>): PayloadResult<CommandPayloads["captured/copy-result"]> {
  const field = capturedField(envelope, "captured/copy-result");
  if (!field.ok) return field;
  const { outcome } = envelope;
  if (outcome !== "copied" && outcome !== "failed" && outcome !== "no-adapter") {
    return { ok: false, reason: "captured/copy-result outcome must be copied, failed or no-adapter" };
  }
  return { ok: true, payload: { ...field.payload, outcome } };
}

export function validateRemovalPlanPayload(
  envelope: Record<string, unknown>,
): PayloadResult<CommandPayloads["configuration/agent-remove-plan"]> {
  const keys = checkKeys(envelope, "configuration/agent-remove-plan");
  if (keys !== undefined) return invalidAgentDefinitionSave(keys);
  if (envelope.scope !== "global" && envelope.scope !== "project") {
    return invalidAgentDefinitionSave("configuration/agent-remove-plan needs scope global or project");
  }
  const name = checkName(envelope.name, "configuration/agent-remove-plan");
  if (!name.ok) return invalidAgentDefinitionSave(name.reason);
  return { ok: true, payload: { name: name.name, scope: envelope.scope } };
}

export function validateRemovalConfirmPayload(
  envelope: Record<string, unknown>,
): PayloadResult<CommandPayloads["configuration/agent-remove-confirm"]> {
  const keys = checkKeys(envelope, "configuration/agent-remove-confirm");
  if (keys !== undefined) return invalidAgentDefinitionSave(keys);
  const name = checkName(envelope.name, "configuration/agent-remove-confirm");
  if (!name.ok) return invalidAgentDefinitionSave(name.reason);
  return { ok: true, payload: { name: name.name } };
}

export function checkSettingsKey(value: unknown, command: string): { ok: true; key: SettingsKey } | { ok: false; reason: string } {
  if (typeof value !== "string" || !isSettingsKey(value)) {
    return { ok: false, reason: `${command} needs a known settings key` };
  }
  return { ok: true, key: value };
}

/** Catalog scope predicate shared by save and remove payload gates. */
export function checkSettingsScope(key: SettingsKey, scope: unknown, command: string): string | undefined {
  if (scope !== "global" && scope !== "project") return `${command} needs scope global or project`;
  if (!settingAllowsScope(key, scope)) return `${command} does not allow ${key} in the ${scope} scope`;
  return undefined;
}

/** A finite integer within [0, 86400] — no absurd timers. */
export function checkSettingsValue(key: SettingsKey, value: unknown): string | undefined {
  const check = validateSettingValue(key, value);
  if (!check.ok) return check.diagnostic;
  if (key === "inactivityWarningSeconds" && (!Number.isInteger(value) || (value as number) > MAX_INACTIVITY_WARNING_SECONDS)) {
    return `settings.inactivityWarningSeconds must be an integer between 0 and ${MAX_INACTIVITY_WARNING_SECONDS}`;
  }
  return undefined;
}

export function checkExpectedRevision(value: unknown, command: string): string | undefined {
  if (value !== null && (typeof value !== "string" || value.length === 0)) {
    return `${command} needs expectedRevision null or a non-empty string`;
  }
  return undefined;
}

/** Strict settings-save payload (unknown keys refused). */
export function validateSettingsSavePayload(
  envelope: Record<string, unknown>,
): PayloadResult<CommandPayloads["settings/save"]> {
  const command = "settings/save";
  const keys = checkKeys(envelope, command);
  if (keys !== undefined) return { ok: false, reason: keys };
  const scope = envelope.scope;
  if (scope !== "global" && scope !== "project") return { ok: false, reason: `${command} needs scope global or project` };
  const key = checkSettingsKey(envelope.key, command);
  if (!key.ok) return { ok: false, reason: key.reason };
  const scopeError = checkSettingsScope(key.key, scope, command);
  if (scopeError !== undefined) return { ok: false, reason: scopeError };
  const valueError = checkSettingsValue(key.key, envelope.value);
  if (valueError !== undefined) return { ok: false, reason: valueError };
  const revisionError = checkExpectedRevision(envelope.expectedRevision, command);
  if (revisionError !== undefined) return { ok: false, reason: revisionError };
  return { ok: true, payload: { scope, key: key.key, value: envelope.value, expectedRevision: envelope.expectedRevision as string | null } };
}

/** A rule is named by the digest the host listed it under. */
export function validatePermissionRuleRemovePayload(
  envelope: Record<string, unknown>, command: "settings/permission-rule-remove",
): PayloadResult<CommandPayloads["settings/permission-rule-remove"]> {
  const keys = checkKeys(envelope, command);
  if (keys !== undefined) return { ok: false, reason: keys };
  const { id } = envelope;
  return typeof id === "string" && /^[0-9a-f]{64}$/.test(id) ? { ok: true, payload: { id } } : { ok: false, reason: `${command} without a rule id` };
}

/** Strict settings-remove payload (unknown keys refused). */
export function validateSettingsRemovePayload(
  envelope: Record<string, unknown>,
): PayloadResult<CommandPayloads["settings/remove"]> {
  const command = "settings/remove";
  const keys = checkKeys(envelope, command);
  if (keys !== undefined) return { ok: false, reason: keys };
  const scope = envelope.scope;
  if (scope !== "global" && scope !== "project") return { ok: false, reason: `${command} needs scope global or project` };
  const key = checkSettingsKey(envelope.key, command);
  if (!key.ok) return { ok: false, reason: key.reason };
  const scopeError = checkSettingsScope(key.key, scope, command);
  if (scopeError !== undefined) return { ok: false, reason: scopeError };
  const revisionError = checkExpectedRevision(envelope.expectedRevision, command);
  if (revisionError !== undefined) return { ok: false, reason: revisionError };
  return { ok: true, payload: { scope, key: key.key, expectedRevision: envelope.expectedRevision as string | null } };
}

/**
 * Strict URL-open-result payload. The outcome is one of the
 * three bounded values; an optional reason must be a code-like token — no
 * colon (so no URL scheme such as `https:`) and no whitespace-separated
 * prose, so untrusted text can never reach a log line.
 */
export function validateUrlOpenResultPayload(
  envelope: Record<string, unknown>,
): PayloadResult<CommandPayloads["chat/url-open-result"]> {
  const keys = checkKeys(envelope, "chat/url-open-result");
  if (keys !== undefined) return { ok: false, reason: keys };
  const outcome = envelope.outcome;
  if (outcome !== "opened" && outcome !== "blocked" && outcome !== "failed") {
    return { ok: false, reason: "chat/url-open-result needs outcome opened, blocked or failed" };
  }
  const reason = envelope.reason;
  if (reason !== undefined) {
    if (typeof reason !== "string" || reason.length === 0 || reason.length > MAX_URL_RESULT_REASON) {
      return { ok: false, reason: "chat/url-open-result reason must be a bounded non-empty string" };
    }
    if (!/^[A-Za-z0-9._-]+$/.test(reason)) {
      return { ok: false, reason: "chat/url-open-result reason must be a bounded code" };
    }
  }
  return { ok: true, payload: reason === undefined ? { outcome } : { outcome, reason } };
}

/** One connection's bounded partial form values. */
export function validatePartialFormPayload(
  envelope: Record<string, unknown>,
): PayloadResult<CommandPayloads["chat/partial-form"]> {
  const keys = checkKeys(envelope, "chat/partial-form");
  if (keys !== undefined) return { ok: false, reason: keys };
  const interactionId = envelope.interactionId;
  if (typeof interactionId !== "string" || interactionId.length === 0 || interactionId.length > MAX_NAME_LENGTH) {
    return { ok: false, reason: "chat/partial-form needs a bounded interaction id" };
  }
  const parsed = parsePartialFormValues(envelope.values);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  return { ok: true, payload: { interactionId, values: parsed.values } };
}

/**
 * Strict standalone validation of an agent definition-save
 * payload. Unknown keys are refused; the serialized agent definition, arg count, env
 * key count and name length are bounded; args/env stay literal.
 */
export function validateAgentDefinitionSavePayload(
  envelope: Record<string, unknown>,
): PayloadResult<CommandPayloads["configuration/agent-definition-save"]> {
  const keys = checkKeys(envelope, "configuration/agent-definition-save");
  if (keys !== undefined) return invalidAgentDefinitionSave(keys);
  const scope = envelope.scope;
  if (scope !== "project" && scope !== "global") return invalidAgentDefinitionSave("configuration/agent-definition-save needs scope project or global");
  const name = envelope.name;
  if (typeof name !== "string" || name.length === 0 || name.length > MAX_NAME_LENGTH) {
    return invalidAgentDefinitionSave("configuration/agent-definition-save needs a bounded non-empty name");
  }
  if (name.includes(".") || name !== name.trim()) return invalidAgentDefinitionSave("configuration/agent-definition-save name has an invalid form");
  const value = envelope.agentDefinition;
  if (!isPlainObject(value)) {
    return invalidAgentDefinitionSave("configuration/agent-definition-save needs an agent definition object");
  }
  const agentDefinition = value;
  for (const key of Object.keys(agentDefinition)) {
    if (!AGENT_DEFINITION_KEYS.includes(key)) return invalidAgentDefinitionSave(`configuration/agent-definition-save agent definition has unknown key "${key}"`);
  }
  if (typeof agentDefinition.command !== "string" || agentDefinition.command.length === 0) {
    return invalidAgentDefinitionSave("configuration/agent-definition-save agent definition needs a non-empty command");
  }
  if (agentDefinition.args !== undefined) {
    if (!Array.isArray(agentDefinition.args) || agentDefinition.args.some(arg => typeof arg !== "string")) {
      return invalidAgentDefinitionSave("configuration/agent-definition-save agent definition args must be an array of strings");
    }
    if (agentDefinition.args.length > MAX_ARGS) return invalidAgentDefinitionSave(`configuration/agent-definition-save agent definition exceeds ${MAX_ARGS} args`);
  }
  if (agentDefinition.env !== undefined) {
    const env = agentDefinition.env;
    if (typeof env !== "object" || env === null || Array.isArray(env) || Object.values(env).some(v => typeof v !== "string")) {
      return invalidAgentDefinitionSave("configuration/agent-definition-save agent definition env must be an object with string values");
    }
    if (Object.keys(env).length > MAX_ENV_KEYS) return invalidAgentDefinitionSave(`configuration/agent-definition-save agent definition exceeds ${MAX_ENV_KEYS} env keys`);
  }
  if (agentDefinition.displayName !== undefined && typeof agentDefinition.displayName !== "string") {
    return invalidAgentDefinitionSave("configuration/agent-definition-save agent definition displayName must be a string");
  }
  const protocol = agentDefinition.protocol;
  if (protocol !== undefined && protocol !== "v1" && protocol !== "v2" && protocol !== "auto") {
    return invalidAgentDefinitionSave('configuration/agent-definition-save agent definition protocol must be "v1", "v2" or "auto"');
  }
  let hiddenOptions: string[] | undefined;
  if (agentDefinition.hiddenOptions !== undefined) {
    const fault = checkHiddenOptions(agentDefinition.hiddenOptions);
    if (fault === "not-string-array" || fault === "invalid-entry") {
      return invalidAgentDefinitionSave(
        `configuration/agent-definition-save agent definition hiddenOptions must be an array of non-empty strings of at most ${MAX_HIDDEN_OPTION_LENGTH} characters`,
      );
    }
    if (fault === "too-many") {
      return invalidAgentDefinitionSave(
        `configuration/agent-definition-save agent definition exceeds ${MAX_HIDDEN_OPTIONS} hidden options`,
      );
    }
    hiddenOptions = dedupeHiddenOptions(agentDefinition.hiddenOptions as string[]);
  }
  const expectedRevision = envelope.expectedRevision;
  if (expectedRevision !== null && (typeof expectedRevision !== "string" || expectedRevision.length === 0)) {
    return invalidAgentDefinitionSave("configuration/agent-definition-save needs expectedRevision null or a non-empty string");
  }
  const normalized: AgentDefinition = {
    command: agentDefinition.command,
    ...(agentDefinition.args !== undefined ? { args: [...(agentDefinition.args as string[])] } : {}),
    ...(agentDefinition.env !== undefined ? { env: { ...(agentDefinition.env as Record<string, string>) } } : {}),
    ...(typeof agentDefinition.displayName === "string" ? { displayName: agentDefinition.displayName } : {}),
    ...(protocol === "v1" || protocol === "v2" || protocol === "auto" ? { protocol } : {}),
    ...(hiddenOptions !== undefined && hiddenOptions.length > 0 ? { hiddenOptions } : {}),
  };
  if (JSON.stringify(normalized).length > MAX_AGENT_DEFINITION_BYTES) {
    return invalidAgentDefinitionSave(`configuration/agent-definition-save agent definition exceeds ${MAX_AGENT_DEFINITION_BYTES} bytes`);
  }
  return { ok: true, payload: { scope, name, agentDefinition: normalized, expectedRevision } };
}

/** Server-authority-only fields stripped before the shared intent validator. */
export const AUTHORITY_KEYS: readonly string[] = ["projectId", "tabId", "turnToken", "requestId", "generation", "actionId", "restoreChatId", "resumeToken", "mountedChatId", "openChatId", "openChildId", "reloadRestore", "recordId", "resolution", "itemId", "recoveryId", "expectedRevision"];
/** The exact shape a server-minted resume token has. */
export const RESUME_TOKEN_SHAPE = /^[A-Za-z0-9_-]{22}$/;
/** The host-minted chat id shape (`chat-<suffix>`). */
export const CHAT_ID_SHAPE = /^chat-[A-Za-z0-9-]{1,64}$/;
/** The exact shape an action id can have. */
export const ACTION_ID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;

export type PayloadResult<T> = { ok: true; payload: T } | { ok: false; reason: string };

export type ChildScopedPayload = { childId?: string };

/** Validator + optional displayed-child claim for the captured family. */
export function validateCapturedWithChild<T extends ChildScopedPayload>(
  command: string,
  envelope: Record<string, unknown>,
  facts: AuthorityFacts,
  validate: () => PayloadResult<T>,
): PayloadResult<T> {
  const result = validate();
  if (!result.ok) return result;
  const claim = capturedChildClaim(envelope, facts, command);
  if (!claim.ok) return claim;
  return {
    ok: true,
    payload: claim.childId === undefined ? result.payload : { ...result.payload, childId: claim.childId },
  };
}
