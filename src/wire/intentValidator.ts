// Host-owned pure intent authorization: the inbound
// allow-list and the exhaustive per-command predicates. Browser-safe DTOs stay
// in protocol.ts; this module owns WHO may act, validated before any effect.

import type { AgentLiteralFormValues } from "../discovery/agentConfig.js";
import type { SessionOptionsView } from "../domain/acpProjection.js";
import type { Verdict } from "../protocol/intentVerdict.js";
import { childTargetOf, isChildPermittedOperation, type ChildTarget } from "../subagents/restrictedActions.js";
import type { AuthCardState, RecoveryGate, ToolItemGate } from "./protocol.js";
import { strictUnknownKeyReason } from "../protocol/strictIntentKeys.js";
import { isPlainObject } from "../util/guards.js";
import { PANEL_COMMAND_SPECS, type IntentCommand, type OwnedChatId, type PanelIntent, type PanelIntentFields, type ViewGate } from "./panelIntents.js";
export type { IntentCommand, PanelIntent, PanelIntentOf } from "./panelIntents.js";
import { welcomeClick, welcomeChangeFolder, welcomeLauncherCancel, welcomeRemoveChoice } from "./intentRules/welcome.js";
import { uiComposerHeight, uiDisplayMode, childCancelWork, childSelect, messageDismiss, messageAction, directedOpen } from "./intentRules/misc.js";
import { chatSend, chatCancelTurn, chatStop, chatDismissHealth, chatListFiles, chatLimitAuto, chatLimitContinue, chatQueuedItem, chatQueueClear, chatQueueUpdate, chatSavedPromptRemove, chatSavedPromptSet, chatCancelLoad, chatReconnect, chatFork, chatContinueWith, chatRewind, chatCloseChoice, chatDraft, chatAttachPasteImage, chatAttachPasteUri, chatAttachClientFile, chatAttachRemove, chatAnchor, chatAuthPick, chatAuthReturn, chatAuthCancel, chatPermissionAnswer, chatElicitationAnswer, chatPartialForm, chatAutoApproveToggle, chatUrlOpen, chatOptionSelect, chatOptionFavorite, chatPopupState } from "./intentRules/chat.js";
import { toolOpenLocation, toolReviewDiff, toolCopyRaw, toolCancelItem } from "./intentRules/tool.js";
import { recoveryRetry, recoveryNewSession, recoveryNewSessionChoice, recoveryRestartRequest, recoveryRestartChoice } from "./intentRules/recovery.js";
import { agentFormSubmitArgv, agentFormOverrideAccept } from "./intentRules/agentForm.js";
import { chatOnly, chatRefusal, noFields, reject, type IntentRule } from "./intentRules/shared.js";
import { APP_RESET_ALL_COMMAND } from "./resetPhrase.js";
export { APP_RESET_ALL_COMMAND };

// --- Inbound intent authorization -----------------------------------
//
// The allow-list is the FIRST gate, not the whole policy: a known
// command must additionally match the host's explicit view/ownership state
// before it may act. Pure and synchronous so the panel can validate before
// any mutation or await.

/** One settled permission card's gate: bounded id, display scope and location
 * count. Only `tool/open-location` reads this list; answer intents must match
 * `pendingInteractions` alone. */
type SettledPermissionGate = {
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
        state: AuthCardState;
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
export type PanelViewName = "welcome" | "consent" | "add-form" | "show-chat" | "show-child" | "transitioning";

type IntentVerdict = Verdict<PanelIntent>;

/** One rule per command: the compiler rejects a command without one. */
type IntentRuleTable = { readonly [C in IntentCommand]: IntentRule<C> };

const INTENT_RULES: IntentRuleTable = {
  "welcome/click": welcomeClick,
  "welcome/change-folder": welcomeChangeFolder,
  "welcome/launcher-cancel": welcomeLauncherCancel,
  "consent/accept": chatOnly,
  "consent/decline": chatOnly,
  "chat/send": chatSend,
  "chat/cancel-turn": chatCancelTurn,
  "chat/stop": chatStop,
  "chat/dismiss-health": chatDismissHealth,
  "chat/queue-remove": chatQueuedItem,
  "chat/queue-clear": chatQueueClear,
  "chat/queue-resume": chatOnly,
  "chat/queue-update": chatQueueUpdate,
  "chat/queue-send": chatQueuedItem,
  "chat/limit-continue": chatLimitContinue,
  "chat/limit-dismiss": chatOnly,
  "chat/limit-auto": chatLimitAuto,
  "chat/queue-show": chatQueuedItem,
  "chat/prompts": chatOnly,
  "chat/list-files": chatListFiles,
  "chat/saved-prompts": chatOnly,
  "chat/saved-prompt-set": chatSavedPromptSet,
  "chat/saved-prompt-remove": chatSavedPromptRemove,
  "chat/cancel-load": chatCancelLoad,
  "chat/reconnect": chatReconnect,
  "chat/fork": chatFork,
  "chat/rewind": chatRewind,
  "chat/close-stop": chatCloseChoice,
  "chat/close-keep": chatCloseChoice,
  "chat/draft": chatDraft,
  "chat/save-markdown": chatOnly,
  "chat/new-chat": chatOnly,
  "chat/continue-options": chatOnly,
  "chat/continue-with": chatContinueWith,
  "chat/edit-message": chatDraft,
  "chat/attach-paste-image": chatAttachPasteImage,
  "chat/attach-paste-uri": chatAttachPasteUri,
  "chat/attach-client-file": chatAttachClientFile,
  "chat/attach-remove": chatAttachRemove,
  "chat/anchor": chatAnchor,
  "chat/auth-pick": chatAuthPick,
  "chat/auth-return": chatAuthReturn,
  "chat/auth-sign-in": chatOnly,
  "chat/auth-sign-out": chatOnly,
  "chat/auth-cancel": chatAuthCancel,
  "chat/permission-answer": chatPermissionAnswer,
  "chat/elicitation-answer": chatElicitationAnswer,
  "chat/partial-form": chatPartialForm,
  "chat/auto-approve-toggle": chatAutoApproveToggle,
  "tool/open-location": toolOpenLocation,
  "tool/review-diff": toolReviewDiff,
  "tool/copy-raw": toolCopyRaw,
  "tool/cancel-item": toolCancelItem,
  "chat/url-open": chatUrlOpen,
  "chat/option-select": chatOptionSelect,
  "chat/option-favorite": chatOptionFavorite,
  "chat/popup-state": chatPopupState,
  "chat/open-inactivity-settings": chatOnly,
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
  "webview/ready": noFields,
  "message/dismiss": messageDismiss,
  "message/action": messageAction,
  "directed/open": directedOpen,
  "agent-form/submit-argv": agentFormSubmitArgv,
  "agent-form/override-accept": agentFormOverrideAccept,
  "agent-form/override-cancel": noFields,
  "agent-form/back": noFields,
  "welcome/add-agent": noFields,
  "welcome/remove-confirm": welcomeRemoveChoice,
  "welcome/remove-cancel": welcomeRemoveChoice,
};

/** Inbound intents — the exhaustive allow-list, derived from the command
 *  spec table (whose keys the rule table and the command list both satisfy). */
export const ALLOWED_COMMANDS: ReadonlySet<string> = new Set<string>(Object.keys(PANEL_COMMAND_SPECS));

function isIntentCommand(command: string): command is IntentCommand {
  return ALLOWED_COMMANDS.has(command);
}

/** Where the shown view may not send the command, the reason; else undefined. */
function viewRefusal(command: string, gate: ViewGate, state: PanelHostState, childTarget: ChildTarget | undefined): string | undefined {
  const { view } = state;
  switch (gate) {
    case "any":
      return undefined;
    case "chat":
      return view === "show-chat" ? undefined : `${command} outside the chat view`;
    case "surface":
      return view === "show-chat" || view === "show-child" ? undefined : `${command} outside the chat view`;
    case "answer":
      if (view === "show-chat") return undefined;
      if (view !== "show-child") return `${command} outside the chat view`;
      return childTarget === undefined ? `${command} from the child view requires a childId` : undefined;
    default:
      return view === gate ? undefined : `${command} outside the ${gate} view`;
  }
}

function applyRule<C extends IntentCommand>(
  command: C,
  raw: Record<string, unknown>,
  state: PanelHostState,
  childTarget: ChildTarget | undefined,
): IntentVerdict {
  const spec = PANEL_COMMAND_SPECS[command];
  // One strict-key check for every command, before any state gate.
  const refusal = strictUnknownKeyReason(raw, spec.keys)
    ?? viewRefusal(command, spec.view, state, childTarget)
    ?? (spec.ownsChat ? chatRefusal(raw, state.chatId) : undefined);
  if (refusal !== undefined) return reject(refusal);
  const rule: IntentRule<C> = INTENT_RULES[command];
  const verdict = rule(raw, state, {
    command,
    // The spec decides both the check above and this type.
    chatId: (spec.ownsChat ? state.chatId : undefined) as OwnedChatId<C>,
    childTarget,
    // An answer must match the card's owner exactly: a child's card is only
    // answered in that child's name, and the card's id alone allows nothing.
    ownsAnswerCard: (card) =>
      childTarget === undefined ? card.childId === undefined : card.childId === childTarget.childId,
  });
  if (!verdict.accepted) return verdict;
  const intent: { command: C } & PanelIntentFields[C] = { command, ...verdict.intent };
  return { accepted: true, intent: intent as PanelIntent };
}

/** Validate an inbound webview message against the host's explicit state. */
export function validatePanelIntent(raw: unknown, state: PanelHostState): IntentVerdict {
  if (!isPlainObject(raw)) return reject("malformed payload");
  const command = raw.command;
  if (typeof command !== "string") return reject("non-string command");
  if (!isIntentCommand(command)) return reject("unknown command");
  // A command that names a child must be one a child allows, before anything else is looked at.
  const childTarget = childTargetOf(raw);
  if (childTarget !== undefined && !isChildPermittedOperation(command)) {
    return reject("child-targeted intent names a restricted operation");
  }
  return applyRule(command, raw, state, childTarget);
}

// --- app/reset-all (web app only) ------------------------------------
//
// A connection-level intent outside the panel surface: it names no chat and
// no project, so it is validated here (shape only) and the SERVER then
// re-checks the phrase with the shared exact-match function. The browser
// check is UX; the server is the guard.

type AppResetAllIntent = { command: typeof APP_RESET_ALL_COMMAND; phrase: string };

export function validateAppResetIntent(raw: unknown): Verdict<AppResetAllIntent> {
  if (!isPlainObject(raw)) return reject("malformed payload");
  if (raw.command !== APP_RESET_ALL_COMMAND) return reject("unknown command");
  const unexpected = strictUnknownKeyReason(raw, ["phrase"]);
  if (unexpected !== undefined) return reject(unexpected);
  if (typeof raw.phrase !== "string") return reject("non-string phrase");
  return { accepted: true, intent: { command: APP_RESET_ALL_COMMAND, phrase: raw.phrase } };
}
