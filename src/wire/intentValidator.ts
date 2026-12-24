// Host-owned pure intent authorization: the inbound
// allow-list and the exhaustive per-command predicates. Browser-safe DTOs stay
// in protocol.ts; this module owns WHO may act, validated before any effect.

import type { AgentLiteralFormValues } from "../discovery/agentConfig.js";
import type { SessionOptionsView } from "../domain/acpProjection.js";
import type { Verdict } from "../protocol/intentVerdict.js";
import { childTargetOf, isChildPermittedOperation, type ChildTarget } from "../subagents/restrictedActions.js";
import type { RecoveryGate, ToolItemGate } from "./protocol.js";
import { strictUnknownKeyReason } from "../protocol/strictIntentKeys.js";
import { isPlainObject } from "../util/guards.js";
import type { MessageActionFields, MessageDismissFields } from "../messages/messageIntents.js";
import { PANEL_COMMANDS } from "../protocol/intentSurface.js";
import type { DisplayModeKind, VisibilityMode } from "./visibilityMode.js";
import { welcomeClick, welcomeChangeFolder, welcomeLauncherCancel, welcomeAddAgent, welcomeRemoveChoice } from "./intentRules/welcome.js";
import { consentAnswer, uiComposerHeight, uiDisplayMode, childCancelWork, childSelect, webviewReady, messageDismiss, messageAction, directedOpen } from "./intentRules/misc.js";
import { chatSend, chatCancelTurnOrStop, chatDismissHealth, chatListFiles, chatQueueEdit, chatQueueUpdate, chatSavedPromptRemove, chatSavedPromptSet, chatCancelLoad, chatReplacementDismiss, chatReconnect, chatFork, chatRewind, chatAccount, chatCloseChoice, chatDraft, chatAttach, chatAttachPasteImage, chatAttachPasteUri, chatAttachClientFile, chatAttachRemove, chatAnchor, chatAuthPick, chatAuthReturn, chatAuthCancel, chatPermissionAnswer, chatElicitationAnswer, chatAutoApproveToggle, chatUrlOpen, chatOptionSelect, chatOptionFavorite, chatPopupState, chatOpenInactivitySettings } from "./intentRules/chat.js";
import { toolOpenLocation, toolReviewDiff, toolCopyRaw, toolCancelItem } from "./intentRules/tool.js";
import { recoveryRetry, recoveryNewSession, recoveryNewSessionChoice, recoveryRestartRequest, recoveryRestartChoice } from "./intentRules/recovery.js";
import { agentFormSubmitArgv, agentFormOverrideAccept, agentFormBack } from "./intentRules/agentForm.js";
import { reject, type IntentRule } from "./intentRules/shared.js";
import { APP_RESET_ALL_COMMAND } from "./resetPhrase.js";
export { APP_RESET_ALL_COMMAND };
import { reject as rejectVerdict } from "../protocol/intentVerdict.js";

/** The keys each command's branch actually reads (beyond `command`,
 * which is always allowed). The single strict-key policy for the panel
 * surface; enforced once, before any per-command state check. */
const PANEL_ALLOWED_KEYS: Record<string, readonly string[]> = {
  "welcome/click": ["name", "cwdDir", "chatId", "startId"],
  "welcome/change-folder": [],
  "welcome/launcher-cancel": [],
  "consent/accept": ["chatId"],
  "consent/decline": ["chatId"],
  // childId: the child-targeted form of an answer intent (the frozen
  // owner matching consumes it; a childId on a root-owned card still dies
  // at the does-not-own gate).
  "chat/send": ["chatId", "text", "attachmentIds", "childId", "mode", "sendAt"],
  // The captured turn identity rides the action — optional
  // here because the standalone authority strips it before this shared
  // validator; the native panel requires it at dispatch.
  "chat/cancel-turn": ["chatId", "generation", "turnToken"],
  "chat/dismiss-health": ["chatId", "generation", "turnToken"],
  "chat/queue-remove": ["chatId", "id"],
  "chat/queue-clear": ["chatId", "includeNext"],
  "chat/queue-resume": ["chatId"],
  "chat/queue-update": ["chatId", "id", "text", "sendAt"],
  "chat/queue-send": ["chatId", "id"],
  "chat/queue-show": ["chatId", "id"],
  "chat/prompts": ["chatId"],
  "chat/list-files": ["chatId", "path"],
  "chat/saved-prompts": ["chatId"],
  "chat/saved-prompt-set": ["chatId", "name", "text"],
  "chat/saved-prompt-remove": ["chatId", "name"],
  "chat/cancel-load": ["chatId"],
  "chat/stop": ["chatId"],
  "chat/replacement-dismiss": ["chatId"],
  "chat/reconnect": ["chatId"],
  "chat/fork": ["chatId", "rowId"],
  "chat/rewind": ["chatId", "rowId"],
  "chat/close-stop": ["chatId"],
  "chat/close-keep": ["chatId"],
  "chat/draft": ["chatId", "text"],
  "chat/attach": ["chatId"],
  "chat/save-markdown": ["chatId"],
  "chat/new-chat": ["chatId"],
  "chat/edit-message": ["chatId", "text"],
  "chat/attach-paste-image": ["chatId", "bytesBase64", "mime", "fileName"],
  "chat/attach-paste-uri": ["chatId", "uri", "fileName"],
  "chat/attach-client-file": ["chatId", "bytesBase64", "name", "mimeType"],
  "chat/attach-remove": ["chatId", "attachmentId"],
  "chat/anchor": ["chatId", "anchorItemId", "pinned"],
  "chat/auth-pick": ["chatId", "methodId"],
  "chat/auth-cancel": ["chatId"],
  "chat/auth-return": ["chatId"],
  "chat/auth-sign-in": ["chatId"],
  "chat/auth-sign-out": ["chatId"],
  "chat/permission-answer": ["chatId", "interactionId", "optionId", "childId", "remember"],
  "chat/elicitation-answer": ["chatId", "interactionId", "action", "content", "childId"],
  "chat/auto-approve-toggle": ["chatId", "enabled"],
  "tool/open-location": ["chatId", "toolCallId", "locationIndex", "interactionId", "index"],
  "tool/review-diff": ["chatId", "toolCallId", "diffIndex"],
  "tool/copy-raw": ["chatId", "toolCallId", "field"],
  "tool/cancel-item": ["chatId", "toolRowId"],
  "chat/url-open": ["chatId", "interactionId", "childId"],
  "chat/option-select": ["chatId", "configId", "value"],
  "chat/option-favorite": ["chatId", "configId", "value", "favorite"],
  "recovery/retry": ["chatId"],
  "recovery/new-session": ["chatId"],
  "recovery/new-session-confirm": ["chatId"],
  "recovery/new-session-cancel": ["chatId"],
  "recovery/restart-request": ["chatId"],
  "recovery/restart-confirm": ["chatId"],
  "recovery/restart-cancel": ["chatId"],
  "chat/popup-state": ["chatId", "open"],
  "chat/open-inactivity-settings": ["chatId"],
  "agent-form/submit-argv": ["values"],
  "agent-form/override-accept": [],
  "agent-form/back": [],
  "welcome/add-agent": [],
  "welcome/remove-confirm": ["agentName"],
  "welcome/remove-cancel": ["agentName"],
  "ui/composer-height": ["px"],
  "ui/display-mode": ["kind", "mode"],
  "child/cancel-work": ["chatId", "childId"],
  "child/select": ["chatId", "childId"],
  "directed/open": ["chatId", "messageId"],
  "webview/ready": [],
  "message/dismiss": ["key", "episode"],
  "message/action": ["key", "actionId"],
};


/** Inbound intents — the exhaustive allow-list. */
export type IntentCommand =
  | "welcome/click"
  | "child/select"
  | "consent/accept"
  | "consent/decline"
  | "chat/send"
  | "chat/cancel-turn"
  | "chat/dismiss-health"
  | "chat/queue-remove"
  | "chat/queue-clear"
  | "chat/queue-resume"
  | "chat/queue-update"
  | "chat/queue-send"
  | "chat/queue-show"
  | "chat/prompts"
  | "chat/list-files"
  | "chat/saved-prompts"
  | "chat/saved-prompt-set"
  | "chat/saved-prompt-remove"
  | "chat/cancel-load"
  | "chat/stop"
  | "chat/replacement-dismiss"
  | "chat/reconnect"
  | "chat/fork"
  | "chat/rewind"
  | "chat/close-stop"
  | "chat/close-keep"
  | "chat/draft"
  | "chat/attach"
  | "chat/save-markdown"
  | "chat/new-chat"
  | "chat/edit-message"
  | "chat/attach-paste-image"
  | "chat/attach-paste-uri"
  | "chat/attach-client-file"
  | "chat/attach-remove"
  | "chat/anchor"
  | "chat/auth-pick"
  | "chat/auth-cancel"
  | "chat/auth-return"
  | "chat/auth-sign-in"
  | "chat/auth-sign-out"
  | "chat/permission-answer"
  | "chat/elicitation-answer"
  | "chat/auto-approve-toggle"
  | "tool/open-location"
  | "tool/review-diff"
  | "tool/copy-raw"
  | "tool/cancel-item"
  | "chat/url-open"
  | "chat/option-select"
  | "chat/option-favorite"
  | "recovery/retry"
  | "recovery/new-session"
  | "recovery/new-session-confirm"
  | "recovery/new-session-cancel"
  | "recovery/restart-request"
  | "recovery/restart-confirm"
  | "recovery/restart-cancel"
  | "chat/popup-state"
  | "chat/open-inactivity-settings"
  | "agent-form/submit-argv"
  | "agent-form/override-accept"
  | "agent-form/back"
  | "welcome/add-agent"
  | "welcome/remove-confirm"
  | "welcome/remove-cancel"
  | "welcome/change-folder"
  | "welcome/launcher-cancel"
  | "ui/composer-height"
  | "ui/display-mode"
  | "webview/ready"
  | "message/dismiss"
  | "message/action"
  /** The child-permitted cancel surface. */
  | "child/cancel-work"
  /** Counterpart navigation for a linked directed message. */
  | "directed/open";

const COMMAND_LIST = PANEL_COMMANDS;



// Exhaustive both ways: a missing or an extra command is a compile error.
type CommandsMatch = [IntentCommand] extends [(typeof COMMAND_LIST)[number]]
  ? [(typeof COMMAND_LIST)[number]] extends [IntentCommand]
    ? true
    : never
  : never;
const commandsMatch: CommandsMatch = true;
void commandsMatch;

// --- Inbound intent authorization -----------------------------------
//
// The allow-list above is the FIRST gate, not the whole policy: a known
// command must additionally match the host's explicit view/ownership state
// before it may act. Pure and synchronous so the panel can validate before
// any mutation or await.

/** One settled permission card's gate: bounded id, display scope and location
 * count. Only `tool/open-location` reads this list; answer intents must match
 * `pendingInteractions` alone. */
export type SettledPermissionGate = {
  interactionId: string;
  childId?: string;
  locationCount: number;
};

/** Host-owned snapshot the validator checks intents against. */
export type PanelHostState = {
  view: PanelViewName;
  /** Owning chatId the current view expects ("" when the view has none). */
  chatId: string;
  /** The owning chat is live (connecting/ready) — a Stop for it may act. */
  live: boolean;
  /** The owning chat crashed/errored — a Reconnect for it may act. */
  crashed: boolean;
  /** chatIds of chats currently open in the registry (membership gates). */
  openChatIds: readonly string[];
  /** Chat with a pending close confirmation (close-stop/close-keep validation). */
  pendingCloseChatId: string | undefined;
  /** Form submission awaiting an override confirm (override-accept validation). */
  pendingForm: { values: AgentLiteralFormValues } | undefined;
  /** Agent with a pending removal confirmation (remove intent validation). */
  pendingRemoveAgent: string | undefined;
  /** The auth flow pinned to the owning chat, if any (auth intent
   * validation). It includes the browser states; `terminal-waiting` stays
   * tolerated for the native renderer. */
  authFlow:
    | {
        chatId: string;
        state:
          | "waiting-pick"
          | "agent-running"
          | "terminal-waiting"
          | "manual-waiting"
          | "setup-failed"
          | "auth-failed"
          | "dismissed";
        methodIds: readonly string[];
      }
    | undefined;
  /** Pending interaction cards for the owning chat (answer intent
   * validation — optionIds are validated against the host-captured options). */
  pendingInteractions: readonly {
    kind: "permission" | "elicitation";
    interactionId: string;
    /** The owning child for a child-scoped card — absent
     * for root-owned cards. Answer intents must match it exactly. */
    childId?: string;
    options: readonly string[];
    /** Elicitation mode (chat/url-open validation). */
    mode?: string;
    /** Location count of the pending permission card (index bounds). */
    locationCount?: number;
  }[];
  /** Settled permission cards of the displayed scope (open-location
   * validation). Optional so older hand-built fixtures stay valid. */
  settledPermissions?: readonly SettledPermissionGate[];
  /** Host-stored tool items of the focused chat — the gate
   * state for tool-row open-location / review-diff / copy-raw intents.
   * Optional so older hand-built fixtures stay valid. */
  toolItems?: readonly ToolItemGate[];
  /** Canonical options view for the owning chat
   * (chat/option-select validation — configId/value checked against the
   * host-captured state). Optional so older hand-built fixtures stay valid. */
  sessionOptions?: SessionOptionsView | null;
  /** The chat whose load is currently in flight — the only
   * chat a chat/cancel-load intent may act on. */
  loadInProgressChatId?: string;
  /** The recovery state of the owning chat (recovery
   * intent validation — retry/new-session may act only on it). */
  recovery?: RecoveryGate;
  /** Chat with an armed new-session confirmation (consume-once). */
  pendingNewSessionChatId?: string;
  /** The chat whose live turn currently offers an explicit
   * Restart (running or never-settling cancellation). */
  restartOfferedChatId?: string;
  /** Chat with the armed host-owned restart confirmation lease. */
  pendingRestartChatId?: string;
  /** The unified launcher is open on the welcome view —
   * its cwdDir is changeable and its cancel may return to a conversation. */
  launcher?: { cwdDir: string | null; returnChatId: string | null } | undefined;
  /** Announced child ids per open root — the child
 *   membership gate for child/cancel-work dispatch. Optional so older
 * hand-built fixtures stay valid. */
  childIdsByChat?: Record<string, readonly string[]>;
};
export type PanelViewName = "welcome" | "consent" | "add-form" | "select-agent" | "show-chat" | "show-child" | "transitioning";

export type PanelIntent =
  | { command: "welcome/click"; name: string; cwdDir?: string; startId?: string }
  | { command: "consent/accept" | "consent/decline"; chatId: string }
  | { command: "chat/send"; chatId: string; text: string; attachmentIds?: string[]; mode?: "queue" | "send-now"; sendAt?: number }
  | { command: "chat/cancel-turn" | "chat/stop" | "chat/replacement-dismiss"; chatId: string; generation?: number; turnToken?: number }
  | { command: "chat/dismiss-health"; chatId: string; generation?: number; turnToken?: number }
  | { command: "chat/queue-remove"; chatId: string; id: string }
  | { command: "chat/queue-clear"; chatId: string; includeNext?: true }
  | { command: "chat/queue-resume"; chatId: string }
  | { command: "chat/queue-update"; chatId: string; id: string; text?: string; sendAt?: number }
  | { command: "chat/queue-send"; chatId: string; id: string }
  | { command: "chat/queue-show"; chatId: string; id: string }
  | { command: "chat/prompts"; chatId: string }
  | { command: "chat/list-files"; chatId: string; path: string }
  | { command: "chat/saved-prompts"; chatId: string }
  | { command: "chat/saved-prompt-set"; chatId: string; name: string; text: string }
  | { command: "chat/saved-prompt-remove"; chatId: string; name: string }
  | { command: "chat/cancel-load"; chatId: string }
  | { command: "chat/reconnect"; chatId: string }
  | { command: "chat/fork"; chatId: string; rowId?: string }
  | { command: "chat/rewind"; chatId: string; rowId: string }
  | { command: "chat/close-stop" | "chat/close-keep"; chatId: string }
  | { command: "chat/draft"; chatId: string; text: string }
  | { command: "chat/attach"; chatId: string }
  | { command: "chat/save-markdown"; chatId: string }
  | { command: "chat/new-chat"; chatId: string }
  | { command: "chat/edit-message"; chatId: string; text: string }
  | { command: "chat/attach-paste-image"; chatId: string; bytesBase64: string; mime?: string; fileName?: string }
  | { command: "chat/attach-paste-uri"; chatId: string; uri: string; fileName?: string }
  | { command: "chat/attach-client-file"; chatId: string; bytesBase64: string; name: string; mimeType?: string }
  | { command: "chat/attach-remove"; chatId: string; attachmentId: string }
  | { command: "chat/anchor"; chatId: string; anchorItemId?: string; pinned: boolean }
  | { command: "chat/auth-pick"; chatId: string; methodId: string }
  | { command: "chat/auth-cancel"; chatId: string }
  | { command: "chat/auth-return"; chatId: string }
  | { command: "chat/auth-sign-in" | "chat/auth-sign-out"; chatId: string }
  | { command: "chat/permission-answer"; chatId: string; interactionId: string; optionId: string; /** Also save the rule the card offers. */ remember?: true }
  | {
      command: "chat/elicitation-answer";
      chatId: string;
      interactionId: string;
      action: "accept" | "decline" | "cancel";
      content?: Record<string, unknown>;
    }
  | { command: "chat/auto-approve-toggle"; chatId: string; enabled: boolean }
  | { command: "tool/open-location"; chatId: string; interactionId: string; index: number }
  | { command: "tool/open-location"; chatId: string; toolCallId: string; locationIndex: number }
  | { command: "tool/review-diff"; chatId: string; toolCallId: string; diffIndex: number }
  | { command: "tool/copy-raw"; chatId: string; toolCallId: string; field: "input" | "output" }
  | { command: "tool/cancel-item"; chatId: string; toolRowId: string }
  | { command: "chat/url-open"; chatId: string; interactionId: string; childId?: string }
  | { command: "chat/option-select"; chatId: string; configId: string; value: string }
  | { command: "chat/option-favorite"; chatId: string; configId: string; value: string; favorite: boolean }
  | { command: "recovery/retry"; chatId: string }
  | { command: "recovery/new-session"; chatId: string }
  | { command: "recovery/new-session-confirm"; chatId: string }
  | { command: "recovery/new-session-cancel"; chatId: string }
  | { command: "recovery/restart-request"; chatId: string }
  | { command: "recovery/restart-confirm"; chatId: string }
  | { command: "recovery/restart-cancel"; chatId: string }
  | { command: "chat/popup-state"; chatId: string; open: boolean }
  | { command: "chat/open-inactivity-settings"; chatId: string }
  | { command: "agent-form/submit-argv"; values: AgentLiteralFormValues }
  | { command: "agent-form/override-accept" }
  | { command: "agent-form/back" }
  | { command: "welcome/add-agent" }
  | { command: "welcome/remove-confirm"; agentName: string }
  | { command: "welcome/remove-cancel"; agentName: string }
  | { command: "welcome/change-folder" }
  | { command: "welcome/launcher-cancel" }
  | { command: "ui/composer-height"; px: number }
  | { command: "ui/display-mode"; kind: DisplayModeKind; mode: VisibilityMode }
  | { command: "child/cancel-work"; chatId: string; childId: string }
  | { command: "child/select"; chatId: string; childId?: string }
  | { command: "directed/open"; chatId: string; messageId: string }
  | { command: "webview/ready" }
  | ({ command: "message/dismiss" } & MessageDismissFields)
  | ({ command: "message/action" } & MessageActionFields);

export type IntentVerdict = Verdict<PanelIntent>;

/** One rule per command: the compiler rejects a command without one. */
type IntentRuleTable = { readonly [C in IntentCommand]: IntentRule<C> };

const INTENT_RULES: IntentRuleTable = {
  "welcome/click": welcomeClick,
  "welcome/change-folder": welcomeChangeFolder,
  "welcome/launcher-cancel": welcomeLauncherCancel,
  "consent/accept": consentAnswer,
  "consent/decline": consentAnswer,
  "chat/send": chatSend,
  "chat/cancel-turn": chatCancelTurnOrStop,
  "chat/stop": chatCancelTurnOrStop,
  "chat/dismiss-health": chatDismissHealth,
  "chat/queue-remove": chatQueueEdit,
  "chat/queue-clear": chatQueueEdit,
  "chat/queue-resume": chatQueueEdit,
  "chat/queue-update": chatQueueUpdate,
  "chat/queue-send": chatQueueEdit,
  "chat/queue-show": chatQueueEdit,
  "chat/prompts": chatQueueEdit,
  "chat/list-files": chatListFiles,
  "chat/saved-prompts": chatQueueEdit,
  "chat/saved-prompt-set": chatSavedPromptSet,
  "chat/saved-prompt-remove": chatSavedPromptRemove,
  "chat/cancel-load": chatCancelLoad,
  "chat/replacement-dismiss": chatReplacementDismiss,
  "chat/reconnect": chatReconnect,
  "chat/fork": chatFork,
  "chat/rewind": chatRewind,
  "chat/close-stop": chatCloseChoice,
  "chat/close-keep": chatCloseChoice,
  "chat/draft": chatDraft,
  "chat/attach": chatAttach,
  "chat/save-markdown": chatAttach,
  "chat/new-chat": chatAttach,
  "chat/edit-message": chatDraft,
  "chat/attach-paste-image": chatAttachPasteImage,
  "chat/attach-paste-uri": chatAttachPasteUri,
  "chat/attach-client-file": chatAttachClientFile,
  "chat/attach-remove": chatAttachRemove,
  "chat/anchor": chatAnchor,
  "chat/auth-pick": chatAuthPick,
  "chat/auth-return": chatAuthReturn,
  "chat/auth-sign-in": chatAccount,
  "chat/auth-sign-out": chatAccount,
  "chat/auth-cancel": chatAuthCancel,
  "chat/permission-answer": chatPermissionAnswer,
  "chat/elicitation-answer": chatElicitationAnswer,
  "chat/auto-approve-toggle": chatAutoApproveToggle,
  "tool/open-location": toolOpenLocation,
  "tool/review-diff": toolReviewDiff,
  "tool/copy-raw": toolCopyRaw,
  "tool/cancel-item": toolCancelItem,
  "chat/url-open": chatUrlOpen,
  "chat/option-select": chatOptionSelect,
  "chat/option-favorite": chatOptionFavorite,
  "chat/popup-state": chatPopupState,
  "chat/open-inactivity-settings": chatOpenInactivitySettings,
  "recovery/retry": recoveryRetry,
  "recovery/new-session": recoveryNewSession,
  "recovery/new-session-confirm": recoveryNewSessionChoice,
  "recovery/new-session-cancel": recoveryNewSessionChoice,
  "recovery/restart-request": recoveryRestartRequest,
  "recovery/restart-confirm": recoveryRestartChoice,
  "recovery/restart-cancel": recoveryRestartChoice,
  "ui/composer-height": uiComposerHeight,
  "ui/display-mode": uiDisplayMode,
  "child/cancel-work": childCancelWork,
  "child/select": childSelect,
  "webview/ready": webviewReady,
  "message/dismiss": messageDismiss,
  "message/action": messageAction,
  "directed/open": directedOpen,
  "agent-form/submit-argv": agentFormSubmitArgv,
  "agent-form/override-accept": agentFormOverrideAccept,
  "agent-form/back": agentFormBack,
  "welcome/add-agent": welcomeAddAgent,
  "welcome/remove-confirm": welcomeRemoveChoice,
  "welcome/remove-cancel": welcomeRemoveChoice,
};

/** Inbound intents — the exhaustive allow-list, derived from the rule table's keys. */
export const ALLOWED_COMMANDS: ReadonlySet<string> = new Set<string>(Object.keys(INTENT_RULES));

function isIntentCommand(command: string): command is IntentCommand {
  return ALLOWED_COMMANDS.has(command);
}

function applyRule<C extends IntentCommand>(
  command: C,
  raw: Record<string, unknown>,
  state: PanelHostState,
  childTarget: ChildTarget | undefined,
  ownsAnswerCard: (card: { childId?: string }) => boolean,
): IntentVerdict {
  const rule: IntentRule<C> = INTENT_RULES[command];
  return rule(raw, state, { command, childTarget, ownsAnswerCard });
}

/** Validate an inbound webview message against the host's explicit state. */
export function validatePanelIntent(raw: unknown, state: PanelHostState): IntentVerdict {
  if (!isPlainObject(raw)) return reject("malformed payload");
  const command = raw.command;
  if (typeof command !== "string") return reject("non-string command");
  if (!isIntentCommand(command)) return reject("unknown command");
  // Target-kind awareness — an intent naming a child
  // is checked against the restricted allowlist BEFORE any per-command state
  // check, mutation, or aggregate dispatch; rejected intents send no protocol
  // frame and never become a root prompt/draft/queue mutation.
  const childTarget = childTargetOf(raw);
  if (childTarget !== undefined && !isChildPermittedOperation(command)) {
    return reject("child-targeted intent names a restricted operation");
  }
  // One strict-key check for every command, before any state gate.
  const unexpected = strictUnknownKeyReason(raw, PANEL_ALLOWED_KEYS[command] ?? []);
  if (unexpected !== undefined) return reject(unexpected);
  // Review fix: an answer intent must match the card's frozen owner
  // exactly — child-targeted answers only reach child-owned cards of the
  // SAME childId, and a child-owned card is answerable only child-targeted
  // (the interactionId alone never authorizes a cross-owner answer).
  const ownsAnswerCard = (card: { childId?: string }): boolean =>
    childTarget === undefined ? card.childId === undefined : card.childId === childTarget.childId;
  return applyRule(command, raw, state, childTarget, ownsAnswerCard);
}

// --- app/reset-all (web app only) ------------------------------------
//
// A connection-level intent outside the panel surface: it names no chat and
// no project, so it is validated here (shape only) and the SERVER then
// re-checks the phrase with the shared exact-match function. The browser
// check is UX; the server is the guard.


export type AppResetAllIntent = { command: typeof APP_RESET_ALL_COMMAND; phrase: string };

export function validateAppResetIntent(raw: unknown): Verdict<AppResetAllIntent> {
  if (!isPlainObject(raw)) return rejectVerdict("malformed payload");
  if (raw.command !== APP_RESET_ALL_COMMAND) return rejectVerdict("unknown command");
  const unexpected = strictUnknownKeyReason(raw, ["phrase"]);
  if (unexpected !== undefined) return rejectVerdict(unexpected);
  if (typeof raw.phrase !== "string") return rejectVerdict("non-string phrase");
  return { accepted: true, intent: { command: APP_RESET_ALL_COMMAND, phrase: raw.phrase } };
}
