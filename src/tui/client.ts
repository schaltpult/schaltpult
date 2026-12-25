// One terminal client: the shared connection core with a chat feed instead of a
// DOM. It is one server "tab" for one project; choosing another project ends it
// and starts the next.

import type { CardSummary, OverviewSnapshot } from "../agentOverview/contract.js";
import type { ChatDisplay } from "../client/ackGate.js";
import { createChatFeed, type ChatFeed } from "../client/chatFeed.js";
import { clearPendingPicks } from "../client/chatModel.js";
import type { TranscriptChange } from "../client/transcript.js";
import { childKey, createChildFrameClassifier } from "../client/childFrames.js";
import { createCommandBridge } from "../client/commandBridge.js";
import { createConnection, createConnectionRecord } from "../client/connection.js";
import { createHostMessageFeed } from "../client/hostMessages.js";
import { createLocalStatus, LOCAL_KEYS } from "../client/localMessages.js";
import { createNavigation } from "../client/navigation.js";
import type { ClientTimers, KeyValueStore } from "../client/ports.js";
import { noteAnswerAuthority, type PendingAuthority } from "../client/answerAuthority.js";
import { framesOf } from "../client/frameHandler.js";
import { missingAgentDefinitionSentence } from "../messages/missingAgentDefinition.js";
import { createReadAcks } from "../client/readAcks.js";
import { createReceiptsFeature, type RejectedRow } from "../client/receipts.js";
import type { ConnectionState } from "../client/reconnect.js";
import { createAgentProjects, type AgentProjects, type AgentsMemory } from "../client/agentProjects.js";
import { createProjectBranch } from "../client/projectBranch.js";
import { createProjectFeed, type ProjectFeedState } from "../client/projectFeed.js";
import type { SwitchTarget } from "../client/switchTarget.js";
import { createLocalDraft, createRevisionTracker } from "../client/resumeInstall.js";
import { createRevisionHandoff } from "../client/revisionHandoff.js";
import { createTabLifecycleFeature } from "../client/tabLifecycle.js";
import { createViewPresentationFeature } from "../client/viewPresentation.js";
import type { ViewSessionState } from "../client/viewSessionState.js";
import type { UserMessage } from "../messages/model.js";
import type { AgentsSnapshot } from "../agentsView/contract.js";
import type { FilesEntryView } from "../files/contract.js";
import { refusalSentence } from "../files/refusalCopy.js";
import { APP_RESET_ALL_COMMAND } from "../wire/resetPhrase.js";
import type { HostMessage } from "../wire/protocol.js";
import { createEmitter } from "../util/emitter.js";
import { randomUUID } from "node:crypto";
import { fieldsOf } from "../util/guards.js";
import { isAllowedUrl } from "../util/safeUrl.js";
import type { PromptHistoryMode } from "../domain/promptHistoryMode.js";
import { messageText } from "../messages/catalog.js";
import { createFailedWork, type FailedWork } from "./failedWork.js";
import type { ServerLink } from "./nodePorts.js";
import type { EarlierPrompts } from "./promptList.js";
import type { SavedPromptsRequest } from "../chat/savedPrompts.js";
import type { PermissionRulesAnswer, SavedPromptsAnswer } from "../wire/protocol.js";
import { createUnreadLine } from "./unreadLine.js";
import { createAgentDefinitions, type AgentDefinitions } from "./agentDefinitions.js";
import { OFFLINE_COMMAND_NOTICE } from "./offlineNotice.js";

export type Project = { projectId: string; canonicalDir: string };

export type TuiClientOptions = {
  /** The Agents pane as the client before this one left it. */
  readonly agentsMemory: AgentsMemory;
  /** Kept while the program runs: it names what the server holds for this
   * client in each project. */
  storage: KeyValueStore;
  link: ServerLink;
  project: Project;
  /** Show this chat of the project first, not the last one. */
  target?: SwitchTarget;
  timers: ClientTimers;
  /** Something the screen shows changed. */
  changed(change: TranscriptChange): void;
  /** A saved session of another project was opened there. */
  openedElsewhere(target: SwitchTarget): void;
  /** The server no longer accepts this session. */
  signedOut(): void;
  /** Can the user see the chat right now? */
  chatVisible(): boolean;
  /** Is the terminal in the background? */
  away(): boolean;
  composer: ComposerPort;
  /** An unsent text whose chat is gone. */
  keep(title: string, text: string): void;
  /** The server lost its settings and state and starts again. */
  serverReset(result: ResetResult): void;
  /** The chat could not be started; the host's reason. */
  launchFailed(reason: string, agentOutput: string): void;
  /** The outcome of something the user asked for. */
  tell(text: string): void;
  /** Open an address in the user's browser; undefined without a desktop. */
  openBrowser?(url: string): void;
};

/** The message box of the displayed chat. */
export type ComposerPort = {
  text(): string;
  /** The text this client holds for one chat, displayed or stored aside. */
  textOf?(chatId: string): string;
  /** Take the stored text of a chat that is not displayed. */
  takeStored?(chatId: string): string;
  focus(): void;
  /** Every frame, after the chat facts took it. */
  onFrame(frame: HostMessage): void;
  /** Keep a text the user can bring back with Up. */
  remember(text: string): void;
  chatClosed(): void;
};

export type ResetResult = { readonly runtime: string | undefined; readonly failures: readonly { path: string; reason: string }[] };
export type ProjectFile = { readonly text: string } | { readonly refused: string };

export type StopDecision = { readonly chatId: string; readonly consequences: readonly string[] };

const MISSING_AGENT_HINT = "Add it under Agent definitions in the menu.";

export type TuiClient = {
  readonly feed: ChatFeed;
  readonly project: Project;
  start(): void;
  connection(): ConnectionState;
  /** Whether a request can go out, also before the server showed anything. */
  usable(): boolean;
  overview(): OverviewSnapshot | undefined;
  /** The chats of all projects, as the server last told. */
  projects(): ProjectFeedState;
  cards(): readonly CardSummary[];
  messages(): readonly UserMessage[];
  /** What the chat region shows when there is no chat; the server's sentence. */
  emptyText(): string | undefined;
  /** False when the connection could not carry the activation. */
  openChat(chatId: string): boolean;
  /** Send a command about the displayed chat. */
  command(command: string, extra?: Readonly<Record<string, unknown>>): boolean;
  /** Start a chat; the server answers with a consent question or the chat. */
  startChat(agentKey: string): void;
  starting(): boolean;
  listFiles(path: string): Promise<readonly FilesEntryView[]>;
  readFile(path: string): Promise<ProjectFile>;
  /** What the user sent in this project; undefined without an open chat. */
  earlierPrompts(): Promise<EarlierPrompts | undefined>;
  /** Read or change the saved prompts; undefined when the connection is lost. */
  savedPrompts(request: SavedPromptsRequest): Promise<SavedPromptsAnswer | undefined>;
  readonly agentDefinitions: AgentDefinitions;
  /** Read this project's "always allow" rules, or remove one; undefined when the connection is lost. */
  permissionRules(removeId?: string): Promise<PermissionRulesAnswer | undefined>;
  /** Let the server save sent or unsent messages, or remove the saved ones and stop. */
  saveMessages(setting: MessageSetting, on: boolean): void;
  /** Does the server save drafts and queues? False until it said so. */
  keepsUnsent(): boolean;
  /** The whole text of a waiting message; undefined when it is gone. */
  queuedText(id: string): Promise<string | undefined>;
  /** The first row that arrived while the user did not look. */
  unreadRow(): string | undefined;
  /** False when the connection could not carry the activation. */
  openChild(chatId: string, childId: string): boolean;
  /** Saved sessions of the project's agents, once the server listed them. */
  history(): AgentsSnapshot | undefined;
  /** The agents and saved sessions of the other projects. */
  readonly agentProjects: Pick<AgentProjects, "list" | "own" | "foldOwn" | "saved" | "setExpanded" | "send">;
  /** The git branch of the project, when it has one. */
  branch(): string | undefined;
  /** A command about the project or this connection, not the displayed chat. */
  projectCommand(command: string, extra?: Readonly<Record<string, unknown>>): boolean;
  dismiss(message: UserMessage): void;
  /** Draw again: something outside the frames changed. */
  refresh(): void;
  /** Ask for the reset of the whole server; false when it is not connected. */
  reset(phrase: string): boolean;
  /** Answer a link question. `self`: the user opened the shown address. */
  openLink(interactionId: string, how: "browser" | "self"): void;
  readonly canOpenBrowser: boolean;
  stopDecision(): StopDecision | undefined;
  answerStop(stop: boolean): void;
  /** Messages of this client that were refused after they were accepted. */
  unsent(): readonly RejectedRow[];
  restoreUnsent(row: RejectedRow): void;
  readonly failed: FailedWork;
  /** Messages of this chat whose delivery the server could not confirm. */
  uncertain(): number;
  /** The user pressed a key while looking at the chat. */
  interacted(): void;
  /** The server still had the drafts and places of this client here. */
  resumed(): boolean;
  /** Resolves when the server let go of this client, so that it can come back. */
  dispose(): Promise<void>;
};

export type MessageSetting = "promptHistory" | "keepUnsent";
/** Long enough for pi-tui to have written the frame that shows a revision. */
const PAINT_MS = 50;
/** Commands this client sends by itself; they never speak while offline. */
const SILENT_OFFLINE_COMMANDS: ReadonlySet<string> = new Set([
  "chat/draft", "chat/partial-form", "roots/ack", "chat/anchor", "child/viewport",
]);

export function createTuiClient(options: TuiClientOptions): TuiClient {
  const { link, project, timers } = options;
  const feed = createChatFeed();
  const { storage } = options;
  const connection = createConnectionRecord();
  const session: ViewSessionState = {
    selection: { kind: "present", projectId: project.projectId, canonicalDir: project.canonicalDir },
    currentChatId: undefined, currentChildId: undefined, restoring: false, awaitingNextInput: false,
  };
  let disposed = false;
  let mounted = false;
  let display: ChatDisplay = "loading";
  let emptyText: string | undefined;

  const noop = (): void => {};
  const changed = (change: TranscriptChange = { kind: "none" }): void => { if (!disposed) options.changed(change); };

  const bar = new Map<string, UserMessage>();
  const messages = {
    set: (message: UserMessage): void => { bar.set(message.key, message); changed(); },
    clear: (key: string): void => { if (bar.delete(key)) changed(); },
    entries: (): readonly UserMessage[] => [...bar.values()],
  };
  const hostMessages = createHostMessageFeed(messages, () => Date.now());
  const localStatus = createLocalStatus(messages);
  const localDraft = createLocalDraft();
  const navigation = createNavigation();
  const unread = createUnreadLine();
  const bridge = createEmitter<[unknown]>({ snapshot: false });
  bridge.on(raw => {
    const frame = raw as HostMessage;
    const change = feed.apply(frame);
    unread.onFrame(frame, options.away());
    options.composer.onFrame(frame);
    changed(change);
  });
  const pendingAuthority = new Map<string, PendingAuthority>();
  let starting = false;
  /** Still true when the chat was shown already: the agent can end after that. */
  let launchPending = false;
  let stopDecision: StopDecision | undefined;
  let unsent: readonly RejectedRow[] = [];
  let uncertain = 0;
  let restoreUnsent: (chatId: string, actionId: string) => void = noop;
  let linkOpener: "browser" | "self" = "self";

  const setDisplay = (next: ChatDisplay): void => { display = next; changed(); };
  function closeChat(): void {
    mounted = false;
    session.currentChatId = undefined;
    session.currentChildId = undefined;
    stopDecision = undefined;
    options.composer.chatClosed();
    changed(feed.close());
  }

  function startFailed(reason: string): void {
    starting = false;
    launchPending = false;
    // The chat goes away with its transcript, so its last lines are kept here.
    const output = feed.transcript.items().flatMap(item => item.type === "stderr" ? [item.text] : []).join("\n");
    options.launchFailed(reason, output);
    changed();
  }

  const receipts = createReceiptsFeature({
    messages, session, localStatus, sessionStorage: storage, bridge,
    createViews: onRestore => {
      restoreUnsent = onRestore;
      return {
        renderDelivery: count => { uncertain = count; changed(); },
        renderRejected: rows => { unsent = rows; changed(); },
        clearRestoring: noop,
      };
    },
    composer: {
      text: chatId => options.composer.textOf !== undefined
        ? options.composer.textOf(chatId)
        : feed.surface() === "chat" && session.currentChatId === chatId ? options.composer.text() : undefined,
      focusEnd: options.composer.focus,
    },
    showEnded: title => {
      const kept = options.composer.text();
      if (kept !== "") options.keep(title, kept);
      emptyText = `"${title}" has ended.`;
      return noop;
    },
    lastOverviewSnapshot: () => connection.lastOverviewSnapshot,
    setDisplay,
    setSelectionTitle: noop,
    requestRootActivation: openChat,
    disposeChatView: closeChat,
    forgetRevision: chatId => revisions.forget(chatId),
    postToHost: message => commands.postToHost(message),
    deliverLocal: message => commands.deliverLocal(message),
  });
  receipts.mount();

  const commands = createCommandBridge({
    shell: { drawerKey: () => undefined },
    localStatus, pendingAuthority, localDraft, bridge, sessionStorage: storage, session,
    browserActions: {
      openSafeLink: url => {
        if (!isAllowedUrl(url)) return "blocked";
        if (linkOpener === "browser") options.openBrowser?.(url);
        return "opened";
      },
    },
    socket: () => connection.socket,
    ownTabId: () => tab.ownTabId(),
    noteSend: receipts.noteSend,
    noteOwnAnswer: noop, openSettingsDrawer: noop, openLocation: noop, cycleDisplayMode: noop,
    refuseOfflineLauncherStart: () => startFailed(messageText("launch.connection-lost")),
    settingsRefusedOffline: noop,
  });

  const acks = createReadAcks({
    session,
    postToHost: commands.postToHost,
    measure: () => ({
      documentVisible: options.chatVisible(),
      display, drawerOpen: false, scrimOpen: false, visibleRatio: 1,
      chatId: session.currentChatId,
      ...(session.currentChildId === undefined ? {} : { childId: session.currentChildId }),
      connection: connectionState(),
    }),
    afterPaint: run => { timers.schedule(PAINT_MS, () => { if (disposed) return; acks.observe(); run(); }); },
  });

  let restoredDraft: { chatId: string; text: string } | undefined;
  function applyRestoredDraft(): void {
    if (restoredDraft === undefined || restoredDraft.chatId !== session.currentChatId || !mounted) return;
    const draft = restoredDraft;
    restoredDraft = undefined;
    bridge.emit({ t: "draft-recovered", ...draft, source: "restore" });
  }

  /** The server has bound this connection to the project. */
  let attached = false;
  const agentProjects = createAgentProjects({
    http: link.http, timers, openSocket: link.openSocket,
    openProjectId: () => project.projectId,
    changed: () => changed(),
    opened: options.openedElsewhere,
    memory: options.agentsMemory,
    isOwnReady: () => attached && connectionState() === "live",
    sendOwn: (command, extra) => { commands.postToHost({ command, ...extra }); },
  });
  const branch = createProjectBranch({
    http: link.http, timers, projectId: () => connectionState() === "live" ? project.projectId : undefined, changed: () => changed(),
  });
  const projectFeed = createProjectFeed(() => {
    const { groups } = projectFeed.state();
    options.agentsMemory.groups = groups;
    agentProjects.noteProjects((groups ?? []).map(group => group.projectId));
    changed();
  }, options.agentsMemory.groups);
  const tab = createTabLifecycleFeature({
    http: link.http, timers, sessionStorage: storage, localStatus, localDraft, session,
    bootFragment: () => "", clearBootFragment: noop,
    setConnection: state => {
      if (state !== "live") { attached = false; clearPendingPicks(feed.model); }
      else {
        agentProjects.ownReady();
        branch.refresh();
      }
      changed();
    },
    agentManagementOpen: () => false,
    // The project is chosen before this client exists; nothing is restored.
    bootProjectHint: project.projectId,
    ...(options.target === undefined ? {} : { switchTarget: options.target }),
    onAuthorized: (ws, features) => {
      projectFeed.connected(ws, features);
      agentProjects.connected(features);
      branch.refresh();
    },
    onAttached: () => { attached = true; agentProjects.ownReady(); },
    lastChatKey: "chat", lastProjectKey: "project",
    socket: () => connection.socket,
    reconnect: () => connection.reconnect,
    setReconnect: machine => { connection.reconnect = machine; },
    chatMounted: () => mounted,
    show,
    openSocket: () => client.openSocket(),
    setDisplay,
    clearStoredChat: noop, clearStoredProject: noop,
    postToHost: commands.postToHost,
    applyConnectionGating: noop, refreshQueueGating: noop, refreshFailedGating: noop, resetTransientUi: noop,
    clearProbeFailures: () => client.clearProbeFailures(),
    noteReceiptsConnectionState: receipts.onConnectionState,
    filesConnectionRestored: noop,
    showResumeEnded: receipts.showResumeEnded,
    forgetChat: noop, refreshDuplicateButtonState: noop,
    onCloneTicket: noop, onCloneResult: noop, onCloneExpired: noop, renderPendingStrip: noop,
    scheduleAckMeasure: () => acks.observe(),
    applySelectionState: noop, loadLauncherAgents: async () => {}, renderNoConversationSurface: noop,
    showRefusal: noop, applyConfigurationPreselect: noop, refreshConfiguration: async () => {},
    settingsOpen: () => false, requestSettingsRead: noop,
    noteDraft: (chatId, text) => { restoredDraft = { chatId, text }; },
    applyRestoredDraft,
  });

  const revisions = createRevisionTracker();
  const childFrames = createChildFrameClassifier();
  const revisionHandoff = createRevisionHandoff({ revisions, childFrames });
  const viewPresentation = createViewPresentationFeature({
    showChatSurface: noop,
    display: () => display,
    clearEndedSurfaces: () => { emptyText = undefined; },
    navigation,
    chatMount: { switchRoot: noop, ensure: () => { mounted = true; }, consumeFocusAfterSwitch: noop, applyRestoredDraft },
    ack: {
      beginPresentation: acks.beginPresentation,
      forgetDisplayedChild: () => {
        const { currentChatId: chatId, currentChildId: childId } = session;
        if (chatId === undefined || childId === undefined) return;
        childFrames.forget({ chatId, childId });
        revisionHandoff.forgetChildResync(childKey(chatId, childId));
      },
      scheduleMeasure: () => acks.observe(),
    },
    launcher: { setStarting: next => { starting = next; }, conversationPresented: noop, clearPendingPrompt: noop },
    stop: {
      resetForChat: noop,
      onChatPresented: chatId => {
        if (stopDecision !== undefined && stopDecision.chatId !== chatId) answerStop(false);
      },
    },
    failed: { onChatPresented: noop },
    projects: { renderRecents: noop },
    chatView: () => mounted ? feed : undefined,
    reconnect: () => connection.reconnect,
    session,
    rememberChat: noop, clearStoredChat: noop, welcome: noop,
    setDisplay,
    clearLoadingConversation: () => localStatus.clear(LOCAL_KEYS.loading),
    applyShellSelection: () => changed(),
  });

  // --- Stopping a chat -------------------------------------------------------

  function answerStop(stop: boolean): void {
    if (stopDecision === undefined) return;
    const { chatId } = stopDecision;
    stopDecision = undefined;
    commands.postToHost({ command: stop ? "chat/close-stop" : "chat/close-keep", chatId });
    changed();
  }

  type StopFrame = { t: string; chatId?: unknown; consequences?: unknown };
  const stopFrames = framesOf<StopFrame>("early", frame => {
    if (frame.t === "stop/decision") {
      if (typeof frame.chatId !== "string") return;
      const lines = Array.isArray(frame.consequences) ? frame.consequences.filter((line): line is string => typeof line === "string") : [];
      stopDecision = { chatId: frame.chatId, consequences: lines };
      changed();
      return;
    }
    const chatId = typeof frame.chatId === "string" && frame.chatId !== "" ? frame.chatId : session.currentChatId;
    const title = connection.lastOverviewSnapshot?.cards.find(card => card.chatId === chatId)?.title ?? "Stopped chat";
    if (chatId !== undefined && session.currentChatId !== undefined && chatId !== session.currentChatId) {
      // Another chat stopped while this one is displayed: keep its stored text.
      const stored = options.composer.takeStored?.(chatId) ?? "";
      if (stored !== "") options.keep(title, stored);
      receipts.endOwner(chatId);
      changed();
      return;
    }
    // The server also keeps the text, but this client has it already.
    const kept = options.composer.text();
    if (kept !== "") options.keep(title, kept);
    closeChat();
    emptyText = `This conversation was stopped.${kept === "" ? "" : " Its unsent text is kept: see Unsent texts in the menu."}`;
    setDisplay("stopped");
    localStatus.clear(LOCAL_KEYS.loading);
    receipts.endOwner(chatId);
    connection.reconnect?.installed();
  }, ["stop/decision", "stop/stopped", "stop/ended"]);

  // --- Files -----------------------------------------------------------------

  type FileFrame = Extract<HostMessage, { t: "files/listing" | "files/content" | "files/refused" }>;
  type FileRequest = { settle(frame: FileFrame | undefined): void; answer: Promise<FileFrame | undefined> };
  /** One request per kind and path in flight; an answer names its path. */
  const fileRequests = new Map<string, FileRequest>();
  const fileFrames = framesOf<FileFrame>("late", frame => {
    const request = frame.t === "files/refused" ? frame.request : frame.t === "files/listing" ? "list" : "read";
    for (const [key, wait] of fileRequests) {
      // A refusal without a path answers whatever was asked.
      if (frame.path === undefined ? !key.startsWith(`${request}:`) : key !== `${request}:${frame.path}`) continue;
      fileRequests.delete(key);
      wait.settle(frame);
    }
  }, ["files/listing", "files/content", "files/refused"]);

  function askFiles(request: "list" | "read", path: string): Promise<FileFrame | undefined> {
    const key = `${request}:${path}`;
    const waiting = fileRequests.get(key);
    if (waiting !== undefined) return waiting.answer;
    if (connectionState() !== "live") return Promise.resolve(undefined);
    let settle: FileRequest["settle"] = noop;
    const answer = new Promise<FileFrame | undefined>(resolve => { settle = resolve; });
    fileRequests.set(key, { settle, answer });
    commands.postToHost({ command: `files/${request}`, path });
    return answer;
  }

  async function listFiles(path: string): Promise<readonly FilesEntryView[]> {
    const frame = await askFiles("list", path);
    return frame?.t === "files/listing" ? frame.entries : [];
  }

  async function readFile(path: string): Promise<ProjectFile> {
    const frame = await askFiles("read", path);
    if (frame?.t === "files/content") return { text: frame.text };
    return { refused: frame?.t === "files/refused" ? refusalSentence(frame.reason, "read", path) : "The connection was lost." };
  }

  // --- Earlier messages ------------------------------------------------------

  let promptsWaiting: ((found: EarlierPrompts | undefined) => void)[] = [];
  const settlePrompts = (found: EarlierPrompts | undefined): void => {
    const waiting = promptsWaiting;
    promptsWaiting = [];
    for (const settle of waiting) settle(found);
  };
  const promptFrames = framesOf<Extract<HostMessage, { t: "chat-prompts" }>>("late", settlePrompts, ["chat-prompts"]);

  function earlierPrompts(): Promise<EarlierPrompts | undefined> {
    if (feed.surface() !== "chat" || connectionState() !== "live") return Promise.resolve(undefined);
    return new Promise(resolve => {
      promptsWaiting.push(resolve);
      commands.postToHost({ command: "chat/prompts", chatId: session.currentChatId });
    });
  }

  let savedWaiting: ((answer: SavedPromptsAnswer | undefined) => void)[] = [];
  const settleSaved = (answer: SavedPromptsAnswer | undefined): void => {
    const waiting = savedWaiting;
    savedWaiting = [];
    for (const settle of waiting) settle(answer);
  };
  let textsWaiting: { id: string; resolve(text: string | undefined): void }[] = [];
  /** Without a frame: none will come any more. */
  const settleTexts = (frame?: Extract<HostMessage, { t: "queued-prompt-text" }>): void => {
    const answered = textsWaiting.filter(entry => frame === undefined || entry.id === frame.id);
    textsWaiting = textsWaiting.filter(entry => !answered.includes(entry));
    for (const { resolve } of answered) resolve(frame?.status === "present" ? frame.text : undefined);
  };
  const textFrames = framesOf<Extract<HostMessage, { t: "queued-prompt-text" }>>("late", settleTexts, ["queued-prompt-text"]);
  function queuedText(id: string): Promise<string | undefined> {
    if (feed.surface() !== "chat" || connectionState() !== "live") return Promise.resolve(undefined);
    return new Promise(resolve => {
      textsWaiting.push({ id, resolve });
      commands.postToHost({ command: "chat/queue-show", chatId: session.currentChatId, id });
    });
  }

  const savedFrames = framesOf<Extract<HostMessage, { t: "saved-prompts" }>>("late", settleSaved, ["saved-prompts"]);

  function savedPrompts(request: SavedPromptsRequest): Promise<SavedPromptsAnswer | undefined> {
    if (feed.surface() !== "chat" || connectionState() !== "live") return Promise.resolve(undefined);
    return new Promise(resolve => {
      savedWaiting.push(resolve);
      commands.postToHost({ ...request, chatId: session.currentChatId });
    });
  }

  let rulesWaiting: ((answer: PermissionRulesAnswer | undefined) => void)[] = [];
  const settleRules = (answer: PermissionRulesAnswer | undefined): void => {
    const waiting = rulesWaiting;
    rulesWaiting = [];
    for (const settle of waiting) settle(answer);
  };
  const rulesFrames = framesOf<Extract<HostMessage, { t: "permission-rules" }>>("late", settleRules, ["permission-rules"]);
  function permissionRules(removeId?: string): Promise<PermissionRulesAnswer | undefined> {
    if (connectionState() !== "live") return Promise.resolve(undefined);
    return new Promise(resolve => {
      rulesWaiting.push(resolve);
      commands.postToHost(removeId === undefined ? { command: "settings/permission-rules" } : { command: "settings/permission-rule-remove", id: removeId });
    });
  }

  /** The wanted value of the setting, until the server said which one it replaces. */
  let wanted: { key: MessageSetting; value: PromptHistoryMode } | undefined;
  let keepsUnsent = false;
  let settingsAsked = false;
  type SettingsFrame = { t: string; key?: unknown; settings?: unknown; reason?: unknown };
  const settingsFrames = framesOf<SettingsFrame>("late", frame => {
    if (frame.t === "settings/management" || frame.t === "settings/effective") {
      const unsent = fieldsOf(fieldsOf(frame.settings).keepUnsent).value;
      if (unsent !== undefined) keepsUnsent = unsent === "save";
      if (wanted === undefined || frame.t !== "settings/management") return;
      const { key, value } = wanted;
      wanted = undefined;
      const layers = fieldsOf(fieldsOf(fieldsOf(frame.settings)[key]).layers);
      // The project's own value counts before the general one.
      const scope = layers.project === undefined ? "global" : "project";
      commands.postToHost({ command: "settings/save", scope, key, value, expectedRevision: fieldsOf(layers[scope]).revision ?? null });
    } else if (frame.key === "promptHistory" || frame.key === "keepUnsent") {
      if (frame.t === "settings/rejected") options.tell(`The setting was not changed: ${String(frame.reason)}.`);
      else options.tell("The setting is changed.");
    }
  }, ["settings/management", "settings/effective", "settings/saved", "settings/rejected"]);

  const agentDefinitions = createAgentDefinitions({
    post: message => commands.postToHost(message as Parameters<typeof commands.postToHost>[0]),
    live: () => connectionState() === "live",
    projectId: () => project.projectId,
    nameOf: id => agentProjects.saved().find(saved => saved.projectId === id)?.name ?? id,
    tell: options.tell,
    changed: () => changed(),
  });
  const missingFrames = framesOf<{ t: string; name?: unknown }>("early", frame => startFailed(missingAgentDefinitionSentence(String(frame.name), MISSING_AGENT_HINT)), ["configuration/missing-agent-definition"]);

  type ResetFrame = Extract<HostMessage, { t: "app/reset-done" | "app/reset-refused" }>;
  const resetFrames = framesOf<ResetFrame>("early", frame => {
    if (frame.t === "app/reset-refused") return options.tell(`Nothing was reset: ${frame.reason}.`);
    options.serverReset({ runtime: frame.runtime, failures: frame.initiator ? frame.failures : [] });
  }, ["app/reset-done", "app/reset-refused"]);

  const failed = createFailedWork({
    chatId: () => session.currentChatId,
    post: message => commands.postToHost(message as Parameters<typeof commands.postToHost>[0]),
    recovered: (chatId, text) => bridge.emit({ t: "draft-recovered", chatId, text, source: "recovery" }),
    live: () => connectionState() === "live",
    tell: options.tell,
    changed: () => changed(),
  });

  const client = createConnection({
    http: link.http, timers, openClientSocket: link.openSocket,
    session, connection, receipts, localDraft, localStatus, show, navigation, hostMessages,
    tabLifecycle: tab,
    composerPresented: () => feed.surface() === "chat",
    onSocketClosed: () => {
      stopDecision = undefined;
      failed.socketClosed();
      projectFeed.disconnected();
      agentProjects.disconnected();
      for (const [path, wait] of fileRequests) { fileRequests.delete(path); wait.settle(undefined); }
      settlePrompts(undefined);
      settleSaved(undefined);
      settleRules(undefined);
      agentDefinitions.disconnected();
      settleTexts();
      wanted = undefined;
      settingsAsked = false;
      if (starting) startFailed(messageText("launch.connection-lost"));
    },
    onDisconnected: noop,
    SHELL_FRAME_HANDLERS: new Map([...tab.frames, ...projectFeed.frames, ...receipts.frames, ...stopFrames, ...fileFrames, ...failed.frames, ...resetFrames, ...promptFrames, ...savedFrames, ...rulesFrames, ...textFrames, ...settingsFrames, ...agentDefinitions.frames, ...missingFrames]),
    agentsListeners: { emit: snapshot => agentProjects.receiveOwn(snapshot) },
    overviewListeners: {
      emit: () => {
        // A project without an open chat gets no view, only its list. Here the
        // list is the whole screen, so it completes the connection; without
        // this a later loss would not be retried.
        if (!mounted) connection.reconnect?.installed();
        if (!settingsAsked) {
          settingsAsked = true;
          commands.postToHost({ command: "settings/read" });
        }
        changed();
      },
    },
    bridgeListeners: bridge,
    applyShellSelection: () => changed(),
    clearStoredChat: noop, announceOverview: noop,
    showRefusedNotice: text => { emptyText = text; changed(); },
    search: { renderResults: noop, focusAfterRootReveal: noop },
    shell: { messages },
    attention: { noteFrame: record => { noteAnswerAuthority(pendingAuthority, record); return noop; }, takeFocusAfterOtherAnswer: () => false, focusIsStranded: () => false, focusLosingAnswerTarget: noop },
    ack: acks,
    launcher: { isStarting: () => starting, hasPendingStart: () => launchPending, setStarting: next => { starting = next; }, reopenAfterFailure: reason => startFailed(reason ?? "") },
    chatView: () => mounted ? feed : undefined,
    viewPresentation: {
      present: record => {
        const outcome = viewPresentation.present(record);
        // A welcome without a mounted chat ends the frame here; it is what this
        // client shows, so the feed still has to see it.
        if (outcome === "stop" && record.view === "welcome") {
          setDisplay("empty");
          bridge.emit(record);
        }
        return outcome;
      },
    },
    revisionHandoff,
    postToHost: commands.postToHost,
    chatHead: { noteFrame: noop, syncControls: noop, bindTranscriptEdge: noop },
  });

  function show(state: typeof connection.state): void {
    connection.state = state;
    if (state === "unauthorized" && !disposed) options.signedOut();
    changed();
  }

  function connectionState(): ConnectionState {
    return connection.reconnect?.state() ?? "connecting";
  }

  /** A command that cannot go out while the connection is not live: a send
   * keeps its own offline refusal, background edits stay silent, and every
   * other user choice says nothing changed. True when the connection refused it. */
  function refusedOffline(command: string, post: () => void): boolean {
    if (connectionState() === "live") return false;
    if (command === "chat/send" || SILENT_OFFLINE_COMMANDS.has(command)) post();
    else options.tell(OFFLINE_COMMAND_NOTICE);
    return true;
  }

  function openChat(chatId: string): boolean {
    // Not "live": in a project that shows no chat yet, this makes it live.
    if (!client.connectionIsUsable()) {
      options.tell(OFFLINE_COMMAND_NOTICE);
      return false;
    }
    navigation.request(chatId);
    const fromChild = feed.model.session.childSelection?.chatId === chatId;
    commands.postToHost({ command: fromChild ? "child/select" : "overview/activate", chatId });
    return true;
  }

  return {
    feed,
    project,
    start: () => tab.startAuthorized(),
    connection: connectionState,
    usable: () => client.connectionIsUsable(),
    overview: () => connection.lastOverviewSnapshot,
    projects: projectFeed.state,
    agentProjects,
    branch: branch.text,
    cards: () => connection.lastOverviewSnapshot?.cards ?? [],
    messages: messages.entries,
    emptyText: () => emptyText,
    openChat,
    command(command, extra = {}) {
      // A consent question stands in front of the chat it was asked from.
      const chatId = feed.prompts.consent?.chatId ?? session.currentChatId;
      const post = (): void => {
        if (chatId !== undefined) commands.postToHost({ command, chatId, ...extra });
      };
      if (refusedOffline(command, post)) return false;
      post();
      return true;
    },
    startChat(agentKey) {
      starting = true;
      launchPending = true;
      navigation.release();
      commands.postToHost({
        command: "welcome/click", name: agentKey, startId: randomUUID(),
        ...(session.currentChatId === undefined ? {} : { chatId: session.currentChatId }),
      });
      changed();
    },
    starting: () => starting,
    listFiles,
    readFile,
    earlierPrompts,
    savedPrompts,
    permissionRules,
    agentDefinitions,
    keepsUnsent: () => keepsUnsent,
    queuedText,
    saveMessages(key, on) {
      if (connectionState() !== "live") return options.tell("Not connected to the server. The setting was not changed.");
      wanted = { key, value: on ? "save" : "off" };
      commands.postToHost({ command: "settings/read" });
    },
    unreadRow: unread.row,
    openChild(chatId, childId) {
      if (!client.connectionIsUsable()) {
        options.tell(OFFLINE_COMMAND_NOTICE);
        return false;
      }
      navigation.request(chatId);
      commands.postToHost({ command: "overview/select-child", chatId, childId });
      return true;
    },
    history: () => agentProjects.own().snapshot,
    projectCommand: (command, extra = {}) => {
      const post = (): void => { commands.postToHost({ command, ...extra }); };
      if (refusedOffline(command, post)) return false;
      if (agentProjects.passesOwn(command, extra)) post();
      return true;
    },
    dismiss(message) {
      if (message.owner === "host") commands.postToHost({ command: "message/dismiss", key: message.key, ...(message.episode === undefined ? {} : { episode: message.episode }) });
      messages.clear(message.key);
    },
    refresh: () => changed(),
    reset(phrase) {
      if (connectionState() !== "live" || connection.socket === undefined) return false;
      connection.socket.send(JSON.stringify({ command: APP_RESET_ALL_COMMAND, phrase }));
      return true;
    },
    canOpenBrowser: options.openBrowser !== undefined,
    openLink(interactionId, how) {
      linkOpener = how;
      if (session.currentChatId !== undefined) commands.postToHost({ command: "chat/url-open", chatId: session.currentChatId, interactionId });
    },
    stopDecision: () => stopDecision,
    answerStop,
    unsent: () => unsent,
    restoreUnsent: row => restoreUnsent(row.chatId, row.actionId),
    failed,
    uncertain: () => uncertain,
    interacted: acks.interacted,
    resumed: tab.resumed,
    dispose() {
      disposed = true;
      agentProjects.dispose();
      branch.dispose();
      return client.release(project.projectId);
    },
  };
}
