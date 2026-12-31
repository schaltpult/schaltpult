// The panel's public port types and the handler state records the panel*
// modules share. Extracted from panel.ts and the handler modules so the
// children no longer import their contract from the parent they were cut from.

import type { PromptHistory } from "../chat/promptHistory.js";
import type { ChatService, OpenSessionOutcome, SessionRef } from "../application/chatService.js";
import type { CatalogEntry } from "../discovery/catalog.js";
import type { ChatRegistry } from "../chat/chatRegistry.js";
import type { AuthController } from "../connection/authController.js";
import type { ConsentStore } from "../discovery/consent.js";
import type { HistoryRecorder } from "../chat/historyStore.js";
import type { SavedPrompts } from "../chat/savedPrompts.js";
import type { PermissionRuleDraft } from "../chat/permissionRules.js";
import type { ModelFavoriteSetResult } from "../chat/modelFavorites.js";
import type { AgentLiteralFormValues } from "../discovery/agentConfig.js";
import type { Telemetry } from "../util/telemetry.js";
import type { Log } from "../util/log.js";
import type { SlashCommandView, SessionOptionsView } from "../domain/acpProjection.js";
import type { RemovalHandle } from "./agentManagementController.js";
import type { ActivationOrigin } from "../agentOverview/coordinator.js";
import type { DisplayDefaults } from "../wire/displayModes.js";
import type { DisplayModeKind, VisibilityMode } from "../wire/visibilityMode.js";
import type { OverviewSnapshot } from "../agentOverview/contract.js";
import type { OverviewProviderDeps } from "../agentOverview/provider.js";
import type { ChatLocation, ChatLocationController } from "./chatLocation.js";
import type { WebviewStateClearResult } from "../wire/resetState.js";
import type { MessageCenter } from "../messages/messageCenter.js";
import type { Failure } from "../messages/failure.js";
import type { ConfirmPort, NativeMessagePort } from "./nativeMessages.js";
import type { PanelNoticePort } from "./panelNotices.js";
import type { AttentionController } from "../host/attentionController.js";
import type { FlowTransition, PanelFlowState } from "../wire/panelState.js";
import type { HostMessage } from "../wire/protocol.js";
import type { PanelViewName } from "../wire/intentValidator.js";

/** The view target currently displayed (root chat, child, or none). */
export type DisplayedTarget =
  | { chatId: string; childId: string; kind: "child" }
  | { chatId: string; kind: "root" }
  | undefined;

export type PanelDeps = {
  registry: ChatRegistry;
  /** `schaltpult.defaultChatLocation`: where the chat opens in workspaces with
   * no remembered location. Absent means the sidebar. */
  defaultChatLocation?: ChatLocation;
  /** The application service owning start/open/submit/close
   * operations and the aggregate application effects. The panel attaches
   * its presentation seams at construction and presents outcomes. */
  chatService: Omit<ChatService, "attach">;
  facts: import("../application/projectFacts.js").ProjectFacts;
  /** Current effective catalog, already name-sorted. */
  catalog(): CatalogEntry[];
  consent: ConsentStore;
  /** `schaltpult.turnInProgress` context key maintainer; called on every transition. */
  setTurnInProgress(on: boolean): void;
  /** `schaltpult.popupOpen` context-key maintainer — belt 2 of
   * the Escape ladder; the renderer's consumption stays the primary gate. */
  setPopupOpen?(on: boolean): void;
  /** `schaltpult.chatFocused` context-key maintainer — Escape cancels the turn only
   * while the chat webview holds keyboard focus. */
  setChatFocused?(on: boolean): void;
  /** `schaltpult.loadOverlay` context-key maintainer —
   * Escape over the load overlay cancels the load, never the turn. */
  setLoadOverlay?(on: boolean): void;
  /** Auth engine — auth card intents route here. */
  auth?: AuthController;
  /** Reveal the chat panel via the existing host command
   * path (Return to chat from an interactive terminal sign-in). */
  revealPanel?(): void;
  /** Open the host settings UI at the inactivity warning setting. */
  openInactivitySettings?(): void;
  /** Literal-array write adapter (extension.ts) — the exact ordered argv,
   * no tokenization; the repository consumes the agent definition shape directly. */
  saveAgentLiteral?(
    values: AgentLiteralFormValues,
    opts?: { deleteOldKey?: string },
  ): Promise<{ target: "folder" | "workspace" | "user" } | { error: string }>;
  /** Removal adapter (extension.ts): plan now, write only after the
   * confirmed teardown. `apply` is the post-teardown settings write. */
  removeAgent?(name: string): Promise<RemovalHandle>;
  /** Confirmations (4G): the one native confirm port, also used for a hidden panel. */
  confirm: ConfirmPort;
  /** Panel-flow events (message sent, agent added/removed). */
  telemetry?: Telemetry;
  /** Permission-card location opener (default: vscode editor reveal). */
  openLocation?(path: string, line?: number, agentReportedPath?: string): Promise<void>;
  /** Home for "~"-prefixed agent paths (default: none — those paths fail). */
  homeDir?(): string | undefined;
  /** Host fs probe so a nonexistent resolved path fails loudly host-side. */
  pathExists?(resolvedPath: string): boolean;
  /** Native read-only diff from captured text (acp-diff:). */
  openDiff?(title: string, oldText: string | null, newText: string): Promise<void>;
  /** Host-side clipboard for raw-detail Copy buttons. */
  copyText?(text: string): Promise<void>;
  /** URL-card opener; only true authorizes acceptance. */
  openExternal?(url: string): Promise<boolean | void>;
  /** Session-metadata recorder — session/new, first prompt,
   * custom title, session title, activity. Optional: absent = no persistence. */
  history?: HistoryRecorder;
  /** Sent prompts of this workspace; absent = nothing to search. */
  promptHistory?: Pick<PromptHistory, "list" | "enabled">;
  /** Most-recently-used agent name for the given cwd (host-computed
   * from the local history store; welcome-launcher default only). */
  recentAgent?(cwd: string | undefined): string | undefined;
  /** Native folder picker for the unified launcher's
   * Change folder… action. Absent = the action is inert (logged). */
  pickFolder?(): Promise<string | undefined>;
  /** Ask where to save a text, and save it. */
  saveFile?(name: string, text: string): Promise<void>;
  /** Open a message in an editor tab; saving it comes back as `setMessage`. */
  editMessage?(chatId: string, name: string, text: string): Promise<void>;
  /** Per-agent options-cache read — pre-fills provisional
   * chats' pickers exactly as if the values had arrived (validated on establishment). */
  cachedOptions?(agentName: string): SessionOptionsView | undefined;
  /** Per-agent commands-cache read — seeds '/' completion
   * in provisional chats before the first live advertisement. */
  cachedCommands?(agentName: string): SlashCommandView[] | undefined;
  /** The prompts kept under a name, for all workspaces. */
  savedPrompts?: SavedPrompts;
  /** Save the "always allow" rule the user confirmed on a permission card. */
  savePermissionRule?(draft: PermissionRuleDraft): Promise<{ problem?: string }>;
  /** Agent-scoped model favorites store (host-authoritative; the host
   * resolves agentName from the registry, never the payload). */
  modelFavorites?: {
    get(agentName: string, configId: string): readonly string[];
    forAgent(agentName: string): Record<string, readonly string[]>;
    set(agentName: string, configId: string, value: string, favorite: boolean): Promise<ModelFavoriteSetResult>;
  };
  /** The installed public notification API adapter (composition root
   * wires vscode.window.showInformationMessage). Absent = the
   * notification surface is unavailable; requests are retained while Chat
   * access remains, and only a no-surface state may cancel them. */
  showAttentionNotification?(
    message: string,
    actions: readonly string[],
  ): Promise<string | undefined>;
  /** Can a Chat surface be reached or recreated at all? Default
   * available — the view provider is registered for the session lifetime, so
   * a missing view instance is recreation, not unreachability. */
  chatRecreatable?(chatId: string): "available" | "unavailable";
  /** 3B: the native-notification port (decision 1). A host message the user must act
   * on goes through it as well as to the bar. Absent = bar only. */
  nativeMessages?: NativeMessagePort;
  /** 3B: reveal the client log channel ("Details" on a message). Absent = inert. */
  showLog?(): void;
  /** The effective starting display modes — the user's last cycle, else the
   * schaltpult.response*Display setting, else `auto`. Absent = both start at `auto`. */
  displayDefaults?(): DisplayDefaults;
  /** Persist the user's latest cycle: one slot moves, the other keeps its choice.
   * Absent = nothing persists. */
  persistDisplayMode?(kind: DisplayModeKind, mode: VisibilityMode): void;
  log: Log;
};

/** What createPanel hands back to the composition root. */
export type PanelHandle = {
  /** The host MessageCenter (3A): producers raise and clear through it; the panel
   * posts its frames to the webview and keeps the user's dismissals in workspaceState. */
  messages: MessageCenter;
  /** Run one button of a live host message (a native notification's button takes the same path). */
  runMessageAction(key: string, actionId: string): boolean;
  /** 4G: a palette/tree command sentence — the bar while the panel is open, otherwise a native
   * info/error notification with the same catalog copy. */
  notify: PanelNoticePort["notify"];
  /** 4G: a typed command failure, logged and surfaced like `notify`. */
  reportFailure(failure: Failure): void;
  /** Write one numbered error line (the full redacted text) to the client log; returns the number a
   * message carries as its `diagnosticRef`. "Details" reveals the log where that line is. */
  diagnoseMessage(outcome: string, detail: string): number;
  /** Await every durable dismissal write (deactivate). */
  flushMessageDismissals(): Promise<void>;
  /** Reset-all: one-way latch on the dismissal store's writes. */
  latchMessageDismissals(): void;
  /** Reset-all: ask the chat webview to clear its persisted state (setState(undefined)) and
   * wait for its acknowledgement, bounded by `timeoutMs`. Never throws. */
  clearWebviewState(timeoutMs: number): Promise<WebviewStateClearResult>;
  /** Sidebar view <-> editor tab: the one chat surface's location. */
  location: ChatLocationController;
  /** The overview view's host port — the coordinator's snapshot
   * stream plus open-chat membership for the §11.4 validator gate. The
   * overview provider consumes this; it holds no ownership of its own. */
  overview: {
    subscribe(callback: (snapshot: OverviewSnapshot) => void): () => void;
    snapshot(): OverviewSnapshot;
    openChatIds(): readonly string[];
    /** Chats with a live host Restart offer (validator bridge fact). */
    restartOfferedChatIds(): readonly string[];
    /** Announced child ids per open root (child-intent gate fact). */
    childIdsByChat(): Record<string, readonly string[]>;
    /** Validated child intents (coordinator routes all three). */
    activateChild(chatId: string, childId: string): number | false;
    toggleExpand(chatId: string, childId: string): boolean;
    /** Idle-group disclosure toggle (live-group validated). */
    toggleIdleGroup(chatId: string, groupId: string): boolean;
    cancelChildWork(chatId: string, childId: string): boolean;
  };
  /** The overview provider's panel-supplied port — every panel-owned
   * dependency except the extension-only reveal wrappers, activation and
   * window bindings. Built once here so extension.ts spreads it. */
  overviewPort: Pick<OverviewProviderDeps, "subscribe" | "snapshot" | "openChatIds" | "restartOfferedChatIds" | "childIdsByChat" | "actions"> & {
    childIntents: NonNullable<OverviewProviderDeps["childIntents"]>;
  };
  /** AuthController onFlowChange sink — posts the card when the chat is shown. */
  onAuthFlowChange(chatId: string): void;
  /** A display setting changed: re-seed the open views with the resolved defaults. */
  onDisplayDefaultsChanged(): void;
  /** The busy-send default changed: re-push the Send now default facts. */
  onBusySendModeChanged(): void;
  /** Re-read catalog and push it to the webview (config change). */
  onAgentsConfigChanged(): void;
  /** Reveal the panel onto the add-agent form view. */
  showAddForm(): void;
  /** Reveal the form pre-filled from the named agent's agent definition. */
  editAgent(name: string): void;
  /** Run the removal flow for one agent (confirm, then teardown). */
  requestRemoveAgent(name: string): Promise<void>;
  /** Core six palette commands — chat-scoped, explicit chatIds. */
  commands: PanelCommands;
  /** The relocated card/view-title actions — the
   * overview provider and extension.ts route validated §11.4 intents here;
   * every destructive path revalidates through the same close guard the
   * palette uses. */
  overviewActions: {
    /** §10.1 unified launcher, prefilled from the named card or the current
     * conversation. One behavior behind every New entry point. */
    start(fromChatId?: string): void;
    /** §5.4 attention-ranked Quick Pick (same surface as Schaltpult: Switch Chat). */
    find(): Promise<void>;
    /** §8.2 next Needs-input/Sign-in-required conversation. */
    nextInput(): void;
    /** §10.2 rename — the same shared title write as chat/rename. */
    rename(chatId: string, title: string): void;
    pin(chatId: string, pinned: boolean): void;
    markUnread(chatId: string): void;
    markAllRead(): void;
    /** §10.3 cancel the NAMED chat's turn without selecting it. */
    cancelTurn(chatId: string): void;
    /** Arm the shared Restart confirmation for the NAMED chat
     * and reveal its real confirmation surface (deliberate user action). */
    restartRequest(chatId: string): void;
    /** §10.3/§10.4 stop-and-close request — the SAME guard as the palette. */
    closeRequest(chatId: string): void;
    closeConfirm(chatId: string): void;
    closeCancel(chatId: string): void;
  };
  /** The single activation entry — every selection
   * route (overview card, Agents open-session row, palette switch) funnels
   * through the coordinator's activate; no route selects a conversation on
   * its own. No-op for an unknown/closed chat. */
  activateChat(chatId: string, origin: ActivationOrigin): void;
  /** Is this chat on screen right now? */
  isDisplayed(chatId: string): boolean;
  /** Replace the text in a chat's message box; false when the chat is closed. */
  setMessage(chatId: string, text: string): boolean;
  /** The directory of the displayed chat. */
  chatDirectory(): string | undefined;
  /** Add a text to the end of the displayed chat's message; false when that chat or the room for it is gone, which the user hears. */
  addToMessage(part: string): boolean;
  /** The Agents tree's "Grant access…" leaf — route to the
   * existing inline consent card for that agent (full local-code warning).
   * Declining cancels only the tree lookup; granting flows through the
   * normal chat start (whose initialize refreshes the tree). */
  requestConsent(agentName: string): void;
  /** The Agents tree's reopen path. Resolves the
   * (agentName, cwd, sessionId) open/in-flight reservation first;
   * "none" is visibly non-openable (info message, no spawn). */
  openExistingSession(ref: {
    agentName: string;
    cwd: string;
    sessionId: string;
    label?: string;
    via: "load" | "resume" | "none";
  }): Promise<void>;
  /** Present an application open outcome invoked outside the
   * panel (Agents tree calls the service directly). */
  presentOpenSessionOutcome(outcome: OpenSessionOutcome, ref?: {
    agentName: string;
    cwd: string;
    sessionId: string;
    label?: string;
    via: "load" | "resume" | "none";
  }): void;
};

export type PanelCommands = {
  /** Open the welcome flow without closing running chats. */
  connectToAgent(): void;
  /** Focused chat's agent + cwd; welcome fallback without one. */
  newConversation(): Promise<void>;
  /** Searchable quick pick of open chats (agent/cwd/state). */
  switchChat(): Promise<void>;
  /** Cancel the focused chat's turn (Escape via schaltpult.turnInProgress). */
  cancelCurrentTurn(): Promise<void>;
  /** Explicit-chatId close after a pick (cancel + teardown). */
  stopChat(): Promise<void>;
  /** Palette setters routing into the same per-category
   * pickers as the in-pane options panel. */
  setAgentMode(): Promise<void>;
  setAgentModel(): Promise<void>;
};

/** Continue with another agent: the text waits here while the new chat starts or consent is asked. */
export type ContinueContinuation = {
  kind: "continue";
  cwdDir: string | undefined;
  sourceChatId: string;
  text: string;
  cut: boolean;
};

/** What a granted consent resumes: a new chat, a session reopen, a same-chat reconnect, or Continue with another agent. */
export type ConsentContinuation =
  | { kind: "start"; cwdDir: string | undefined }
  | { kind: "reopen"; ref: SessionRef }
  | { kind: "reconnect"; coveredChatId: string; answer(granted: boolean): void }
  | ContinueContinuation;

/** The launcher/consent slots of the welcome flow. */
export type LaunchState = {
  /** The agent definition the user last clicked (survives consent). */
  pendingEntry: CatalogEntry | undefined;
  /** What consent resumes (cwd, session ref or reconnect) once granted. */
  pendingContinuation: ConsentContinuation | undefined;
  /** The open unified launcher's prefill (undefined = plain welcome). */
  launcher:
    | { agentName: string | null; cwdDir: string | null; returnChatId: string | null }
    | undefined;
};

/** Chat with an armed new-session confirmation (consumed once). */
export type RecoveryState = {
  pendingNewSessionChatId: string | undefined;
  /** The restart port posted recovery.restart-failed for this activation. */
  restartRefusalPosted: boolean;
};

/** The renderer-facing slots the ui and webview families share with createPanel: the host-mirrored
 * composer height (survives WebviewView disposal; the sentinel tells "never set" from "set to
 * exactly 120" for the belt-2 adopt) and the one-shot reveal armed by a genuine hide/teardown and
 * consumed by the next document's `webview/ready`. */
export type PanelUiState = {
  composerHeight: number;
  composerHeightSet: boolean;
  revealPending: boolean;
};

/** The live panel host surface every collaborator reads from. Built once in
 * createPanel as closures over its state — a collaborator never keeps a stale
 * copy of the flow, attention controller or composer height. */
export type PanelHost = {
  readonly deps: PanelDeps;
  /** The explicit visible flow record (reassigned on every applied transition). */
  flow(): PanelFlowState;
  attention(): AttentionController;
  /** Host-mirrored composer height. */
  composerHeight(): number;
  post(frame: HostMessage): void;
  applyFlow(transition: FlowTransition, expectEpoch?: number): boolean;
  ui(): { view: PanelViewName; chatId: string };
  displayedTarget(): DisplayedTarget;
  showsChat(chatId: string): boolean;
  focusedChatId(): string;
  focusChat(chatId: string, origin?: ActivationOrigin): void;
  showWelcome(): void;
  refreshWelcome(): void;
};
