// One declaration per panel command: the fields it carries, the view it may
// come from and whether it must name the shown chat. The intent type, the
// allowed keys and the checks before every rule all follow from here.
// The names themselves live in protocol/intentSurface.ts.

import type { AutoContinue } from "./protocol.js";
import type { ContinueScope } from "../domain/continueWith.js";
import type { AgentLiteralFormValues } from "../discovery/agentConfig.js";
import type { PartialFormValues } from "../application/partialForms.js";
import type { MessageActionFields, MessageDismissFields } from "../messages/messageIntents.js";
import type { PANEL_COMMANDS } from "../protocol/intentSurface.js";
import type { DisplayModeKind, VisibilityMode } from "./visibilityMode.js";

export type IntentCommand = (typeof PANEL_COMMANDS)[number];

type NoFields = Record<never, never>;
type Chat = { chatId: string };
/** The turn the user saw when they acted. */
export type CapturedTurn = { generation?: number; turnToken?: number };

/** The fields of each command on the wire. */
export type PanelIntentFields = {
  /** `chatId`: the shown chat, required while one is shown. `startId`: the client's own correlation id. */
  "welcome/click": { name: string; cwdDir?: string; chatId?: string; startId?: string };
  "welcome/change-folder": NoFields;
  "welcome/launcher-cancel": NoFields;
  "welcome/add-agent": NoFields;
  "welcome/remove-confirm": { agentName: string };
  "welcome/remove-cancel": { agentName: string };
  "consent/accept": Chat;
  "consent/decline": Chat;
  "agent-form/submit-argv": { values: AgentLiteralFormValues };
  "agent-form/override-accept": { values: AgentLiteralFormValues };
  "agent-form/override-cancel": NoFields;
  "agent-form/back": NoFields;
  "chat/send": Chat & { text: string; attachmentIds?: string[]; mode?: "queue" | "send-now"; sendAt?: number };
  /** The turn the user saw. The server's authority checks and removes it first; the native panel checks it at dispatch. */
  "chat/cancel-turn": Chat & CapturedTurn;
  "chat/dismiss-health": Chat & CapturedTurn;
  "chat/stop": Chat;
  "chat/queue-remove": Chat & { id: string };
  "chat/queue-send": Chat & { id: string };
  "chat/queue-show": Chat & { id: string };
  "chat/queue-update": Chat & { id: string; text?: string; sendAt?: number };
  "chat/queue-clear": Chat & { includeNext?: true };
  "chat/queue-resume": Chat;
  "chat/limit-continue": Chat & { sendAt?: number };
  "chat/limit-dismiss": Chat;
  "chat/limit-auto": Chat & { mode: "off" | AutoContinue };
  "chat/prompts": Chat;
  "chat/list-files": Chat & { path: string };
  "chat/saved-prompts": Chat;
  "chat/saved-prompt-set": Chat & { name: string; text: string };
  "chat/saved-prompt-remove": Chat & { name: string };
  "chat/cancel-load": Chat;
  "chat/reconnect": Chat;
  "chat/fork": Chat & { rowId?: string };
  "chat/rewind": Chat & { rowId: string };
  "chat/close-stop": Chat;
  "chat/close-keep": Chat;
  "chat/draft": Chat & { text: string };
  "chat/save-markdown": Chat;
  "chat/new-chat": Chat;
  "chat/continue-options": Chat;
  "chat/continue-with": Chat & { agent: string; scope: ContinueScope };
  "chat/edit-message": Chat & { text: string };
  "chat/attach-paste-image": Chat & { bytesBase64: string; mime?: string; fileName?: string };
  "chat/attach-paste-uri": Chat & { uri: string; fileName?: string };
  "chat/attach-client-file": Chat & { bytesBase64: string; name: string; mimeType?: string };
  "chat/attach-remove": Chat & { attachmentId: string };
  "chat/anchor": Chat & { anchorItemId?: string; pinned: boolean };
  "chat/auth-pick": Chat & { methodId: string };
  "chat/auth-cancel": Chat;
  "chat/auth-return": Chat;
  "chat/auth-sign-in": Chat;
  "chat/auth-sign-out": Chat;
  /** `childId` names the child that owns the card; the validated intent drops it. `remember`: also save the offered rule. */
  "chat/permission-answer": Chat & { interactionId: string; optionId: string; childId?: string; remember?: true };
  "chat/elicitation-answer": Chat & {
    interactionId: string;
    action: "accept" | "decline" | "cancel";
    content?: Record<string, unknown>;
    childId?: string;
  };
  /** Unsent values of one pending form card, kept in this host's view context. */
  "chat/partial-form": Chat & { interactionId: string; values: PartialFormValues; childId?: string };
  "chat/auto-approve-toggle": Chat & { enabled: boolean };
  "chat/url-open": Chat & { interactionId: string; childId?: string };
  "chat/option-select": Chat & { configId: string; value: string };
  "chat/option-favorite": Chat & { configId: string; value: string; favorite: boolean };
  "chat/popup-state": Chat & { open: boolean };
  "chat/open-inactivity-settings": Chat;
  "tool/open-location": Chat & ({ interactionId: string; index: number } | { toolCallId: string; locationIndex: number });
  "tool/review-diff": Chat & { toolCallId: string; diffIndex: number };
  "tool/copy-raw": Chat & { toolCallId: string; field: "input" | "output" };
  "tool/cancel-item": Chat & { toolRowId: string };
  "recovery/retry": Chat;
  "recovery/new-session": Chat;
  "recovery/new-session-confirm": Chat;
  "recovery/new-session-cancel": Chat;
  "recovery/restart-request": Chat;
  "recovery/restart-confirm": Chat;
  "recovery/restart-cancel": Chat;
  "ui/composer-height": { px: number };
  "ui/display-mode": { kind: DisplayModeKind; mode: VisibilityMode };
  "child/cancel-work": Chat & { childId: string };
  "child/select": Chat & { childId?: string };
  "directed/open": Chat & { messageId: string };
  "webview/ready": NoFields;
  "message/dismiss": MessageDismissFields;
  "message/action": MessageActionFields;
};

/** The intent of one command; for several commands, the union of theirs. */
export type PanelIntentOf<C extends IntentCommand> = { [K in C]: { command: K } & PanelIntentFields[K] }[C];
export type PanelIntent = PanelIntentOf<IntentCommand>;

/** The views a command may come from. `surface`: the chat or one of its
 * children. `answer`: the same, but a child's view may only answer the
 * child's own cards. `any`: the rule itself decides. */
export type ViewGate = "any" | "chat" | "surface" | "answer" | "welcome" | "consent" | "add-form";

/** A command that must name the shown chat. */
function onChat<const F extends readonly string[]>(view: ViewGate, ...fields: F) {
  return { view, ownsChat: true, keys: ["chatId", ...fields] } as {
    view: ViewGate; ownsChat: true; keys: readonly ["chatId", ...F];
  };
}

/** A command without a chat, or whose rule checks the chat in its own way. */
function plain<const F extends readonly string[]>(view: ViewGate, ...fields: F) {
  return { view, ownsChat: false, keys: fields } as { view: ViewGate; ownsChat: false; keys: F };
}

export const PANEL_COMMAND_SPECS = {
  "welcome/click": plain("any", "name", "cwdDir", "chatId", "startId"),
  "welcome/change-folder": plain("welcome"),
  "welcome/launcher-cancel": plain("welcome"),
  "welcome/add-agent": plain("welcome"),
  "welcome/remove-confirm": plain("any", "agentName"),
  "welcome/remove-cancel": plain("any", "agentName"),
  "consent/accept": onChat("consent"),
  "consent/decline": onChat("consent"),
  "agent-form/submit-argv": plain("add-form", "values"),
  "agent-form/override-accept": plain("add-form", "values"),
  "agent-form/override-cancel": plain("add-form"),
  "agent-form/back": plain("add-form"),
  "chat/send": onChat("chat", "text", "attachmentIds", "mode", "sendAt"),
  "chat/cancel-turn": onChat("chat", "generation", "turnToken"),
  "chat/dismiss-health": onChat("chat", "generation", "turnToken"),
  "chat/stop": onChat("chat"),
  "chat/queue-remove": onChat("chat", "id"),
  "chat/queue-send": onChat("chat", "id"),
  "chat/queue-show": onChat("chat", "id"),
  "chat/queue-update": onChat("chat", "id", "text", "sendAt"),
  "chat/queue-clear": onChat("chat", "includeNext"),
  "chat/queue-resume": onChat("chat"),
  "chat/limit-continue": onChat("chat", "sendAt"),
  "chat/limit-dismiss": onChat("chat"),
  "chat/limit-auto": onChat("chat", "mode"),
  "chat/prompts": onChat("chat"),
  "chat/list-files": onChat("chat", "path"),
  "chat/saved-prompts": onChat("chat"),
  "chat/saved-prompt-set": onChat("chat", "name", "text"),
  "chat/saved-prompt-remove": onChat("chat", "name"),
  "chat/cancel-load": onChat("chat"),
  "chat/reconnect": onChat("surface"),
  "chat/fork": onChat("chat", "rowId"),
  "chat/rewind": onChat("chat", "rowId"),
  "chat/close-stop": plain("any", "chatId"),
  "chat/close-keep": plain("any", "chatId"),
  "chat/draft": onChat("chat", "text"),
  "chat/save-markdown": onChat("chat"),
  "chat/new-chat": onChat("chat"),
  "chat/continue-options": onChat("chat"),
  "chat/continue-with": onChat("chat", "agent", "scope"),
  "chat/edit-message": onChat("chat", "text"),
  "chat/attach-paste-image": onChat("chat", "bytesBase64", "mime", "fileName"),
  "chat/attach-paste-uri": onChat("chat", "uri", "fileName"),
  "chat/attach-client-file": onChat("chat", "bytesBase64", "name", "mimeType"),
  "chat/attach-remove": onChat("chat", "attachmentId"),
  "chat/anchor": plain("any", "chatId", "anchorItemId", "pinned"),
  "chat/auth-pick": onChat("surface", "methodId"),
  "chat/auth-cancel": onChat("surface"),
  "chat/auth-return": onChat("surface"),
  "chat/auth-sign-in": onChat("chat"),
  "chat/auth-sign-out": onChat("chat"),
  "chat/permission-answer": onChat("answer", "interactionId", "optionId", "childId", "remember"),
  "chat/elicitation-answer": onChat("answer", "interactionId", "action", "content", "childId"),
  "chat/partial-form": onChat("answer", "interactionId", "values", "childId"),
  "chat/auto-approve-toggle": plain("any", "chatId", "enabled"),
  "chat/url-open": onChat("answer", "interactionId", "childId"),
  "chat/option-select": onChat("chat", "configId", "value"),
  "chat/option-favorite": onChat("chat", "configId", "value", "favorite"),
  "chat/popup-state": onChat("chat", "open"),
  "chat/open-inactivity-settings": onChat("chat"),
  "tool/open-location": onChat("surface", "toolCallId", "locationIndex", "interactionId", "index"),
  "tool/review-diff": onChat("surface", "toolCallId", "diffIndex"),
  "tool/copy-raw": onChat("surface", "toolCallId", "field"),
  "tool/cancel-item": onChat("chat", "toolRowId"),
  "recovery/retry": onChat("surface"),
  "recovery/new-session": onChat("surface"),
  "recovery/new-session-confirm": onChat("surface"),
  "recovery/new-session-cancel": onChat("surface"),
  "recovery/restart-request": onChat("surface"),
  // Never from a child's restricted view.
  "recovery/restart-confirm": onChat("chat"),
  "recovery/restart-cancel": onChat("chat"),
  "ui/composer-height": plain("chat", "px"),
  "ui/display-mode": plain("surface", "kind", "mode"),
  "child/cancel-work": onChat("surface", "childId"),
  "child/select": onChat("surface", "childId"),
  "directed/open": onChat("surface", "messageId"),
  "webview/ready": plain("any"),
  "message/dismiss": plain("any", "key", "episode"),
  "message/action": plain("any", "key", "actionId"),
} satisfies {
  readonly [C in IntentCommand]: {
    view: ViewGate;
    ownsChat: boolean;
    keys: readonly (KeysOf<PanelIntentFields[C]> & string)[];
  };
};

type Specs = typeof PANEL_COMMAND_SPECS;
type KeysOf<T> = T extends unknown ? keyof T : never;

/** The commands whose spec names another set of keys than their fields: must stay empty. */
type SpecMismatch = {
  [C in IntentCommand]:
    | Exclude<KeysOf<PanelIntentFields[C]>, Specs[C]["keys"][number]>
    | Exclude<Specs[C]["keys"][number], KeysOf<PanelIntentFields[C]>> extends never ? never : C;
}[IntentCommand];
const specsMatchFields: [SpecMismatch] extends [never] ? true : SpecMismatch = true;
void specsMatchFields;

/** The shown chat's id for a command that must name it, else nothing. */
export type OwnedChatId<C extends IntentCommand> = Specs[C]["ownsChat"] extends true ? string : undefined;

/** The commands that carry the shown chat's id and nothing else. */
export type ChatOnlyCommand = {
  [C in IntentCommand]: Specs[C] extends { ownsChat: true; keys: readonly ["chatId"] } ? C : never;
}[IntentCommand];
