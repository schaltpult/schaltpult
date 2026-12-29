// The contributed `schaltpult.*` settings keys, declared once for the
// extension host. `SETTING` holds the fully qualified id (for
// affectsConfiguration and package.json parity); `SETTING_NAME` holds the
// section-relative key used with config().get/inspect/update.

export const SETTING = {
  agents: "schaltpult.agents",
  defaultWorkingDirectory: "schaltpult.defaultWorkingDirectory",
  defaultChatLocation: "schaltpult.defaultChatLocation",
  autoApprovePermissions: "schaltpult.autoApprovePermissions",
  busySendMode: "schaltpult.busySendMode",
  inactivityWarningSeconds: "schaltpult.inactivityWarningSeconds",
  promptHistory: "schaltpult.promptHistory",
  keepUnsent: "schaltpult.keepUnsent",
  notifyWhenFinished: "schaltpult.notifyWhenFinished",
  responseReasoningDisplay: "schaltpult.responseReasoningDisplay",
  responseToolCallDisplay: "schaltpult.responseToolCallDisplay",
  logTraffic: "schaltpult.logTraffic",
  logLevel: "schaltpult.logLevel",
} as const;

export type SettingKey = keyof typeof SETTING;

export const SETTING_NAME = {
  agents: "agents",
  defaultWorkingDirectory: "defaultWorkingDirectory",
  defaultChatLocation: "defaultChatLocation",
  autoApprovePermissions: "autoApprovePermissions",
  busySendMode: "busySendMode",
  inactivityWarningSeconds: "inactivityWarningSeconds",
  promptHistory: "promptHistory",
  keepUnsent: "keepUnsent",
  notifyWhenFinished: "notifyWhenFinished",
  responseReasoningDisplay: "responseReasoningDisplay",
  responseToolCallDisplay: "responseToolCallDisplay",
  logTraffic: "logTraffic",
  logLevel: "logLevel",
} as const satisfies Record<SettingKey, string>;

// Compile-time check: every qualified key is the prefix plus its relative name.
const PREFIXED_MATCH_NAMES: { readonly [K in SettingKey]: `schaltpult.${(typeof SETTING_NAME)[K]}` } = SETTING;
void PREFIXED_MATCH_NAMES;
