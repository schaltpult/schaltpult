// One fact table for the standalone browser command authority.
// Authorization bodies stay in src/server/commandAuthority.ts; this module
// only declares per-command facts and derives the sets from them.
//
// Runtime leaf: the one import is type-only and erased, so no vscode, node,
// DOM or server module enters the webview graph. The command names are the
// table's own keys; server/commandAuthority.ts asserts at compile time that
// they equal the authorizer union's `command` names.
import type { PANEL_COMMANDS } from "./intentSurface.js";

/** Every command the standalone authority accepts. */
export type AuthorityCommand = keyof typeof COMMAND_TABLE;

/** The typed target `validateCommandAuthority` builds (CommandTarget["kind"]). */
export type TargetKind =
  | "project"
  | "connection"
  | "consent"
  | "chat"
  | "turn"
  | "answer"
  | "elicitation"
  | "stopped-work"
  | "configuration"
  | "settings"
  | "traffic"
  | "report"
  | "diagnostics"
  | "auth"
  | "read"
  | "duplicate"
  | "clone"
  | "release"
  | "resync"
  | "receipt"
  | "failed-work"
  | "files";

/**
 * How the project claim is treated. The scope-conditional rule is typed so
 * `configuration/agent-definition-save`, `settings/save` and `settings/remove`
 * stay project-optional only for `scope === "global"`.
 */
type ProjectRule =
  | { kind: "required" }
  | { kind: "optional" }
  | { kind: "connection-level" }
  | { kind: "optional-when-scope"; scope: "global" };

/** Child targeting: refused by default, a permitted operation, an
 * authority-owned claim, or the overview family (all exempt from the gate). */
type ChildRule = "permitted" | "authority-owned" | "overview";

type Surface = "browser" | "native" | "both";

type CommandSpec = {
  /** Which surfaces accept the command; the table covers authority commands,
   * so only "browser" and "both" occur here. Native-only commands live in
   * NATIVE_ONLY_COMMANDS below. */
  surface: Exclude<Surface, "native">;
  target: TargetKind;
  project: ProjectRule;
  /** Read-only commands that answer their own refusal for a forged claim. */
  claimVsBound?: true;
  child?: ChildRule;
  /** The Agents discovery/consent family validated by validateAgentsIntent. */
  family?: "agents";
};

const required = { kind: "required" } as const satisfies ProjectRule;
const optional = { kind: "optional" } as const satisfies ProjectRule;
const connectionLevel = { kind: "connection-level" } as const satisfies ProjectRule;
const globalScopeOptional = { kind: "optional-when-scope", scope: "global" } as const satisfies ProjectRule;

const browser = "browser";
const both = "both";

/**
 * One entry per authority command. The keys define `AuthorityCommand`;
 * commandAuthority.ts holds the compile-time check that they match the
 * authorizer's own output union, so a missing or extra command is an error.
 */
export const COMMAND_TABLE = {
  "welcome/click": { surface: both, target: "project", project: required },
  "consent/accept": { surface: both, target: "consent", project: required },
  "consent/decline": { surface: both, target: "consent", project: required },
  "chat/draft": { surface: both, target: "chat", project: required },
  "chat/attach-client-file": { surface: both, target: "chat", project: required },
  "chat/attach-paste-image": { surface: both, target: "chat", project: required },
  "chat/attach-paste-uri": { surface: both, target: "chat", project: required },
  "chat/attach-remove": { surface: both, target: "chat", project: required },
  "chat/queue-remove": { surface: both, target: "chat", project: required },
  "chat/queue-clear": { surface: both, target: "chat", project: required },
  "chat/queue-resume": { surface: both, target: "chat", project: required },
  "chat/queue-update": { surface: both, target: "chat", project: required },
  "chat/queue-send": { surface: both, target: "chat", project: required },
  "chat/limit-continue": { surface: both, target: "chat", project: required },
  "chat/limit-dismiss": { surface: both, target: "chat", project: required },
  "chat/limit-auto": { surface: both, target: "chat", project: required },
  "chat/queue-show": { surface: both, target: "chat", project: required },
  "chat/prompts": { surface: both, target: "chat", project: required },
  "chat/list-files": { surface: both, target: "chat", project: required },
  "chat/saved-prompts": { surface: both, target: "chat", project: required },
  "chat/saved-prompt-set": { surface: both, target: "chat", project: required },
  "chat/saved-prompt-remove": { surface: both, target: "chat", project: required },
  "chat/continue-options": { surface: both, target: "chat", project: required },
  "chat/continue-with": { surface: both, target: "chat", project: required },
  "chat/option-select": { surface: both, target: "chat", project: required },
  "chat/option-favorite": { surface: both, target: "chat", project: required },
  "chat/anchor": { surface: both, target: "chat", project: required },
  "chat/cancel-load": { surface: both, target: "chat", project: required },
  "child/viewport": { surface: browser, target: "chat", project: required, child: "authority-owned" },
  "child/select": { surface: both, target: "chat", project: required, child: "permitted" },
  "child/cancel-work": { surface: both, target: "chat", project: required, child: "permitted" },
  "directed/open": { surface: both, target: "chat", project: required },
  "chat/send": { surface: both, target: "chat", project: required },
  "webview/ready": { surface: both, target: "connection", project: connectionLevel, claimVsBound: true },
  "chat/cancel-turn": { surface: both, target: "turn", project: required },
  "chat/permission-answer": { surface: both, target: "answer", project: required, child: "permitted" },
  "chat/elicitation-answer": { surface: both, target: "answer", project: required, child: "permitted" },
  "chat/url-open-result": { surface: browser, target: "elicitation", project: required, child: "authority-owned" },
  "chat/partial-form": { surface: both, target: "chat", project: required, child: "authority-owned" },
  "chat/stop": { surface: both, target: "chat", project: required },
  "chat/close-stop": { surface: both, target: "chat", project: required },
  "chat/close-keep": { surface: both, target: "chat", project: required },
  "stop/recover": { surface: browser, target: "stopped-work", project: required },
  "stop/discard": { surface: browser, target: "stopped-work", project: required },
  "diagnostics/read": { surface: browser, target: "diagnostics", project: optional, claimVsBound: true },
  "configuration/read": { surface: browser, target: "configuration", project: optional },
  "configuration/agent-definition-save": { surface: browser, target: "configuration", project: globalScopeOptional },
  "configuration/agent-definition-remove": { surface: browser, target: "configuration", project: required },
  "configuration/agent-remove-plan": { surface: browser, target: "configuration", project: required },
  "configuration/agent-remove-confirm": { surface: browser, target: "configuration", project: required },
  "configuration/agent-remove-cancel": { surface: browser, target: "configuration", project: required },
  "settings/read": { surface: browser, target: "settings", project: optional },
  "settings/save": { surface: browser, target: "settings", project: globalScopeOptional },
  "settings/remove": { surface: browser, target: "settings", project: globalScopeOptional },
  "settings/permission-rules": { surface: browser, target: "settings", project: required },
  "settings/permission-rule-remove": { surface: browser, target: "settings", project: required },
  "chat/auto-approve-toggle": { surface: both, target: "chat", project: required },
  "chat/dismiss-health": { surface: both, target: "chat", project: required },
  "traffic/read": { surface: browser, target: "traffic", project: optional, claimVsBound: true },
  "traffic/enable": { surface: browser, target: "project", project: required },
  "traffic/disable": { surface: browser, target: "project", project: required },
  "traffic/clear": { surface: browser, target: "project", project: required },
  "report/read": { surface: browser, target: "report", project: optional, claimVsBound: true },
  "chat/auth-pick": { surface: both, target: "chat", project: required },
  "chat/auth-cancel": { surface: both, target: "chat", project: required },
  "chat/auth-sign-in": { surface: both, target: "chat", project: required },
  "chat/auth-sign-out": { surface: both, target: "chat", project: required },
  "chat/auth-retry": { surface: browser, target: "auth", project: required },
  "chat/auth-dismiss": { surface: browser, target: "chat", project: required },
  "chat/auth-open": { surface: browser, target: "chat", project: required },
  "tool/open-location": { surface: both, target: "chat", project: required },
  "tool/cancel-item": { surface: both, target: "chat", project: required },
  "chat/reconnect": { surface: both, target: "chat", project: required },
  "chat/fork": { surface: both, target: "chat", project: required },
  "chat/rewind": { surface: both, target: "chat", project: required },
  "recovery/retry": { surface: both, target: "chat", project: required },
  "recovery/new-session": { surface: both, target: "chat", project: required },
  "recovery/new-session-confirm": { surface: both, target: "chat", project: required },
  "recovery/new-session-cancel": { surface: both, target: "chat", project: required },
  "recovery/restart-request": { surface: both, target: "chat", project: required },
  "recovery/restart-confirm": { surface: both, target: "chat", project: required },
  "recovery/restart-cancel": { surface: both, target: "chat", project: required },
  "overview/activate": { surface: browser, target: "chat", project: required, child: "overview" },
  "overview/select-child": { surface: browser, target: "chat", project: required, child: "overview" },
  "overview/toggle-expand": { surface: browser, target: "chat", project: required, child: "overview" },
  "overview/toggle-idle-group": { surface: browser, target: "chat", project: required, child: "overview" },
  "overview/rename": { surface: browser, target: "chat", project: required, child: "overview" },
  "overview/pin": { surface: browser, target: "chat", project: required, child: "overview" },
  "overview/mark-unread": { surface: browser, target: "chat", project: required, child: "overview" },
  "overview/mark-all-read": { surface: browser, target: "project", project: required, child: "overview" },
  "overview/close-request": { surface: browser, target: "chat", project: required, child: "overview" },
  "overview/close-confirm": { surface: browser, target: "chat", project: required, child: "overview" },
  "overview/close-cancel": { surface: browser, target: "chat", project: required, child: "overview" },
  "overview/restart-request": { surface: browser, target: "chat", project: required, child: "overview" },
  "overview/cancel-turn": { surface: browser, target: "chat", project: required, child: "overview" },
  "overview/start": { surface: browser, target: "connection", project: optional, child: "overview" },
  "overview/next-input": { surface: browser, target: "connection", project: optional, child: "overview" },
  "roots/ack": { surface: browser, target: "read", project: required, child: "authority-owned" },
  "tab/duplicate": { surface: browser, target: "duplicate", project: required },
  "tab/release": { surface: browser, target: "release", project: required },
  "agents/browse": { surface: browser, target: "connection", project: connectionLevel },
  "projects/feed-subscribe": { surface: browser, target: "connection", project: connectionLevel },
  "projects/feed-unsubscribe": { surface: browser, target: "connection", project: connectionLevel },
  "tab/clone": { surface: browser, target: "clone", project: connectionLevel },
  "chat/resync": { surface: browser, target: "resync", project: required },
  "receipt/read": { surface: browser, target: "receipt", project: required },
  "receipt/ack": { surface: browser, target: "receipt", project: required },
  "receipt/restore": { surface: browser, target: "receipt", project: required },
  "failed/recover": { surface: browser, target: "failed-work", project: required },
  "failed/discard": { surface: browser, target: "failed-work", project: required },
  "failed/recovery-state": { surface: browser, target: "failed-work", project: required },
  "failed/retry": { surface: browser, target: "failed-work", project: required },
  "files/read": { surface: browser, target: "files", project: required },
  "files/list": { surface: browser, target: "files", project: required },
  "captured/body": { surface: browser, target: "chat", project: required, child: "authority-owned" },
  "captured/copy": { surface: browser, target: "chat", project: required, child: "authority-owned" },
  "captured/copy-result": { surface: browser, target: "chat", project: required, child: "authority-owned" },
  "agents/toggle-expand": { surface: browser, target: "project", project: required, family: "agents" },
  "agents/refresh": { surface: browser, target: "project", project: required, family: "agents" },
  "agents/load-more": { surface: browser, target: "project", project: required, family: "agents" },
  "agents/retry": { surface: browser, target: "project", project: required, family: "agents" },
  "agents/consent": { surface: browser, target: "project", project: required, family: "agents" },
  "agents/authenticate": { surface: browser, target: "project", project: required, family: "agents" },
  "agents/copy-result": { surface: browser, target: "project", project: required, family: "agents" },
  "agents/forget-session": { surface: browser, target: "project", project: required, family: "agents" },
  "agents/delete-session": { surface: browser, target: "project", project: required, family: "agents" },
  "agents/open-session": { surface: browser, target: "project", project: required, family: "agents" },
  // 3A: the host MessageCenter is per project; a message key names its scope, so the
  // target is the project and the host looks the key up in that project's center.
  "message/dismiss": { surface: both, target: "project", project: required },
  "message/action": { surface: both, target: "project", project: required },
} as const satisfies Record<string, CommandSpec>;

type PanelCommand = (typeof PANEL_COMMANDS)[number];

/** Panel commands that never enter the browser authority. */
type NativeOnlyCommand = Exclude<PanelCommand, AuthorityCommand>;

/**
 * Explicitly native-only. The table above stays authority-only; this record
 * represents the other half of PANEL_COMMANDS so the partition is explicit.
 */
export const NATIVE_ONLY_COMMANDS = {
  "agent-form/back": "native",
  "agent-form/override-accept": "native",
  "agent-form/override-cancel": "native",
  "agent-form/submit-argv": "native",
  "chat/save-markdown": "native",
  "chat/new-chat": "native",
  "chat/edit-message": "native",
  "chat/auth-return": "native",
  "chat/open-inactivity-settings": "native",
  "chat/popup-state": "native",
  "chat/url-open": "native",
  "tool/copy-raw": "native",
  "tool/review-diff": "native",
  "ui/composer-height": "native",
  "ui/display-mode": "native",
  "welcome/add-agent": "native",
  "welcome/change-folder": "native",
  "welcome/launcher-cancel": "native",
  "welcome/remove-cancel": "native",
  "welcome/remove-confirm": "native",
} as const satisfies Record<NativeOnlyCommand, Extract<Surface, "native">>;

type BothAuthorityCommand = {
  [K in AuthorityCommand]: (typeof COMMAND_TABLE)[K]["surface"] extends "both" ? K : never;
}[AuthorityCommand];

// Compile-time surface partition: every native-panel command is either an
// authority command marked "both" or an explicitly native-only command.
type SurfaceChecks = [
  NativeOnlyCommand extends PanelCommand ? true : never,
  BothAuthorityCommand extends PanelCommand ? true : never,
  Exclude<PanelCommand, NativeOnlyCommand | BothAuthorityCommand> extends never ? true : never,
  keyof typeof NATIVE_ONLY_COMMANDS extends NativeOnlyCommand ? true : never,
];
const surfaceChecks: SurfaceChecks = [true, true, true, true];
void surfaceChecks;

export const AUTHORITY_COMMAND_NAMES: readonly AuthorityCommand[] = Object.freeze(
  Object.keys(COMMAND_TABLE) as AuthorityCommand[],
);

const namesWhere = (predicate: (spec: CommandSpec) => boolean): ReadonlySet<string> =>
  new Set(AUTHORITY_COMMAND_NAMES.filter(name => predicate(COMMAND_TABLE[name])));

export const AUTHORITY_COMMANDS: ReadonlySet<string> = new Set(AUTHORITY_COMMAND_NAMES);

export const CONNECTION_LEVEL_COMMANDS: ReadonlySet<string> = namesWhere(
  spec => spec.project.kind === "connection-level",
);

export const CLAIM_VS_BOUND_CARVE_OUTS: ReadonlySet<string> = namesWhere(
  spec => spec.claimVsBound === true,
);

export const CHILD_OWNED_AUTHORITY_COMMANDS: ReadonlySet<string> = namesWhere(
  spec => spec.child === "authority-owned",
);

export const OVERVIEW_AUTHORITY_COMMANDS: ReadonlySet<string> = namesWhere(
  spec => spec.child === "overview",
);

export const CHILD_PERMITTED_COMMANDS: ReadonlySet<string> = namesWhere(
  spec => spec.child === "permitted",
);

/** A table entry by raw wire command name, or undefined for unknown names. */
export function commandSpecOf(command: string): CommandSpec | undefined {
  if (!Object.prototype.hasOwnProperty.call(COMMAND_TABLE, command)) return undefined;
  return COMMAND_TABLE[command as AuthorityCommand];
}

/** The project-optional decision used by the shared authority chain. */
export function isProjectOptional(command: string, scope: unknown): boolean {
  const spec = commandSpecOf(command);
  if (spec === undefined) return false;
  const rule = spec.project;
  if (rule.kind === "optional") return true;
  if (rule.kind === "optional-when-scope") return scope === rule.scope;
  return false;
}
