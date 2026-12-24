// N-3: authority-only management commands: configuration, settings, host
// messages and contained project files. Each carries its own strict payload
// and no panel intent; the payload parse and the typed target live in the same
// authorizer.
import { parseMessageAction, parseMessageDismiss } from "../../messages/messageIntents.js";
import {
  MESSAGE_ACTION_KEYS,
  MESSAGE_DISMISS_KEYS,
  REMOVAL_CANCEL_KEYS,
  SETTINGS_READ_KEYS,
  checkKeys,
  validateAgentDefinitionRemovePayload,
  validateAgentDefinitionSavePayload,
  validateFilesListPayload,
  validateFilesReadPayload,
  validateRemovalConfirmPayload,
  validateRemovalPlanPayload,
  validatePermissionRuleRemovePayload,
  validateSettingsRemovePayload,
  validateSettingsSavePayload,
} from "./payloads.js";
import { keysOnlyAuthorizer, payloadAuthorizer, projectBound, type Authorizer } from "./shared.js";

/** Project authority is the whole check; env is returned only through this
 * session-bound management surface. */
const configurationRead: Authorizer<"configuration/read"> = (_envelope, ctx) => ({
  ok: true,
  command: { command: ctx.command, target: { kind: "configuration", projectId: ctx.projectId } },
});

/** Configuration writes carry their own strict payload, never a panel intent
 * (the native panel never sees this command). Deliberately NOT `projectBound`:
 * the command table marks it `globalScopeOptional`, so a global agent
 * definition can be saved without a project. */
const agentDefinitionSave = payloadAuthorizer<"configuration/agent-definition-save">("configuration", validateAgentDefinitionSavePayload);

// Removal commands carry strict payloads and no panel
// intent. The channel recomputes the plan before any destructive effect.
const agentDefinitionRemove = projectBound(payloadAuthorizer<"configuration/agent-definition-remove">("configuration", validateAgentDefinitionRemovePayload));
const agentRemovePlan = projectBound(payloadAuthorizer<"configuration/agent-remove-plan">("configuration", validateRemovalPlanPayload));
const agentRemoveConfirm = projectBound(payloadAuthorizer<"configuration/agent-remove-confirm">("configuration", validateRemovalConfirmPayload));
const agentRemoveCancel = projectBound(keysOnlyAuthorizer<"configuration/agent-remove-cancel">("configuration", REMOVAL_CANCEL_KEYS));

const settingsRead = keysOnlyAuthorizer<"settings/read">("settings", SETTINGS_READ_KEYS);
const settingsSave = payloadAuthorizer<"settings/save">("settings", validateSettingsSavePayload);
const permissionRules = projectBound(keysOnlyAuthorizer<"settings/permission-rules">("settings", SETTINGS_READ_KEYS));
const permissionRuleRemove = projectBound(payloadAuthorizer<"settings/permission-rule-remove">("settings", validatePermissionRuleRemovePayload));
const settingsRemove = payloadAuthorizer<"settings/remove">("settings", validateSettingsRemovePayload);

// 3A: message intents carry only the key (and an episode or action id).
const messageDismiss = projectBound(payloadAuthorizer<"message/dismiss">("project", (envelope, command) => {
  const keys = checkKeys(envelope, MESSAGE_DISMISS_KEYS, command);
  if (keys !== undefined) return { ok: false, reason: keys };
  const parsed = parseMessageDismiss(envelope);
  return parsed.ok ? { ok: true, payload: parsed.fields } : { ok: false, reason: parsed.reason };
}));

const messageAction = projectBound(payloadAuthorizer<"message/action">("project", (envelope, command) => {
  const keys = checkKeys(envelope, MESSAGE_ACTION_KEYS, command);
  if (keys !== undefined) return { ok: false, reason: keys };
  const parsed = parseMessageAction(envelope);
  return parsed.ok ? { ok: true, payload: parsed.fields } : { ok: false, reason: parsed.reason };
}));

// 53: a contained read is authority-only — no panel intent. The
// handler resolves canonicalDir from live project membership.
const filesRead = projectBound(payloadAuthorizer<"files/read">("files", validateFilesReadPayload));
const filesList = projectBound(payloadAuthorizer<"files/list">("files", validateFilesListPayload));

export const MANAGEMENT_AUTHORIZERS = {
  "configuration/read": configurationRead,
  "configuration/agent-definition-save": agentDefinitionSave,
  "configuration/agent-definition-remove": agentDefinitionRemove,
  "configuration/agent-remove-plan": agentRemovePlan,
  "configuration/agent-remove-confirm": agentRemoveConfirm,
  "configuration/agent-remove-cancel": agentRemoveCancel,
  "settings/read": settingsRead,
  "settings/save": settingsSave,
  "settings/remove": settingsRemove,
  "settings/permission-rules": permissionRules,
  "settings/permission-rule-remove": permissionRuleRemove,
  "message/dismiss": messageDismiss,
  "message/action": messageAction,
  "files/read": filesRead,
  "files/list": filesList,
};
