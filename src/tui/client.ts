// One terminal client: the shared connection core with a chat feed instead of a
// DOM. It is one server "tab" for one project; choosing another project ends it
// and starts the next.

import { commandOf } from "../wire/clientCommands.js";
import type { ClientCommand, EmitChatCommand } from "../wire/clientCommands.js";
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
import { withBuildCheck } from "../client/buildCheck.js";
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
import { createProjectGit, type ProjectGit } from "../client/projectGit.js";
import { createProjectWorktrees, type ProjectWorktrees } from "../client/projectWorktrees.js";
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
import { APP_RESET_ALL_COMMAND } from "../wire/resetPhrase.js";
import type { HostMessage } from "../wire/protocol.js";
import { createEmitter } from "../util/emitter.js";
import { randomUUID } from "node:crypto";
import { isAllowedUrl } from "../util/safeUrl.js";
import { messageText } from "../messages/catalog.js";
import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { createFailedWork, type FailedWork } from "./failedWork.js";
import { createFileRequests, type ProjectFile } from "./fileRequests.js";
import { createServerSettings, type ServerSettingsView } from "./serverSettings.js";
import { createAnswerQueue } from "./request.js";
import { createStopDecision } from "./stopDecision.js";
import type { ServerLink } from "./nodePorts.js";
import type { EarlierPrompts } from "./promptList.js";
import type { SavedPromptsRequest } from "../chat/savedPrompts.js";
import type { ContinueOptionsAnswer, PermissionRulesAnswer, SavedPromptsAnswer } from "../wire/protocol.js";
import { createUnreadLine } from "./unreadLine.js";
import { createBackToLastSeen, type BackToLastSeen } from "../presentation/backToLastSeen.js";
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
  readonly command: EmitChatCommand<boolean>;
  /** Start a chat; the server answers with a consent question or the chat. */
  startChat(agentKey: string): void;
  starting(): boolean;
  listFiles(path: string): Promise<readonly FilesEntryView[]>;
  readFile(path: string): Promise<ProjectFile>;
  /** What the user sent in this project; undefined without an open chat. */
  earlierPrompts(): Promise<EarlierPrompts | undefined>;
  /** Read or change the saved prompts; undefined when the connection is lost. */
  savedPrompts(request: SavedPromptsRequest): Promise<SavedPromptsAnswer | undefined>;
  /** The other agents of the displayed chat's project; undefined when the connection is lost. */
  continueOptions(): Promise<ContinueOptionsAnswer | undefined>;
  readonly agentDefinitions: AgentDefinitions;
  /** Read this project's "always allow" rules, or remove one; undefined when the connection is lost. */
  permissionRules(removeId?: string): Promise<PermissionRulesAnswer | undefined>;
  /** Does the server save drafts and queues? False until it said so. */
  keepsUnsent(): boolean;
  /** The shared server settings, as the settings menu reads and changes them. */
  readonly serverSettings: ServerSettingsView;
  /** The whole text of a waiting message; undefined when it is gone. */
  queuedText(id: string): Promise<string | undefined>;
  /** The first row that arrived while the user did not look. */
  unreadRow(): string | undefined;
  /** The "Back to last seen" rule and remembered place of the open chat. */
  readonly lastSeen: BackToLastSeen;
  /** False when the connection could not carry the activation. */
  openChild(chatId: string, childId: string): boolean;
  /** Saved sessions of the project's agents, once the server listed them. */
  history(): AgentsSnapshot | undefined;
  /** The agents and saved sessions of the other projects. */
  readonly agentProjects: Pick<AgentProjects, "list" | "own" | "foldOwn" | "saved" | "refresh" | "setExpanded" | "send">;
  /** The git branch of the project, when it has one. */
  branch(): string | undefined;
  /** Its counts and its uncommitted changes. */
  readonly git: Pick<ProjectGit, "status" | "offered" | "changes" | "loading" | "load">;
  readonly worktrees: ProjectWorktrees;
  /** A command about the project or this connection, not the displayed chat. */
  projectCommand(message: ClientCommand): boolean;
  markAllRead(): void;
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
  const http = withBuildCheck(link.http, { localStatus, code: "connection.client-other-build" });
  const localDraft = createLocalDraft();
  const navigation = createNavigation();
  const unread = createUnreadLine();
  const lastSeen = createBackToLastSeen();
  let lastSeenChat: string | undefined;
  function trackLastSeen(frame: HostMessage, beforeRow: string | undefined, change: TranscriptChange): void {
    if (frame.t === "view") {
      const next = frame.view === "show-chat" ? frame.chatId : undefined;
      if (next !== lastSeenChat) {
        if (lastSeenChat !== undefined) lastSeen.leave(lastSeenChat);
        if (next !== undefined) lastSeen.arrive(next);
        lastSeenChat = next;
      }
    }
    if (lastSeenChat !== undefined && "chatId" in frame && frame.chatId === lastSeenChat) {
      if (frame.t === "snapshot" && frame.childId === undefined) {
        lastSeen.firstUnseen(lastSeenChat, frame.firstUnseenItemId ?? undefined, options.away());
      } else if (frame.t === "op" && unread.row() !== undefined && unread.row() !== beforeRow) {
        lastSeen.firstUnseen(lastSeenChat, unread.row(), true);
      } else if (frame.t === "submission-state" && frame.state === "accepted") {
        lastSeen.sent(lastSeenChat);
      }
    }
    if (lastSeenChat !== undefined && change.kind === "remove" && (frame.t !== "op" || frame.childId === undefined)) {
      lastSeen.removed(lastSeenChat, change.id);
    }
  }
  const bridge = createEmitter<[unknown]>({ snapshot: false });
  bridge.on(raw => {
    const frame = raw as HostMessage;
    const beforeRow = unread.row();
    const change = feed.apply(frame);
    unread.onFrame(frame, options.away());
    trackLastSeen(frame, beforeRow, change);
    options.composer.onFrame(frame);
    changed(change);
  });
  const pendingAuthority = new Map<string, PendingAuthority>();
  let starting = false;
  /** Still true when the chat was shown already: the agent can end after that. */
  let launchPending = false;
  let unsent: readonly RejectedRow[] = [];
  let uncertain = 0;
  let restoreUnsent: (chatId: string, actionId: string) => void = noop;
  let linkOpener: "browser" | "self" = "self";

  const setDisplay = (next: ChatDisplay): void => { display = next; changed(); };
  function closeChat(): void {
    mounted = false;
    session.currentChatId = undefined;
    session.currentChildId = undefined;
    if (lastSeenChat !== undefined) {
      lastSeen.leave(lastSeenChat);
      lastSeenChat = undefined;
    }
    stop.closed();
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
    messages, session, navigation, localStatus, sessionStorage: storage, bridge,
    createViews: onRestore => {
      restoreUnsent = onRestore;
      return {
        renderDelivery: count => { uncertain = count; changed(); },
        renderRejected: rows => { unsent = rows; changed(); },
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
    requestRootActivation: openChat,
    disposeChatView: closeChat,
    forgetRevision: chatId => revisions.forget(chatId),
    postToHost: message => commands.postToHost(message),
    deliverLocal: message => commands.deliverLocal(message),
  });
  receipts.mount();

  const commands = createCommandBridge({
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
    refuseOfflineLauncherStart: () => startFailed(messageText("launch.connection-lost")),
  });

  const stop = createStopDecision({
    post: message => { sendUser(message); },
    tell: options.tell,
    keep: options.keep,
    composer: options.composer,
    currentChatId: () => session.currentChatId,
    lastCards: () => connection.lastOverviewSnapshot?.cards,
    endOwner: chatId => receipts.endOwner(chatId),
    closeStopped: (_chatId, kept) => {
      closeChat();
      emptyText = `This chat was stopped.${kept === "" ? "" : ` Its unsent text is kept: see ${COMMAND_COPY["panel.unsentTexts"].label} in the menu.`}`;
      setDisplay("stopped");
      localStatus.clear(LOCAL_KEYS.loading);
    },
    changed: () => changed(),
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
    http, timers, openSocket: link.openSocket,
    openProjectId: () => project.projectId,
    changed: () => changed(),
    opened: options.openedElsewhere,
    memory: options.agentsMemory,
    isOwnReady: () => attached && connectionState() === "live",
    sendOwn: message => commands.postToHost(message),
  });
  const watchedProject = {
    http, timers, projectId: () => connectionState() === "live" ? project.projectId : undefined, changed: () => changed(),
  };
  const branch = createProjectBranch(watchedProject);
  const git = createProjectGit(watchedProject);
  const worktrees = createProjectWorktrees(watchedProject);
  const projectFeed = createProjectFeed(() => {
    const { groups } = projectFeed.state();
    options.agentsMemory.groups = groups;
    agentProjects.noteProjects((groups ?? []).map(group => group.projectId));
    changed();
  }, options.agentsMemory.groups);
  const tab = createTabLifecycleFeature({
    http, timers, sessionStorage: storage, localStatus, localDraft, session,
    bootFragment: () => "",
    setConnection: state => {
      if (state !== "live") { attached = false; clearPendingPicks(feed.model); }
      else {
        agentProjects.ownReady();
        branch.refresh();
        git.refresh();
      }
      changed();
    },
    // The project is chosen before this client exists; nothing is restored.
    bootProjectHint: project.projectId,
    ...(options.target === undefined ? {} : { switchTarget: options.target }),
    onAuthorized: (ws, features) => {
      projectFeed.connected(ws, features);
      agentProjects.connected(features);
      branch.refresh();
      git.refresh();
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
    postToHost: commands.postToHost,
    clearProbeFailures: () => client.clearProbeFailures(),
    noteReceiptsConnectionState: receipts.onConnectionState,
    showResumeEnded: receipts.showResumeEnded,
    scheduleAckMeasure: () => acks.observe(),
    noteDraft: (chatId, text) => { restoredDraft = { chatId, text }; },
    applyRestoredDraft,
  });

  const revisions = createRevisionTracker();
  const childFrames = createChildFrameClassifier();
  const revisionHandoff = createRevisionHandoff({ revisions, childFrames });
  const viewPresentation = createViewPresentationFeature({
    display: () => display,
    clearEndedSurfaces: () => { emptyText = undefined; },
    navigation,
    chatMount: { ensure: () => { mounted = true; }, applyRestoredDraft },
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
    launcher: { setStarting: next => { starting = next; } },
    stop: {
      onChatPresented: chatId => {
        const decision = stop.current();
        if (decision !== undefined && decision.chatId !== chatId) stop.answer(false);
      },
    },
    chatView: () => mounted ? feed : undefined,
    session,
    setDisplay,
    clearLoadingConversation: () => localStatus.clear(LOCAL_KEYS.loading),
    applyShellSelection: () => changed(),
  });

  // --- Stopping a chat -------------------------------------------------------

  // --- Files -----------------------------------------------------------------

  const files = createFileRequests({ live: () => connectionState() === "live", post: commands.postToHost });

  // --- Earlier messages and saved prompts ------------------------------------

  const prompts = createAnswerQueue<{ chatId: string }, EarlierPrompts, Extract<HostMessage, { t: "chat-prompts" }>>({
    keyOf: ({ chatId }) => chatId,
    send: ({ chatId }) => commands.postToHost({ command: "chat/prompts", chatId }),
    answerOf: frame => ({ where: () => true, value: frame }),
  });
  const promptFrames = framesOf("late", prompts.settle, ["chat-prompts"]);

  function earlierPrompts(): Promise<EarlierPrompts | undefined> {
    const { currentChatId: chatId } = session;
    if (chatId === undefined || feed.surface() !== "chat" || connectionState() !== "live") return Promise.resolve(undefined);
    return prompts.ask({ chatId });
  }

  const textQueue = createAnswerQueue<{ chatId: string; id: string }, string | undefined, Extract<HostMessage, { t: "queued-prompt-text" }>>({
    keyOf: ({ id }) => id,
    send: ({ chatId, id }) => commands.postToHost({ command: "chat/queue-show", chatId, id }),
    answerOf: frame => ({ where: key => key === frame.id, value: frame.status === "present" ? frame.text : undefined }),
  });
  const textFrames = framesOf("late", textQueue.settle, ["queued-prompt-text"]);
  function queuedText(id: string): Promise<string | undefined> {
    const { currentChatId: chatId } = session;
    if (chatId === undefined || feed.surface() !== "chat" || connectionState() !== "live") return Promise.resolve(undefined);
    return textQueue.ask({ chatId, id });
  }

  const saved = createAnswerQueue<{ request: SavedPromptsRequest; chatId: string }, SavedPromptsAnswer, Extract<HostMessage, { t: "saved-prompts" }>>({
    keyOf: ({ chatId }) => chatId,
    send: ({ request, chatId }) => commands.postToHost({ ...request, chatId }),
    answerOf: frame => ({ where: () => true, value: frame }),
  });
  const savedFrames = framesOf("late", saved.settle, ["saved-prompts"]);

  function savedPrompts(request: SavedPromptsRequest): Promise<SavedPromptsAnswer | undefined> {
    const { currentChatId: chatId } = session;
    if (chatId === undefined || feed.surface() !== "chat" || connectionState() !== "live") return Promise.resolve(undefined);
    return saved.ask({ request, chatId });
  }

  const continueOptionsQueue = createAnswerQueue<{ chatId: string }, ContinueOptionsAnswer, Extract<HostMessage, { t: "continue-options" }>>({
    keyOf: ({ chatId }) => chatId,
    send: ({ chatId }) => commands.postToHost({ command: "chat/continue-options", chatId }),
    answerOf: frame => ({ where: () => true, value: frame }),
  });
  const continueOptionsFrames = framesOf("late", continueOptionsQueue.settle, ["continue-options"]);
  function continueOptions(): Promise<ContinueOptionsAnswer | undefined> {
    const { currentChatId: chatId } = session;
    if (chatId === undefined || feed.surface() !== "chat" || connectionState() !== "live") return Promise.resolve(undefined);
    return continueOptionsQueue.ask({ chatId });
  }

  const rules = createAnswerQueue<{ id: string | undefined }, PermissionRulesAnswer, Extract<HostMessage, { t: "permission-rules" }>>({
    keyOf: ({ id }) => id ?? "",
    send: ({ id }) => commands.postToHost(id === undefined ? { command: "settings/permission-rules" } : { command: "settings/permission-rule-remove", id }),
    answerOf: frame => ({ where: () => true, value: frame }),
  });
  const rulesFrames = framesOf("late", rules.settle, ["permission-rules"]);
  function permissionRules(removeId?: string): Promise<PermissionRulesAnswer | undefined> {
    if (connectionState() !== "live") return Promise.resolve(undefined);
    return rules.ask({ id: removeId });
  }

  const serverSettings = createServerSettings({
    post: message => commands.postToHost(message),
    live: () => connectionState() === "live",
    projectId: () => project.projectId,
    tell: options.tell,
    changed: () => changed(),
  });

  const agentDefinitions = createAgentDefinitions({
    post: commands.postToHost,
    live: () => connectionState() === "live",
    projectId: () => project.projectId,
    nameOf: id => agentProjects.saved().find(saved => saved.projectId === id)?.name ?? id,
    tell: options.tell,
    changed: () => changed(),
  });
  const missingFrames = framesOf("early", frame => startFailed(missingAgentDefinitionSentence(frame.name, MISSING_AGENT_HINT)), ["configuration/missing-agent-definition"]);

  const resetFrames = framesOf("early", frame => {
    if (frame.t === "app/reset-refused") return options.tell(`Nothing was reset: ${frame.reason}.`);
    options.serverReset({ runtime: frame.runtime, failures: frame.initiator ? frame.failures : [] });
  }, ["app/reset-done", "app/reset-refused"]);

  const failed = createFailedWork({
    chatId: () => session.currentChatId,
    post: commands.postToHost,
    recovered: (chatId, text) => bridge.emit({ t: "draft-recovered", chatId, text, source: "recovery" }),
    live: () => connectionState() === "live",
    tell: options.tell,
    changed: () => changed(),
  });

  const client = createConnection({
    http, timers, openClientSocket: link.openSocket,
    session, connection, receipts, localDraft, localStatus, show, navigation, hostMessages,
    tabLifecycle: tab,
    composerPresented: () => feed.surface() === "chat",
    onSocketClosed: () => {
      stop.disconnected();
      failed.socketClosed();
      projectFeed.disconnected();
      agentProjects.disconnected();
      files.close();
      prompts.close();
      saved.close();
      continueOptionsQueue.close();
      rules.close();
      agentDefinitions.disconnected();
      textQueue.close();
      serverSettings.disconnected();
      if (starting) startFailed(messageText("launch.connection-lost"));
    },
    SHELL_FRAME_HANDLERS: new Map([...tab.frames, ...projectFeed.frames, ...receipts.frames, ...stop.frames, ...files.frames, ...failed.frames, ...resetFrames, ...promptFrames, ...savedFrames, ...continueOptionsFrames, ...rulesFrames, ...textFrames, ...serverSettings.frames, ...agentDefinitions.frames, ...missingFrames]),
    agentsListeners: { emit: snapshot => agentProjects.receiveOwn(snapshot) },
    overviewListeners: {
      emit: () => {
        // A project without an open chat gets no view, only its list. Here the
        // list is the whole screen, so it completes the connection through the
        // one base-install step; without this a later loss would not be retried.
        if (!mounted) client.noteBaseInstalled();
        serverSettings.overviewSeen();
        changed();
      },
    },
    bridgeListeners: bridge,
    applyShellSelection: () => changed(),
    showRefusedNotice: text => { emptyText = text; changed(); },
    shell: { messages },
    attention: { noteFrame: record => { noteAnswerAuthority(pendingAuthority, record); return noop; }, takeFocusAfterOtherAnswer: () => false, focusIsStranded: () => false },
    ack: acks,
    launcher: { isStarting: () => starting, hasPendingStart: () => launchPending, setStarting: next => { starting = next; }, reopenAfterFailure: reason => { startFailed(reason ?? ""); return true; } },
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

  /** A user choice: offline it is refused by the one policy, live it goes out. */
  function sendUser(message: ClientCommand): void {
    if (refusedOffline(message.command, () => commands.postToHost(message))) return;
    commands.postToHost(message);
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

  function projectCommand(message: ClientCommand): boolean {
    const post = (): void => { commands.postToHost(message); };
    if (refusedOffline(message.command, post)) return false;
    if (agentProjects.passesOwn(message)) post();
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
    git,
    worktrees,
    cards: () => connection.lastOverviewSnapshot?.cards ?? [],
    messages: messages.entries,
    emptyText: () => emptyText,
    openChat,
    command: (command, ...[fields]) => {
      // A consent question stands in front of the chat it was asked from.
      const chatId = feed.prompts.consent?.chatId ?? session.currentChatId;
      const post = (): void => {
        if (chatId !== undefined) commands.postToHost(commandOf(command, { chatId, ...fields }));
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
    listFiles: files.listFiles,
    readFile: files.readFile,
    earlierPrompts,
    savedPrompts,
    continueOptions,
    permissionRules,
    agentDefinitions,
    keepsUnsent: serverSettings.keepsUnsent,
    serverSettings,
    queuedText,
    unreadRow: unread.row,
    lastSeen,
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
    projectCommand,
    markAllRead() {
      if (!projectCommand({ command: "overview/mark-all-read" })) return;
      unread.clear();
      changed();
    },
    dismiss(message) {
      if (message.owner === "host") {
        sendUser({ command: "message/dismiss", key: message.key, ...(message.episode === undefined ? {} : { episode: message.episode }) });
      }
      messages.clear(message.key);
    },
    refresh: () => changed(),
    reset(phrase) {
      return commands.postToHost({ command: APP_RESET_ALL_COMMAND, phrase });
    },
    canOpenBrowser: options.openBrowser !== undefined,
    openLink(interactionId, how) {
      linkOpener = how;
      if (session.currentChatId !== undefined) commands.postToHost({ command: "chat/url-open", chatId: session.currentChatId, interactionId });
    },
    stopDecision: stop.current,
    answerStop: stop.answer,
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
      git.dispose();
      return client.release(project.projectId);
    },
  };
}
