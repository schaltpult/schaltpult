// N-3: the strict payload validators, key lists and bounds the per-command
// authorizers share. Moved verbatim out of commandAuthority.ts (their bodies
// are unchanged); only the exports are new.
import type { AgentDefinition } from "../../connection/spawnTypes.js";
import { MAX_INACTIVITY_WARNING_SECONDS } from "../../host/turnWatchdog.js";
import { parsePartialFormValues } from "../../application/partialForms.js";
import { MAX_CHILD_ID_LENGTH } from "../../subagents/restrictedActions.js";
import { validateSettingValue } from "../settings.js";
import { isSettingsKey, settingAllowsScope, type SettingsKey } from "../../domain/settingsCatalog.js";
import {
  checkHiddenOptions,
  dedupeHiddenOptions,
  MAX_HIDDEN_OPTIONS,
  MAX_HIDDEN_OPTION_LENGTH,
} from "../../discovery/agentDefinitionParse.js";
import type {
  AgentDefinitionRemovePayload,
  AgentDefinitionSavePayload,
  AgentRemovalConfirmPayload,
  AgentRemovalPlanPayload,
  AuthorityFacts,
  CapturedBodyPayload,
  CapturedCopyResultPayload,
  CapturedHandlePayload,
  FilesListPayload,
  FilesReadPayload,
  PartialFormPayload,
  PermissionRuleRemovePayload,
  SettingsRemovePayload,
  SettingsSavePayload,
  UrlOpenResultPayload,
} from "./types.js";
import { isPlainObject } from "../../util/guards.js";

/** Explicit bounds for configuration payloads. */
export const MAX_AGENT_DEFINITION_BYTES = 64 * 1024;
export const MAX_ARGS = 256;
export const MAX_ENV_KEYS = 128;
export const MAX_NAME_LENGTH = 256;
export const CONFIGURATION_KEYS: readonly string[] = ["command", "projectId", "tabId", "scope", "name", "agentDefinition", "expectedRevision"];
export const AGENT_DEFINITION_KEYS: readonly string[] = ["command", "args", "env", "displayName", "protocol", "hiddenOptions"];
export const REMOVE_KEYS: readonly string[] = ["command", "projectId", "tabId", "scope", "name", "expectedRevision"];
export const REMOVAL_PLAN_KEYS: readonly string[] = ["command", "projectId", "tabId", "name", "scope"];
export const REMOVAL_CONFIRM_KEYS: readonly string[] = ["command", "projectId", "tabId", "name"];
export const REMOVAL_CANCEL_KEYS: readonly string[] = ["command", "projectId", "tabId"];
export const URL_OPEN_RESULT_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId", "childId", "interactionId", "generation", "outcome", "reason"];
export const PARTIAL_FORM_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId", "childId", "interactionId", "values"];
/** Identity plus one bounded anchor; never a value or path. */
export const CHILD_VIEWPORT_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId", "childId", "anchorItemId", "pinned"];
/** The chat/anchor anchor bound, reused so both reports share one ceiling. */
export const MAX_ANCHOR_ITEM_ID = 256;
export const MAX_URL_RESULT_REASON = 200;
/** Documented upper bound for the inactivity threshold (24 h). */
export const SETTINGS_READ_KEYS: readonly string[] = ["command", "projectId", "tabId"];
export const SETTINGS_SAVE_KEYS: readonly string[] = ["command", "projectId", "tabId", "scope", "key", "value", "expectedRevision"];
export const SETTINGS_REMOVE_KEYS: readonly string[] = ["command", "projectId", "tabId", "scope", "key", "expectedRevision"];
export const PERMISSION_RULE_REMOVE_KEYS: readonly string[] = ["command", "projectId", "tabId", "id"];
export const CHAT_AUTO_APPROVE_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId", "enabled"];
export const MESSAGE_DISMISS_KEYS: readonly string[] = ["command", "projectId", "tabId", "key", "episode"];
export const MESSAGE_ACTION_KEYS: readonly string[] = ["command", "projectId", "tabId", "key", "actionId"];
export const CHAT_DISMISS_HEALTH_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId", "generation", "turnToken"];
export const TRAFFIC_READ_KEYS: readonly string[] = ["command", "projectId", "tabId"];
export const TRAFFIC_ENABLE_KEYS: readonly string[] = ["command", "projectId", "tabId", "acknowledge"];
export const TRAFFIC_MUTATE_KEYS: readonly string[] = ["command", "projectId", "tabId"];
export const REPORT_READ_KEYS: readonly string[] = ["command", "projectId", "tabId"];
/** Retry carries only identity — never a method id, prompt or
 * text. `checkKeys` refuses every other key. */
export const AUTH_RETRY_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId"];
export const AUTH_PRESENTATION_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId"];
/** Recovery intents carry only identity and the optional
 * runtime generation — never text, an agent name, an agent definition or a turn token. */
export const RECOVERY_IDENTITY_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId", "generation"];
/** The ack carries only identity and the displayed revision.
 * An optional child id scopes it to the displayed child. */
export const ROOTS_ACK_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId", "revision", "childId"];
/** Duplication names only the project it copies from. */
export const TAB_DUPLICATE_KEYS: readonly string[] = ["command", "projectId", "tabId"];
/** `browse` is a wish, not the project claim that binds a connection: the
 * server may not have opened that project yet. */
export const AGENTS_BROWSE_KEYS: readonly string[] = ["command", "tabId", "browse"];
/** The project feed belongs to the connection and names no project. */
export const PROJECT_FEED_KEYS: readonly string[] = ["command", "tabId"];
/** A release names only the project it leaves. */
export const TAB_RELEASE_KEYS: readonly string[] = ["command", "projectId", "tabId"];
/** Consumption names only the ticket — never a project. */
export const TAB_CLONE_KEYS: readonly string[] = ["command", "tabId", "ticket"];
/** The exact shape a minted ticket can have. */
export const CLONE_TICKET_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;
/** A resync names only its root. */
export const CHAT_RESYNC_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId"];
/** A receipt names an existing chat and a bounded action id —
 * never text, a draft, a descriptor or an outcome claim. */
export const RECEIPT_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId", "actionId"];
/** Failed-work recovery names only identity and an explicit
 * resolution — never a destination tab, draft text or attachments. */
export const FAILED_WORK_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId", "itemId", "recoveryId", "resolution", "expectedRevision"];
/** The exact shape an item or recovery id can have. */
export const FAILED_ID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_FAILED_CHAT_ID = 256;
/** Files payloads carry a bounded relative path and optional line. */
export const FILES_READ_KEYS: readonly string[] = ["command", "projectId", "tabId", "path", "line"];
export const FILES_LIST_KEYS: readonly string[] = ["command", "projectId", "tabId", "path"];
export const CAPTURED_BODY_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId", "childId", "toolCallId", "diffIndex", "field"];
export const CAPTURED_HANDLE_KEYS: readonly string[] = [...CAPTURED_BODY_KEYS, "token"];
export const CAPTURED_COPY_RESULT_KEYS: readonly string[] = ["command", "projectId", "tabId", "chatId", "childId", "toolCallId", "field", "outcome"];
export const MAX_CAPTURED_TOKEN = 256;
export const MAX_TOOL_CALL_ID = 256;
export const MAX_FILE_WIRE_PATH = 1_024;
/** The one line ceiling stored locations are also sanitized to. */
export const MAX_FILE_LINE = 10_000_000;

export function invalidAgentDefinitionSave(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

export function checkKeys(envelope: Record<string, unknown>, allowed: readonly string[], command: string): string | undefined {
  for (const key of Object.keys(envelope)) {
    if (!allowed.includes(key)) return `${command} has unknown key "${key}"`;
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
): { ok: true; payload: AgentDefinitionRemovePayload } | { ok: false; reason: string } {
  const keys = checkKeys(envelope, REMOVE_KEYS, "configuration/agent-definition-remove");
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
): { ok: true; payload: FilesReadPayload } | { ok: false; reason: string } {
  const keys = checkKeys(envelope, FILES_READ_KEYS, "files/read");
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
): { ok: true; payload: FilesListPayload } | { ok: false; reason: string } {
  const keys = checkKeys(envelope, FILES_LIST_KEYS, "files/list");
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

export function validateCapturedBodyPayload(
  envelope: Record<string, unknown>,
): { ok: true; payload: CapturedBodyPayload } | { ok: false; reason: string } {
  const keys = checkKeys(envelope, CAPTURED_BODY_KEYS, "captured/body");
  if (keys !== undefined) return { ok: false, reason: keys };
  const toolCallId = envelope.toolCallId;
  if (typeof toolCallId !== "string" || toolCallId.trim() === "" || toolCallId.length > MAX_TOOL_CALL_ID) {
    return { ok: false, reason: "captured/body needs a bounded non-empty tool call id" };
  }
  const hasDiff = envelope.diffIndex !== undefined;
  const hasField = envelope.field !== undefined;
  if (hasDiff === hasField) {
    return { ok: false, reason: "captured/body needs exactly one of diffIndex or field" };
  }
  if (hasDiff) {
    const diffIndex = envelope.diffIndex;
    if (typeof diffIndex !== "number" || !Number.isInteger(diffIndex) || diffIndex < 0) {
      return { ok: false, reason: "captured/body diffIndex must be a non-negative integer" };
    }
    return { ok: true, payload: { toolCallId, diffIndex } };
  }
  const field = envelope.field;
  if (field !== "input" && field !== "output") {
    return { ok: false, reason: "captured/body field must be input or output" };
  }
  return { ok: true, payload: { toolCallId, field } };
}

/** Strict handle shape. A token is a bounded opaque capability name,
 * never body text; the side selector is reused from captured/body. */
export function validateCapturedHandlePayload(
  envelope: Record<string, unknown>,
  command: string,
): { ok: true; payload: CapturedHandlePayload } | { ok: false; reason: string } {
  const keys = checkKeys(envelope, CAPTURED_HANDLE_KEYS, command);
  if (keys !== undefined) return { ok: false, reason: keys };
  const token = envelope.token;
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_CAPTURED_TOKEN) {
    return { ok: false, reason: `${command} needs a bounded opaque handle` };
  }
  const sideEnvelope: Record<string, unknown> = { ...envelope, command: "captured/body" };
  delete sideEnvelope.token;
  const side = validateCapturedBodyPayload(sideEnvelope);
  if (!side.ok) return side;
  return {
    ok: true,
    payload: "diffIndex" in side.payload
      ? { token, toolCallId: side.payload.toolCallId, diffIndex: side.payload.diffIndex }
      : { token, toolCallId: side.payload.toolCallId, field: side.payload.field },
  };
}

/** The page's verdict is a literal, not a claim. Any extra
 * key — text in particular — is refused before dispatch. */
export function validateCapturedCopyResultPayload(
  envelope: Record<string, unknown>,
): { ok: true; payload: CapturedCopyResultPayload } | { ok: false; reason: string } {
  const keys = checkKeys(envelope, CAPTURED_COPY_RESULT_KEYS, "captured/copy-result");
  if (keys !== undefined) return { ok: false, reason: keys };
  const toolCallId = envelope.toolCallId;
  if (typeof toolCallId !== "string" || toolCallId.trim() === "" || toolCallId.length > MAX_TOOL_CALL_ID) {
    return { ok: false, reason: "captured/copy-result needs a bounded non-empty tool call id" };
  }
  const field = envelope.field;
  if (field !== "input" && field !== "output") {
    return { ok: false, reason: "captured/copy-result field must be input or output" };
  }
  const outcome = envelope.outcome;
  if (outcome !== "copied" && outcome !== "failed" && outcome !== "no-adapter") {
    return { ok: false, reason: "captured/copy-result outcome must be copied, failed or no-adapter" };
  }
  return { ok: true, payload: { toolCallId, field, outcome } };
}

export function validateRemovalPlanPayload(
  envelope: Record<string, unknown>,
): { ok: true; payload: AgentRemovalPlanPayload } | { ok: false; reason: string } {
  const keys = checkKeys(envelope, REMOVAL_PLAN_KEYS, "configuration/agent-remove-plan");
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
): { ok: true; payload: AgentRemovalConfirmPayload } | { ok: false; reason: string } {
  const keys = checkKeys(envelope, REMOVAL_CONFIRM_KEYS, "configuration/agent-remove-confirm");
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
): { ok: true; payload: SettingsSavePayload } | { ok: false; reason: string } {
  const command = "settings/save";
  const keys = checkKeys(envelope, SETTINGS_SAVE_KEYS, command);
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
  envelope: Record<string, unknown>, command: string,
): { ok: true; payload: PermissionRuleRemovePayload } | { ok: false; reason: string } {
  const keys = checkKeys(envelope, PERMISSION_RULE_REMOVE_KEYS, command);
  if (keys !== undefined) return { ok: false, reason: keys };
  const { id } = envelope;
  return typeof id === "string" && /^[0-9a-f]{64}$/.test(id) ? { ok: true, payload: { id } } : { ok: false, reason: `${command} without a rule id` };
}

/** Strict settings-remove payload (unknown keys refused). */
export function validateSettingsRemovePayload(
  envelope: Record<string, unknown>,
): { ok: true; payload: SettingsRemovePayload } | { ok: false; reason: string } {
  const command = "settings/remove";
  const keys = checkKeys(envelope, SETTINGS_REMOVE_KEYS, command);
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
): { ok: true; payload: UrlOpenResultPayload } | { ok: false; reason: string } {
  const keys = checkKeys(envelope, URL_OPEN_RESULT_KEYS, "chat/url-open-result");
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
): { ok: true; payload: PartialFormPayload } | { ok: false; reason: string } {
  const keys = checkKeys(envelope, PARTIAL_FORM_KEYS, "chat/partial-form");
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
): { ok: true; payload: AgentDefinitionSavePayload } | { ok: false; reason: string } {
  for (const key of Object.keys(envelope)) {
    if (!CONFIGURATION_KEYS.includes(key)) return invalidAgentDefinitionSave(`configuration/agent-definition-save has unknown key "${key}"`);
  }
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
