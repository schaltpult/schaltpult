// The commands only the standalone server knows: what each carries, once. The
// senders' types, the server's allowed keys and the payload types follow from
// here. The commands it shares with the native panel are in panelIntents.ts,
// and what the server does with a claimed project in protocol/commandTable.ts.

import type { OverviewIntent } from "../agentOverview/contract.js";
import type { AgentsIntent } from "../agentsView/contract.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { SettingsKey } from "../domain/settingsCatalog.js";
import { COMMAND_TABLE, type AuthorityCommand } from "../protocol/commandTable.js";
import { PANEL_COMMAND_SPECS, type IntentCommand } from "./panelIntents.js";

type NoFields = Record<never, never>;
type Chat = { chatId: string };
/** The two places settings and agents are stored; a project's value wins. */
export type ConfigLayer = "global" | "project";
/** One raw field of one tool call. `childId`: the child whose rows are shown. */
type CapturedField = Chat & { toolCallId: string; field: "input" | "output"; childId?: string };
type Receipt = Chat & { actionId: string };
type FailedWork = Chat & { recoveryId: string };

/** The authority commands no panel, overview or agents validator owns. */
export type BrowserCommand = Exclude<AuthorityCommand, IntentCommand | OverviewIntent["command"] | AgentsIntent["command"]>;

export type BrowserCommandFields = {
  /** Where the reader is in one child's transcript. */
  "child/viewport": Chat & { childId: string; anchorItemId?: string; pinned: boolean };
  /** What the browser's own attempt to open a card's link did. `reason` is a short code, never the link. */
  "chat/url-open-result": Chat & {
    interactionId: string; childId?: string; generation: number;
    outcome: "opened" | "blocked" | "failed"; reason?: string;
  };
  "chat/auth-retry": Chat;
  "chat/auth-dismiss": Chat;
  "chat/auth-open": Chat;
  "chat/resync": Chat;
  "roots/ack": Chat & { revision: number; childId?: string };
  "receipt/read": Receipt;
  "receipt/ack": Receipt;
  "receipt/restore": Receipt;
  "stop/recover": { recordId: string; resolution?: "overwrite" };
  "stop/discard": { recordId: string; resolution?: "overwrite" };
  "failed/recover": FailedWork & { itemId: string; resolution?: "replace" | "append"; expectedRevision?: number };
  "failed/discard": FailedWork & { itemId: string; expectedRevision?: number };
  "failed/retry": FailedWork & { itemId: string };
  "failed/recovery-state": FailedWork & { expectedRevision?: number };
  "captured/body": CapturedField;
  /** `token` names the text the host holds; the text itself never comes back. */
  "captured/copy": CapturedField & { token: string };
  "captured/copy-result": CapturedField & { outcome: "copied" | "failed" | "no-adapter" };
  /** The path is relative to the project; `""` is its root. */
  "files/read": { path: string; line?: number };
  "files/list": { path: string };
  "configuration/read": NoFields;
  "configuration/agent-definition-save": { scope: ConfigLayer; name: string; agentDefinition: AgentDefinition; expectedRevision: string | null };
  "configuration/agent-definition-remove": { scope: "project"; name: string; expectedRevision: string | null };
  "configuration/agent-remove-plan": { name: string; scope: ConfigLayer };
  "configuration/agent-remove-confirm": { name: string };
  "configuration/agent-remove-cancel": NoFields;
  "settings/read": NoFields;
  "settings/save": { scope: ConfigLayer; key: SettingsKey; value: unknown; expectedRevision: string | null };
  "settings/remove": { scope: ConfigLayer; key: SettingsKey; expectedRevision: string | null };
  "settings/permission-rules": NoFields;
  "settings/permission-rule-remove": { id: string };
  "diagnostics/read": { chatId?: string };
  "traffic/read": NoFields;
  /** The user confirmed the warning. */
  "traffic/enable": { acknowledge: true };
  "traffic/disable": NoFields;
  "traffic/clear": NoFields;
  "report/read": NoFields;
  "tab/duplicate": NoFields;
  "tab/release": NoFields;
  "tab/clone": { ticket: string };
  /** A wish, not a claimed project: the server may not have opened that project yet. */
  "agents/browse": { browse: string };
  "projects/feed-subscribe": NoFields;
  "projects/feed-unsubscribe": NoFields;
};

const BROWSER_COMMAND_KEYS = {
  "child/viewport": ["chatId", "childId", "anchorItemId", "pinned"],
  "chat/url-open-result": ["chatId", "childId", "interactionId", "generation", "outcome", "reason"],
  "chat/auth-retry": ["chatId"],
  "chat/auth-dismiss": ["chatId"],
  "chat/auth-open": ["chatId"],
  "chat/resync": ["chatId"],
  "roots/ack": ["chatId", "revision", "childId"],
  "receipt/read": ["chatId", "actionId"],
  "receipt/ack": ["chatId", "actionId"],
  "receipt/restore": ["chatId", "actionId"],
  "stop/recover": ["recordId", "resolution"],
  "stop/discard": ["recordId", "resolution"],
  "failed/recover": ["chatId", "itemId", "recoveryId", "resolution", "expectedRevision"],
  "failed/discard": ["chatId", "itemId", "recoveryId", "expectedRevision"],
  "failed/retry": ["chatId", "itemId", "recoveryId"],
  "failed/recovery-state": ["chatId", "recoveryId", "expectedRevision"],
  "captured/body": ["chatId", "childId", "toolCallId", "field"],
  "captured/copy": ["chatId", "childId", "toolCallId", "field", "token"],
  "captured/copy-result": ["chatId", "childId", "toolCallId", "field", "outcome"],
  "files/read": ["path", "line"],
  "files/list": ["path"],
  "configuration/read": [],
  "configuration/agent-definition-save": ["scope", "name", "agentDefinition", "expectedRevision"],
  "configuration/agent-definition-remove": ["scope", "name", "expectedRevision"],
  "configuration/agent-remove-plan": ["name", "scope"],
  "configuration/agent-remove-confirm": ["name"],
  "configuration/agent-remove-cancel": [],
  "settings/read": [],
  "settings/save": ["scope", "key", "value", "expectedRevision"],
  "settings/remove": ["scope", "key", "expectedRevision"],
  "settings/permission-rules": [],
  "settings/permission-rule-remove": ["id"],
  "diagnostics/read": ["chatId"],
  "traffic/read": [],
  "traffic/enable": ["acknowledge"],
  "traffic/disable": [],
  "traffic/clear": [],
  "report/read": [],
  "tab/duplicate": [],
  "tab/release": [],
  "tab/clone": ["ticket"],
  "agents/browse": ["browse"],
  "projects/feed-subscribe": [],
  "projects/feed-unsubscribe": [],
} as const satisfies { readonly [C in BrowserCommand]: readonly (keyof BrowserCommandFields[C])[] };

/** The commands whose key list misses one of their fields: must stay empty. */
type KeysMissing = {
  [C in BrowserCommand]:
    Exclude<keyof BrowserCommandFields[C], (typeof BROWSER_COMMAND_KEYS)[C][number]> extends never ? never : C;
}[BrowserCommand];
const everyFieldHasKey: [KeysMissing] extends [never] ? true : KeysMissing = true;
void everyFieldHasKey;

/** The commands whose key list carries a key their fields do not declare: must stay empty. */
type KeysExtra = {
  [C in BrowserCommand]:
    Exclude<(typeof BROWSER_COMMAND_KEYS)[C][number], keyof BrowserCommandFields[C]> extends never ? never : C;
}[BrowserCommand];
const everyKeyHasField: [KeysExtra] extends [never] ? true : KeysExtra = true;
void everyKeyHasField;

/** The keys a browser may send with a command: its own, the tab's id, and the
 * claimed project unless the command belongs to the connection. */
export function browserKeysOf(command: BrowserCommand | (IntentCommand & AuthorityCommand)): readonly string[] {
  const own: readonly string[] = command in PANEL_COMMAND_SPECS
    ? PANEL_COMMAND_SPECS[command as IntentCommand].keys
    : BROWSER_COMMAND_KEYS[command as BrowserCommand];
  const envelope = COMMAND_TABLE[command].project.kind === "connection-level" ? ["command", "tabId"] : ["command", "tabId", "projectId"];
  return [...envelope, ...own];
}
