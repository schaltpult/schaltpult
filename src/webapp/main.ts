import { mountAgentsView } from "../webview/agentsMount.js";
import { mountOverviewView } from "../webview/overviewMount.js";
import type { AgentsIntent, AgentsSnapshot } from "../agentsView/contract.js";
import type { OverviewSnapshot } from "../agentOverview/contract.js";
import { createBrowserActions } from "./browserActions.js";
import { createAgentsBridge } from "./agentsBridge.js";
import { applyDensity, applyTheme, browserStorage, systemPrefersDark } from "./appearance.js";
import { relativeTime } from "../util/format.js";
import { RUNTIME_TAG_HEADER } from "../wire/resetPhrase.js";
import { createEmitter } from "../util/emitter.js";
import { createEscapeStack } from "./escapeStack.js";
import { browserNotifications, createNotificationsFeature } from "./features/notificationsFeature.js";
import { createAppearanceFeature } from "./features/appearanceFeature.js";
import type { PendingAuthority } from "../client/answerAuthority.js";
import { createAttentionFeature } from "./features/attentionFeature.js";
import { createConfigurationFeature } from "./features/configurationFeature.js";
import { createDiagnosticsFeature } from "./features/diagnosticsFeature.js";
import { createLauncherFeature } from "./features/launcherFeature.js";
import { createLoginFeature } from "./features/loginFeature.js";
import { createPaletteFeature } from "./features/paletteFeature.js";
import { createReadAckFeature } from "./features/readAckFeature.js";
import { createReceiptsFeature } from "../client/receipts.js";
import { createSearchFeature } from "./features/searchFeature.js";
import { createDuplicateFeature } from "./features/duplicateFeature.js";
import { createDisplayModesFeature } from "./features/displayModesFeature.js";
import { createFailedWorkFeature } from "./features/failedWorkFeature.js";
import { createFilesFeature } from "./features/filesFeature.js";
import { createSettingsFeature } from "./features/settingsFeature.js";
import { createResetFeature } from "./features/resetFeature.js";
import { createStopFeature } from "./features/stopFeature.js";
import { createViewPresentationFeature } from "../client/viewPresentation.js";
import { createRevisionHandoff } from "../client/revisionHandoff.js";
import { createChatHeadFeature } from "./features/chatHeadFeature.js";
import { createChatMountFeature, type ChatView } from "./features/chatMountFeature.js";
import { createCommandBridge } from "../client/commandBridge.js";
import { createEmptySurfaceFeature } from "./features/emptySurfaceFeature.js";
import { createProjectsFeature } from "./features/projectsFeature.js";
import { createTabLifecycleFeature } from "../client/tabLifecycle.js";
import { isImeComposing } from "../webview/ime.js";
import type { ChatDisplay } from "../client/ackGate.js";
import { createHostMessageFeed } from "../client/hostMessages.js";
import type { ShellFrameHandler } from "../client/frameHandler.js";
import { icon } from "../webview/icons.js";
import { readResumeToken } from "../client/resumeToken.js";
import { createConnectionRecord } from "../client/connection.js";
import type { SurfaceState } from "../client/ports.js";
import { browserHttp, browserTimers, openBrowserSocket } from "./browserPorts.js";
import { createConnectionFeature } from "./connectionFeature.js";
import { createReceiptViews } from "./receiptViews.js";
import { createLocalDraft, createRevisionTracker } from "../client/resumeInstall.js";
import { createChildFrameClassifier } from "../client/childFrames.js";
import {
  createShell,
  type DrawerKey,
} from "./shell.js";
import { createNavigation } from "../client/navigation.js";
import { cardById } from "../client/overviewLookup.js";
import { messageText } from "../messages/catalog.js";
import { createMessagePointers, type MessagePointers } from "./messagePointers.js";
import { createSectionMessages } from "./sectionMessages.js";
import { createLocalStatus, LOCAL_KEYS } from "../client/localMessages.js";
import { fieldsOf } from "../util/guards.js";
import type { ViewSessionState } from "../client/viewSessionState.js";

export type WebappApp = {
  start(): Promise<void>;
  show(state: SurfaceState): void;
};

/** The composition root: builds the shell and every feature, then exposes the
 * boot entry. Nothing here runs at import time. */
export function createApp(root: HTMLElement): WebappApp {
  /** The non-null view for closures: control-flow narrowing of `root` does not
   * cross a function boundary. */
  const appRoot: HTMLElement = root;
  /** 7.1/7.2, round 2: the appearance choice is per-browser and applied before
   * the shell mounts. The theme is also read by the served document's pre-paint
   * bootstrap; Mocha and Compact are the defaults, so both calls are idempotent
   * there. "System" resolves through the OS media query and stays live. */
  const appearance = createAppearanceFeature({ appRoot, systemPrefersDark, applyTheme, applyDensity });
  appearance.begin();
  /** The shell frame is built once; surfaces mount inside its regions and
   * a selection change never recreates it. */
  const escapeStack = createEscapeStack();
  /** The running rows' severity glyphs follow the bar; built once the rail exists. */
  let pointers: MessagePointers | undefined;
  /** The mounted chat's picker markers follow the shell bar's host messages. */
  let refreshChatMarkers: () => void = () => {};
  // The view context binds to the selected project — never a
  // browser-supplied global focus. Declared before the shell: the bar's first
  // render reads it.
  // The record also holds the presented chat/child, the restore flag and the
  // next-input flag the view pipeline and the features share.
  const session: ViewSessionState = {
    selection: { kind: "absent" },
    currentChatId: undefined,
    currentChildId: undefined,
    restoring: false,
    awaitingNextInput: false,
  };
  const connection = createConnectionRecord();
  const shell = createShell({
    root,
    on: {
      onOpenDrawer: (key: DrawerKey) => openShellDrawer(key),
      onCloseDrawer: (reason) => closeShellDrawer(true, reason),
      onNewConversation: () => launcher.open(),
      // The one message bar: its view, names and shell-owned callbacks.
      messages: {
        projectId: () => (session.selection.kind === "present" ? session.selection.projectId : undefined),
        projectName: projectId => projects.recentRecords().find(record => record.id === projectId)?.displayName,
        chatTitle: chatId => (connection.lastOverviewSnapshot === undefined ? undefined : cardById(connection.lastOverviewSnapshot.cards, chatId)?.title),
        childName: () => undefined,
        // "Details" opens the diagnostics drawer at the entry; `diagnosticRef` is the ring sequence it names.
        onDetails: message => openDiagnosticsAt(message.diagnosticRef),
        onDismiss: message => {
          // A host-owned entry: the host saves the dismissal (key + episode) and withdraws it.
          if (message.owner === "host") {
            postToHost({ command: "message/dismiss", key: message.key, ...(message.episode !== undefined ? { episode: message.episode } : {}) });
          }
          // The dismissed entry's ✕ left the DOM with focus on it: give focus back to the
          // composer (or the launcher) rather than the page.
          queueMicrotask(() => {
            const active = document.activeElement;
            if (active !== null && active !== document.body) return;
            const composer = shell.regions.chatMount.querySelector<HTMLElement>("[data-role='composer-input']");
            (composer ?? document.getElementById("new-conversation"))?.focus();
          });
        },
        onHostAction: (message, actionId) => postToHost({ command: "message/action", key: message.key, actionId }),
        // The open list is one local surface on the shared Escape stack.
        onOpenChange: open => {
          if (open) escapeStack.open("messages");
          else escapeStack.close("messages");
        },
        onChange: () => {
          pointers?.sync();
          refreshChatMarkers();
        },
      },
      // The shell owns #stop-chat; the intent is still the one
      // scoped chat/stop transaction the host revalidates.
      onStop: (chatId: string) => postToHost({ command: "chat/stop", chatId }),
      // The View menu is one local surface on the shared Escape stack.
      onViewMenu: (open: boolean) => {
        if (open) escapeStack.open("menu");
        else escapeStack.close("menu");
      },
    },
  });
  /** Host-owned messages (the host MessageCenter) live in the window's bar next to the local ones. */
  const hostMessages = createHostMessageFeed(shell.messages, () => Date.now());
  /** The browser's own facts (connection, the local clone ticket) raise here (4C). */
  const localStatus = createLocalStatus(shell.messages);
  /** The one `Reconnecting…` sentence (the reconnect machine owns its line). */
  const RECONNECTING_STATUS = messageText("connection.reconnecting");
  // One thin strip above the transcript while the socket is held for
  // a retry. The shell root already carries `data-connection`; CSS owns the
  // visibility, so the strip cannot disagree with the reconnect machine.
  const connectionStrip = document.createElement("div");
  connectionStrip.className = "connection-strip";
  connectionStrip.dataset.role = "connection-strip";
  {
    const stripIcon = icon("refresh-cw", 14);
    stripIcon.classList.add("connection-strip-icon");
    const stripText = document.createElement("span");
    stripText.textContent = RECONNECTING_STATUS;
    connectionStrip.append(stripIcon, stripText);
  }
  shell.regions.chatBody.insertBefore(connectionStrip, shell.regions.chatMount);
  // The inert Files region mounts once into the shell's fourth
  // column. Every host string reaches it through textContent; the client only
  // ever asks for project-relative paths and never carries an authority path.
  const files = createFilesFeature({
    shell,
    session,
    postToHost,
    openDrawer: openShellDrawer,
    closeDrawer: () => closeShellDrawer(true),
  });
  files.mount();
  /** Hidden home for drawer content: the shell moves the same element into
   * #shell-drawer and returns it here, so nothing doubles up. */
  const drawerHome = document.createElement("div");
  drawerHome.hidden = true;
  document.body.append(drawerHome);
  /** One clipboard/safe-link implementation for the whole
   * shell — the auth card capability, the URL opener and report copy. */
  const browserActions = createBrowserActions();
  /** The composition root owns the one chat display state.
   * The pending strip and the ack predicate both read it; nothing else may. */
  function setDisplay(state: ChatDisplay): void {
    if (shell.regions.chat.dataset.display === state) return;
    shell.setDisplay(state);
    search.renderPendingStrip();
    ack.scheduleMeasure();
  }

  /** Drop the pending-switch sentence once a newer fact owns the line.
   * Cleared by its own key, so another writer's status is never wiped. */
  function clearLoadingConversation(): void {
    localStatus.clear(LOCAL_KEYS.loading);
  }


  // --- Visibility-qualified read acknowledgment ------
  // The gate, its listeners and the rAF-coalesced measurement live in the feature;
  // this composition root wires the live shell state and the files visibility half.
  const ack = createReadAckFeature({
    shell,
    session,
    reconnectState: () => connection.reconnect?.state(),
    postToHost,
    onVisibilityChange: () => files.onVisibilityChange(),
    forgetChildFrame: (chatId, childId) => childFrames.forget({ chatId, childId }),
    forgetChildResync: key => revisionHandoff.forgetChildResync(key),
  });
  ack.mount();
  /** The shared chat renderer, mounted once per admitted browser
   * context; its bridge forwards typed intents over the same WebSocket. */
  let chatView: ChatView | undefined;
  /** The Duplicate action. It opens the tab inside the gesture
   * and owns the busy copy; the host frames below drive every outcome. */
  const duplicate = createDuplicateFeature({
    shell,
    session,
    socket: () => connection.socket,
    flushChatAnchor: () => chatView?.flushAnchor(),
    connectionState: () => connection.state,
    connectionIsLive: () => connectionFeature.connectionIsLive(),
    localStatus,
  });
  duplicate.mount();
  /** The renderer-owned selection guard — only the last
   * requested chat or a host-chosen target may be presented. */
  const navigation = createNavigation();
  const bridgeListeners = createEmitter<[unknown]>({ snapshot: false });
  // The Files feature reads tool items and card locations from the same
  // frames the shared chat renderer receives (no second subscription/wire).
  bridgeListeners.on(frame => {
    if (typeof frame === "object" && frame !== null) files.noteFrame(frame as Record<string, unknown>);
  });
  /** The shell is the display-mode host: the stored last cycle rides every
   * frame that mounts a transcript scope, and the renderer's cycle reports
   * are persisted here. Lives as long as the page, like the theme watcher. */
  const displayModes = createDisplayModesFeature({
    storage: browserStorage,
    deliverLocal: frame => bridgeListeners.emit(frame),
    subscribeStorage: typeof window !== "undefined" && typeof window.addEventListener === "function"
      ? listener => {
        const handler = (event: StorageEvent): void => listener({ key: event.key });
        window.addEventListener("storage", handler);
        return () => window.removeEventListener("storage", handler);
      }
      : undefined,
  });
  /** The composer text that never reached the host. */
  const localDraft = createLocalDraft();
  /** The installed revision per presented root. */
  const revisions = createRevisionTracker();
  /** The displayed child's own revision space, keyed by chat+child. */
  const childFrames = createChildFrameClassifier();
  /** The root and child revision handoff of every snapshot and op frame. */
  const revisionHandoff = createRevisionHandoff({ revisions, childFrames });

  function presentedComposer(): HTMLTextAreaElement | null {
    return shell.regions.chatMount.querySelector<HTMLTextAreaElement>("[data-role='composer-input']");
  }

  /** Receipts, the rejected slot and the resume-ended surface. The
   * factory allocates only; `mount()` creates the receipt views after the chat
   * features mounted. */
  const receipts = createReceiptsFeature({
    messages: shell.messages,
    /** The one delivery-uncertain surface. Presence and a count only. */
    createViews: onRestore => createReceiptViews({
      deliveryNotice: shell.regions.deliveryNotice,
      deliveryText: shell.regions.deliveryText,
      rejectedWork: shell.regions.rejectedWork,
      rejectedList: shell.regions.rejectedWorkList,
      rejectedOverflow: shell.regions.rejectedWorkOverflow,
      onRestore,
    }),
    composer: {
      text: chatId => chatId === session.currentChatId ? presentedComposer()?.value : undefined,
      focusEnd: () => {
        const input = presentedComposer();
        if (input === null) return;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      },
    },
    showEnded: title => {
      const focusedInMount = document.activeElement !== null && shell.regions.chatMount.contains(document.activeElement);
      shell.regions.resumeEnded.textContent = messageText("tab.ended-with-title", { title });
      shell.regions.resumeEnded.hidden = false;
      return () => { if (focusedInMount) document.getElementById("new-conversation")?.focus(); };
    },
    session,
    lastOverviewSnapshot: () => connection.lastOverviewSnapshot,
    setDisplay,
    setSelectionTitle: title => shell.setSelection(undefined, title),
    postToHost,
    deliverLocal,
    requestRootActivation,
    disposeChatView: () => { chatView?.dispose(); chatView = undefined; },
    forgetRevision: chatId => revisions.forget(chatId),
    bridge: bridgeListeners,
    sessionStorage,
    localStatus,
  });

  const LAST_CHAT_KEY = "schaltpult.lastChat"; // tab-local (sessionStorage): refresh restore hint
  // The selected project hint survives refresh independently of a chat.
  const LAST_PROJECT_KEY = "schaltpult.lastProject";
  // Answer authority learned from the host's interaction facts — the
  // typed wire owner id and the owning generation, echoed verbatim on answer.
  // The same facts carry the host-pushed URL target for the gesture-bound
  // opener; a URL is never sent back to the host.
  const pendingAuthority = new Map<string, PendingAuthority>(); // chatId → facts


  const attention = createAttentionFeature({
    shell,
    pendingAuthority,
    session,
    postToHost,
    navigation,
  });
  attention.mount();

  const launcher = createLauncherFeature({
    shell,
    escapeStack,
    navigation,
    session,
    lastOverviewSnapshot: () => connection.lastOverviewSnapshot,
    recentRecords: () => projects.recentRecords(),
    catalogEntries: () => projects.catalogEntries(),
    launcherEntries: entries => projects.launcherEntries(entries),
    loadLauncherAgents: (projectId, message) => projects.loadLauncherAgents(projectId, message),
    scopeForAgent: agentKey => configuration.scopeForAgent(agentKey),
    chatView: () => chatView,
    setDisplay,
    clearLoadingConversation,
    postToHost,
    connectionIsLive: () => connectionFeature.connectionIsUsable(),
    openDrawer: openShellDrawer,
    openAgentManagement: () => configuration.open(),
  });
  launcher.mount();

  const stop = createStopFeature({
    shell,
    session,
    applyShellSelection,
    forgetDisplayedChild: ack.forgetDisplayedChild,
    setDisplay,
    clearStoredChat,
    clearLoadingConversation,
    postToHost,
    announce: text => failed.announce(text),
    endReceiptOwner: chatId => receipts.endOwner(chatId),
    forgetChat: chatId => files.forgetChat(chatId),
    installed: () => connection.reconnect?.installed(),
    retireChatView: () => chatMount.retireStopped(),
    resumeEndedTitle: () => receipts.resumeEndedTitle(),
  });
  stop.mount();

  const failed = createFailedWorkFeature({
    shell,
    escapeStack,
    stoppedWork: stop.stoppedWork,
    session,
    stoppedChatId: () => stop.stoppedChatId(),
    lastOverviewSnapshot: () => connection.lastOverviewSnapshot,
    presentedComposer,
    requestRootActivation,
    postToHost,
    deliverLocal,
    connectionIsLive: () => connectionFeature.connectionIsLive(),
    renderRecovered: message => stop.renderRecovered(message),
  });
  failed.mount();
  receipts.mount();

  const diagnostics = createDiagnosticsFeature({
    shell,
    drawerHome,
    browserActions,
    session,
    recentRecords: () => projects.recentRecords(),
    lastOverviewSnapshot: () => connection.lastOverviewSnapshot,
    postToHost,
    socketOpen: () => connectionFeature.socketOpen(),
  });
  diagnostics.mount();

  // One drawer, one Escape stack. Component-local menus/rename/confirm/
  // search consume Escape themselves (stopPropagation), so this listener sees
  // only shell-level surfaces; a consumed Escape never becomes a chat intent.
  function openShellDrawer(key: DrawerKey): void {
    const current = shell.drawerKey();
    if (current === key) {
      closeShellDrawer(true);
      return;
    }
    if (current !== undefined) closeShellDrawer(false);
    // Open (and capture the invoking control as focus-restore target) before
    // side effects that move focus into a section's own controls.
    escapeStack.open("drawer");
    shell.openDrawer(key);
    if (key === "projects") projects.syncProjectFormState();
    if (key === "files") files.openInDrawer();
    if (key === "settings" && !settings.isOpen()) settings.open();
    if (key === "diagnostics") diagnostics.open();
    if (key === "agent-management") configuration.openInDrawer();
    shell.regions.drawerClose.focus();
    ack.scheduleMeasure();
  }

  /** "Details" on a message: the diagnostics drawer, opened (never toggled shut) and scrolled to `ref`. */
  function openDiagnosticsAt(ref: number | undefined): void {
    const wasOpen = shell.drawerKey() === "diagnostics";
    if (!wasOpen) openShellDrawer("diagnostics");
    // Already open: the fresh entry is not in the rendered list yet, so read again.
    diagnostics.focusEntry(ref, wasOpen);
  }

  function closeShellDrawer(restoreFocus: boolean, reason: "close" | "widen" = "close"): void {
    const key = shell.drawerKey();
    if (key === undefined) return;
    if (key === "files") {
      // Widening returns the region to the shell column while the shell
      // keeps filesOpen true, so the view must stay open too — otherwise a later
      // project switch never re-lists. Only a user close retires the region.
      files.closeFromDrawer(reason);
    }
    if (key === "settings") settings.close();
    if (key === "diagnostics") diagnostics.close();
    escapeStack.close("drawer");
    shell.closeDrawer(restoreFocus);
    // A programmatic widening crossing always returns focus to the
    // Files toggle, never to whatever happened to be active when it opened.
    if (reason === "widen" && key === "files") shell.regions.filesToggle.focus();
    ack.scheduleMeasure();
  }

  const search = createSearchFeature({
    shell,
    escapeStack,
    lastOverviewSnapshot: () => connection.lastOverviewSnapshot,
    session,
    connectionState: () => connection.state,
    connectionIsLive: () => connectionFeature.connectionIsLive(),
    pendingStripFocusChatId: () => connection.pendingStripFocusChatId,
    setPendingStripFocusChatId: next => { connection.pendingStripFocusChatId = next; },
    requestRootActivation,
    closeLauncher: restoreFocus => launcher.close(restoreFocus),
    postToHost,
  });
  search.mount();

  /** The one zero-ACP activation path — a card click, a search
   * result and a strip row all record the navigation epoch and post this intent.
   * Nothing here answers, launches, closes or sends a session frame. */
  function requestRootActivation(chatId: string): void {
    navigation.request(chatId);
    postToHost({ command: "overview/activate", chatId });
  }

  /** Reset-all dialog and the restart choreography (the server owns the guard). */
  const reset = createResetFeature({
    sendRaw: frame => {
      if (connection.socket === undefined || connection.socket.readyState !== WebSocket.OPEN) return false;
      connection.socket.send(JSON.stringify(frame));
      return true;
    },
    haltConnection: () => {
      connection.reconnect?.dispose();
      connection.socket?.close();
    },
    localStorage,
    sessionStorage,
    probe: async () => {
      try {
        const response = await fetch("/", { cache: "no-store" });
        const runtime = response.headers.get(RUNTIME_TAG_HEADER);
        return { ok: response.ok, ...(runtime === null ? {} : { runtime }) };
      } catch {
        return { ok: false };
      }
    },
    reload: () => location.reload(),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    now: () => Date.now(),
  });
  reset.showBootNotice();

  const palette = createPaletteFeature({
    openReset: () => reset.open(),
    shell,
    escapeStack,
    session,
    lastOverviewSnapshot: () => connection.lastOverviewSnapshot,
    recentRecords: () => projects.recentRecords(),
    catalogEntries: () => projects.catalogEntries(),
    launcherEntries: entries => projects.launcherEntries(entries),
    connectionIsLive: () => connectionFeature.connectionIsUsable(),
    chatIsLive,
    requestRootActivation,
    openRecent: projectId => projects.openRecent(projectId),
    openLauncher: sourceChatId => launcher.open(sourceChatId),
    selectLauncherAgent: (agentKey, card) => launcher.selectAgent(agentKey, card),
    focusLauncherChoice: () => launcher.focusChoice(),
    openDrawer: openShellDrawer,
    setThemeChoice: next => appearance.setThemeChoice(next),
  });
  palette.mount();

  document.addEventListener("keydown", event => {
    if (isImeComposing(event)) return;
    if (event.key !== "Escape") return;
    const surface = escapeStack.topmost();
    if (surface === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (surface === "palette") palette.close(true);
    else if (surface === "messages") shell.messages.close();
    else if (surface === "drawer") closeShellDrawer(true);
    else if (surface === "launcher") launcher.close(true);
    else if (surface === "search") search.close();
    else if (surface === "menu") shell.closeViewMenu(true);
    else if (surface === "inline-decision") {
      failed.escapeInlineDecision();
    }
    // Component-local rename/confirm keep their own listeners and never register
    // here today; drop a stray entry so it cannot pin Escape.
    else if (surface === "rename" || surface === "confirm") escapeStack.close(surface);
  });

  /** A reconnect closes the transient local surfaces with no
   * intent, no copy and no announcement. The Projects drawer and an installed
   * consent card stay; consent actions are inert. Requests whose answer died
   * with the socket are released: a pending navigation, settings writes in
   * flight, and an unanswered launcher start (reopened with a reason). */
  function resetTransientUi(): void {
    navigation.release();
    if (escapeStack.isOpen("palette")) palette.close(false);
    if (launcher.isStarting()) launcher.connectionLost();
    else if (escapeStack.isOpen("launcher")) {
      const hadFocus = shell.regions.launcher.contains(document.activeElement);
      launcher.close(false);
      if (hadFocus) document.getElementById("new-conversation")?.focus();
    }
    stop.resetTransient();
    settings.resetTransient();
    reset.connectionLost();
    files.connectionLost();
    const drawer = shell.drawerKey();
    if (drawer === "settings" || drawer === "diagnostics") closeShellDrawer(true);
  }


  const commandBridge = createCommandBridge({
    shell,
    localStatus,
    pendingAuthority,
    localDraft,
    browserActions,
    bridge: bridgeListeners,
    sessionStorage,
    socket: () => connection.socket,
    session,
    ownTabId: () => tabLifecycle.ownTabId(),
    noteSend: (chatId, actionId, text) => receipts.noteSend(chatId, actionId, text),
    noteOwnAnswer: message => attention.noteOwnAnswer(message),
    openSettingsDrawer: () => openShellDrawer("settings"),
    openLocation: message => { files.openLocation(message); },
    cycleDisplayMode: raw => { displayModes.cycled(raw); },
    refuseOfflineLauncherStart: () => launcher.connectionLost(),
    settingsRefusedOffline: message => settings.refuseOffline(message),
  });

  /** The hoisted names every earlier feature received at factory time. They
   * delegate to the bridge, which exists before any frame or send can run. */
  function postToHost(message: Record<string, unknown>): void {
    commandBridge.postToHost(message);
  }

  /** Deliver a host-shaped message to the mounted renderer without a
   * server round-trip (the local URL-open failure path). */
  function deliverLocal(message: Record<string, unknown>): void {
    commandBridge.deliverLocal(message);
  }

  /** The shell's chat head and the transcript-edge fade. */
  const chatHead = createChatHeadFeature({
    shell,
    session,
  });

  /** Subscribed Agents snapshots reach the shared component through its
   * adapter — the shell only routes the wire message. */
  const agentsListeners = createEmitter<[AgentsSnapshot]>({ snapshot: false });
  // The one clipboard helper reports its observed outcome back
  // through this bridge; every other shared-renderer intent is forwarded as-is.
  const agentsBridge = createAgentsBridge({
    post: message => postToHost(message),
    actions: browserActions,
    openAgentManagement: () => configuration.open(),
  });
  const agentsMount = mountAgentsView({
    root: shell.regions.agentsMount,
    scopeBadges: "non-global",
    bridge: {
      post: intent => { void agentsBridge.route(intent as AgentsIntent); },
      subscribe: listener => {
        return agentsListeners.on(listener);
      },
      // The browser session is already live; the native entry's ready ping has
      // no server counterpart.
      ready: () => {},
    },
  });

  /** The shared Running agents component mounts once in the rail; the
   * server snapshot reaches it through this adapter (no renderer fork). */
  const overviewListeners = createEmitter<[OverviewSnapshot]>({ snapshot: false });
  const notifications = createNotificationsFeature({
    storage: browserStorage(),
    api: browserNotifications(),
    inFront: () => document.visibilityState === "visible" && document.hasFocus(),
    openChat: requestRootActivation,
  });
  overviewListeners.on(snapshot => notifications.observe(snapshot.cards));
  mountOverviewView({
    root: shell.regions.runningMount,
    currentProjectDirectory: () => (session.selection.kind === "present" ? session.selection.canonicalDir : undefined),
    bridge: {
      post: intent => {
        // An explicit activation is the only thing that records
        // a requested chat; next input lets the host choose the target.
        const fields = fieldsOf(intent);
        const command = fields.command;
        if (command === "overview/activate") {
          const chatId = fields.chatId;
          if (typeof chatId === "string") requestRootActivation(chatId);
          return;
        } else if (command === "overview/next-input") {
          navigation.release();
          session.awaitingNextInput = true;
        } else if (command === "overview/start") {
          // The browser launcher is local; the server has no work for this
          // intent "New conversation with this agent" prefills
          // from the named card, the empty state opens with the default prefill.
          const chatId = fields.chatId;
          launcher.open(typeof chatId === "string" ? chatId : undefined);
          return;
        }
        postToHost(intent);
      },
      subscribe: listener => {
        return overviewListeners.on(listener);
      },
      ready: () => {},
    },
  });

  // Severity glyphs on the Running rows point at the bar; the bar's own changes
  // (see `onChange` above) and the rail's re-renders keep them current.
  pointers = createMessagePointers({ messages: () => shell.messages.entries(), rows: shell.regions.runningMount });
  pointers.sync();

  /** The delivery, rejected-work and failed-work forms stay; the bar points at them. */
  const sectionMessages = createSectionMessages({ shell, session });
  void sectionMessages;

  /** The chat renderer mount and its switch/retire lifecycle. */
  const chatMount = createChatMountFeature({
    shell,
    escapeStack,
    bridge: bridgeListeners,
    browserActions,
    session,
    chatView: () => chatView,
    setChatView: next => { chatView = next; },
    revisions,
    setDisplay,
    postToHost,
    localStatus,
    decorateHostFrame: displayModes.stamp,
  });
  refreshChatMarkers = () => chatMount.refreshMarkers();

  /** The host-confirmed selection is the only source for the chat title and the
   * scoped stop control; the card list supplies the truthful title. */
  function applyShellSelection(): void {
    if (session.currentChatId === undefined) {
      shell.setSelection(undefined);
    } else {
      const card = connection.lastOverviewSnapshot === undefined
        ? undefined
        : cardById(connection.lastOverviewSnapshot.cards, session.currentChatId);
      shell.setSelection(
        { t: "conversation", chatId: session.currentChatId },
        card?.title,
        session.currentChildId !== undefined ? { childId: session.currentChildId } : undefined,
      );
    }
    // The presented root's own requests are never strip rows.
    search.renderPendingStrip();
    // The form sections point at the presented chat (setSelection refreshed the bar's view).
    sectionMessages.sync();
    // Only the open Projects drawer shows the lock; skip layout work otherwise.
    if (shell.drawerKey() === "projects") projects.syncProjectFormState();
  }

  /** The shared component's sr-only status is the announcement
   * surface for a truthful no-target next-input result. */
  function announceOverview(text: string): void {
    const status = shell.regions.runningMount.querySelector<HTMLElement>("[data-role='overview-status']");
    if (status !== null) status.textContent = text;
    else localStatus.raise("overview.announcement", { kind: "app" }, { text }, { key: LOCAL_KEYS.overview });
  }

  /** One project per tab — once the chat surface is live, this tab can
   * no longer switch projects in place. */
  function chatIsLive(): boolean {
    return chatView !== undefined || session.currentChatId !== undefined;
  }

  /** The Projects drawer, the recents catalog and the one-time
   * startup hint. `mount()` appends and registers the drawer before `show`. */
  const projects = createProjectsFeature({
    shell,
    localStatus,
    drawerHome,
    root: appRoot,
    session,
    chatView: () => chatView,
    chatIsLive,
    connectionIsLive: () => connectionFeature.connectionIsUsable(),
    postToHost,
    openDrawer: openShellDrawer,
    closeDrawer: restoreFocus => closeShellDrawer(restoreFocus),
    openLauncher: () => launcher.open(),
    renderChatEmpty: () => empty.render(),
    syncFilesProject: () => files.syncProject(),
    syncDuplicateAvailability: () => duplicate.syncAvailability(),
    applyLauncherCatalog: (projectId, entries) => launcher.applyCatalog(projectId, entries),
    refreshConfiguration: () => configuration.refresh(),
    applyConfigurationPreselect: () => configuration.applyPreselect(),
    settingsOpen: () => settings.isOpen(),
    requestSettingsRead: () => settings.requestRead(),
    setDisplay,
    clearLoadingConversation,
    rememberProject,
    lastProjectKey: LAST_PROJECT_KEY,
    relativeTimeLabel,
    freshBootstrap: () => tabLifecycle.freshBootstrap(),
    bootProjectHint: () => bootProjectHint,
  });
  projects.mount();

  const configuration = createConfigurationFeature({
    shell,
    drawerHome,
    session,
    postToHost,
    showRefusal: reason => projects.showRefusal(reason),
    refreshLauncher: () => projects.refreshLauncher(),
    openDrawer: openShellDrawer,
  });
  configuration.mount();

  const settings = createSettingsFeature({
    openReset: () => reset.open(),
    shell,
    drawerHome,
    session,
    postToHost,
    connectionIsLive: () => connectionFeature.connectionIsUsable(),
  });
  settings.mount();
  appearance.mountPanel(settings.settingsShell);
  notifications.mountPanel(settings.settingsShell);

  /** The request this document was opened with, captured before any
   * replaceState. It outranks the tab's stored project hint. */
  const bootProjectHint = new URLSearchParams(location.search).get("project");

  /** N-7: boot, the refresh restore, the clone-ticket and resume state, the
   * authorized handshake and the `tab/*` lifecycle frames. */
  const tabLifecycle = createTabLifecycleFeature({
    http: browserHttp,
    timers: browserTimers,
    sessionStorage,
    bootFragment: () => location.hash.slice(1),
    clearBootFragment: () => history.replaceState(null, "", location.pathname + location.search),
    setConnection: state => {
      shell.setConnection(state);
      chatView?.setConnectionLive(state === "live");
    },
    agentManagementOpen: () => shell.drawerKey() === "agent-management",
    localStatus,
    localDraft,
    bootProjectHint,
    lastChatKey: LAST_CHAT_KEY,
    lastProjectKey: LAST_PROJECT_KEY,
    session,
    socket: () => connection.socket,
    reconnect: () => connection.reconnect,
    setReconnect: machine => { connection.reconnect = machine; },
    chatMounted: () => chatView !== undefined,
    show,
    openSocket: () => connectionFeature.openSocket(),
    setDisplay,
    clearStoredChat,
    clearStoredProject,
    postToHost,
    applyConnectionGating: state => connectionFeature.applyConnectionGating(state),
    refreshQueueGating: () => connectionFeature.refreshQueueGating(),
    refreshFailedGating: () => failed.refreshGating(),
    resetTransientUi,
    clearProbeFailures: () => connectionFeature.clearProbeFailures(),
    noteReceiptsConnectionState: state => receipts.onConnectionState(state),
    filesConnectionRestored: () => files.connectionRestored(),
    showResumeEnded: (chatId, title) => receipts.showResumeEnded(chatId, title),
    forgetChat: chatId => files.forgetChat(chatId),
    refreshDuplicateButtonState: () => duplicate.refreshButtonState(),
    onCloneTicket: ticket => duplicate.onTicket(ticket),
    onCloneResult: (outcome, reason) => duplicate.onResult(outcome, reason),
    onCloneExpired: () => duplicate.onExpired(),
    renderPendingStrip: () => search.renderPendingStrip(),
    scheduleAckMeasure: () => ack.scheduleMeasure(),
    applySelectionState: (projectId, canonicalDir) => projects.applySelectionState(projectId, canonicalDir),
    loadLauncherAgents: projectId => projects.loadLauncherAgents(projectId, document.getElementById("project-message")),
    renderNoConversationSurface: () => projects.renderNoConversationSurface(),
    showRefusal: reason => projects.showRefusal(reason),
    applyConfigurationPreselect: () => configuration.applyPreselect(),
    refreshConfiguration: () => configuration.refresh(),
    settingsOpen: () => settings.isOpen(),
    requestSettingsRead: () => settings.requestRead(),
    noteDraft: (chatId, draft) => chatMount.noteDraft(chatId, draft),
    applyRestoredDraft: () => chatMount.applyRestoredDraft(),
  });

  /** Username/password sign-in (standalone only): success re-enters the same
   * authorized boot as a token redemption. */
  const login = createLoginFeature({
    shell,
    onSignedIn: () => {
      show("connecting");
      tabLifecycle.startAuthorized();
    },
  });
  login.mount();

  /** 7G: the shell's frame table, keyed by `t`. Exactly the tags each old
   * `handle*Message` guard accepted; an unlisted tag falls through to the chat
   * surface. `stage` preserves the old chain: Files ran after the presentation
   * suffix that every frame passes, so it is "late", never "early". 8F8: each
   * feature owns its slice; the spread order is the old literal order. */
  const SHELL_FRAME_HANDLERS: ReadonlyMap<string, ShellFrameHandler> = new Map<string, ShellFrameHandler>([
    ...tabLifecycle.frames,
    ...diagnostics.frames,
    ...stop.frames,
    ...receipts.frames,
    ...failed.frames,
    ...configuration.frames,
    ...settings.frames,
    ...reset.frames,
    ...files.frames,
  ]);




  /** 6.3: a relative "last opened"; the exact timestamp stays in `title`. */
  function relativeTimeLabel(value: string): string {
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) return value;
    return relativeTime(parsed, Date.now());
  }

  /** 6.1/UI-SPEC §10: the one no-conversation surface. It reads the live
   * catalog and selection through ctx at render time; no DOM state of its own. */
  const empty = createEmptySurfaceFeature({
    shell,
    session,
    preselection: () => projects.preselection(),
    catalogEntries: () => projects.catalogEntries(),
    recentRecords: () => projects.recentRecords(),
    directoryAvailable: directory => launcher.directoryAvailable(directory),
    openRecent: (projectId, trigger) => projects.openRecent(projectId, trigger),
    openLauncher: () => launcher.open(),
    openAgentManagement: () => configuration.open(),
    openDrawer: openShellDrawer,
    submitProjectDirectory: (input, button, message) => projects.submitProjectDirectory(input, button, message),
    relativeTimeLabel,
  });

  function welcome() {
    if (session.selection.kind === "present") {
      projects.adoptProjectSelection(session.selection.projectId, session.selection.canonicalDir);
      void projects.loadLauncherAgents(session.selection.projectId, null);
      if (chatView && shell.regions.launcher.hidden) shell.showSurface("chat");
      return;
    }
    root!.dataset.project = "";
    shell.setProject(undefined);
    duplicate.syncAvailability();
    if (chatView) {
      // the shared renderer owns the surface once mounted
      if (shell.regions.launcher.hidden) shell.showSurface("chat");
      return;
    }
    empty.render();
    shell.showSurface("empty");
    setDisplay("empty");
    // No chat is presented any more; a pending-switch line is stale.
    clearLoadingConversation();
  }

  function show(state: SurfaceState) {
    connection.state = state;
    shell.setState(state);
    projects.setAuthorized(state === "authorized");
    configuration.setAuthorized(state === "authorized");
    settings.setAuthorized(state === "authorized");
    if (state !== "unauthorized") login.close();
    if (state !== "authorized") {
      launcher.close(false);
      closeShellDrawer(false);
    }
    if (state === "authorized") configuration.applyPreselect();
    if (state === "authorized") {
      // 47-UI: the connection state itself carries no message; a restore or
      // switch sets its own truthful status afterwards.
      localStatus.clear(LOCAL_KEYS.connection);
      welcome();
      void projects.loadRecents().then(projects.applyInitialHint);
    }
    else {
      const passwordLogin = state === "unauthorized" && tabLifecycle.canPasswordLogin();
      if (passwordLogin) {
        // The sign-in form replaces the empty surface; #app keeps `data-state="unauthorized"`.
        shell.showSurface("login");
        setDisplay("empty");
      } else {
        // The frame survives an unauthorized/disconnected state; only the region
        // surfaces are emptied and the state is announced.
        shell.showSurface("empty");
        setDisplay(state === "connecting" ? "loading" : "empty");
      }
      // The connection sentences are one line's worth: a newer one replaces the older.
      localStatus.clear(LOCAL_KEYS.reconnecting);
      localStatus.clear(LOCAL_KEYS.unreachable);
      if (passwordLogin) {
        // The form is the surface; a stale connection sentence would contradict it.
        localStatus.clear(LOCAL_KEYS.connection);
        login.open(true);
      } else {
        // 47-UI: the live region carries operator copy, never the
        // raw internal state word.
        const code = state === "connecting"
          ? "connection.connecting" as const
          : state === "unauthorized" ? "connection.not-authorized" as const : "connection.disconnected" as const;
        localStatus.raise(code, { kind: "app" }, undefined, { key: LOCAL_KEYS.connection });
      }
    }
    search.renderPendingStrip();
    // The action is only usable on an authorized, project-bound tab.
    duplicate.syncAvailability();
  }
  function clearStoredChat(): void {
    try { sessionStorage.removeItem(LAST_CHAT_KEY); } catch { /* storage is a hint only */ }
  }
  function clearStoredProject(): void {
    try { sessionStorage.removeItem(LAST_PROJECT_KEY); } catch { /* storage is a hint only */ }
  }
  function rememberProject(projectId: string, canonicalDir: string): void {
    try {
      sessionStorage.setItem(LAST_PROJECT_KEY, JSON.stringify({ projectId, canonicalDir }));
    } catch { /* storage is a hint only */ }
  }
  function rememberChat(chatId: string): void {
    if (session.selection.kind !== "present") return;
    try {
      sessionStorage.setItem(LAST_CHAT_KEY, JSON.stringify({
        projectId: session.selection.projectId,
        canonicalDir: session.selection.canonicalDir,
        chatId,
      }));
    } catch { /* storage is a hint only */ }
  }

  /** The unload mark that makes this tab's context resumable.
   * sendBeacon survives the unload; a refused beacon falls back to a keepalive
   * fetch. Never carries draft or form text. */
  window.addEventListener("pagehide", (event) => {
    // Stop reporting clipboard results once the view can no longer carry
    // them. A page entering the back/forward cache is paused, not destroyed, and
    // is restored with this same document: disposing there would leave a dead
    // Agents view and a bridge that drops every intent.
    if (!event.persisted) {
      agentsBridge.dispose();
      agentsMount.dispose();
    }
    if (session.selection.kind !== "present") return;
    const token = readResumeToken(sessionStorage, session.selection.projectId);
    if (token === undefined) return;
    // Name this document's connection so a late beacon cannot mark a
    // context that a newer owner already holds.
    const body = JSON.stringify({
      projectId: session.selection.projectId,
      token,
      ...(tabLifecycle.ownTabId() === undefined ? {} : { tabId: tabLifecycle.ownTabId() }),
    });
    try {
      if (navigator.sendBeacon("/api/tab/pagehide", new Blob([body], { type: "application/json" }))) return;
    } catch { /* fall through to the keepalive request */ }
    try {
      void fetch("/api/tab/pagehide", {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body,
      });
    } catch { /* the page is going away; the beacon is best effort */ }
  });


  /** Q-7: consent, welcome, the superseded `show-chat` drop, the mount swap
   * and the refresh memory of the message pipeline. */
  const viewPresentation = createViewPresentationFeature({
    showChatSurface: () => shell.showSurface("chat"),
    display: () => shell.regions.chat.dataset.display as ChatDisplay | undefined,
    clearEndedSurfaces: () => {
      stop.stopEnded.hidden = true;
      stop.stopExpired.hidden = true;
      // A live root replaces the ended surface.
      shell.regions.resumeEnded.hidden = true;
      receipts.clearResumeEnded();
      // The host-confirmed chat supersedes an empty stopped-work surface;
      // retained work with remaining actions stays reachable.
      stop.stoppedWork.hidden = !stop.stoppedWorkHasAction();
    },
    navigation,
    chatMount,
    ack,
    launcher,
    stop,
    failed,
    projects,
    chatView: () => chatView,
    reconnect: () => connection.reconnect,
    session,
    rememberChat,
    clearStoredChat,
    welcome,
    setDisplay,
    clearLoadingConversation,
    applyShellSelection,
  });

  /** The one connection feature: sockets, session probe, gating and install. */
  const connectionFeature = createConnectionFeature({
    root,
    shell,
    session,
    connection,
    http: browserHttp,
    openClientSocket: openBrowserSocket,
    composerPresented: () => presentedComposer() !== null,
    showRefusedNotice: text => {
      const message = document.querySelector<HTMLElement>("#project-message");
      if (message === null) return;
      message.dataset.result = "refused";
      message.textContent = text;
    },
    chatView: () => chatView,
    receipts,
    localDraft,
    tabLifecycle,
    viewPresentation,
    navigation,
    search,
    ack,
    attention,
    launcher,
    duplicate,
    failed,
    diagnostics,
    chatHead,
    hostMessages,
    bridgeListeners,
    agentsListeners,
    overviewListeners,
    revisionHandoff,
    localStatus,
    SHELL_FRAME_HANDLERS,
    postToHost,
    show,
    applyShellSelection,
    clearStoredChat,
    announceOverview,
  });

  return { start: tabLifecycle.start, show };
}

/** The webpack entry: the DOM root is resolved here, never at module scope. */
export function start(): void {
  const root = document.getElementById("app");
  if (!root) throw new Error("Missing application root");
  const app = createApp(root);
  void app.start().catch(() => app.show("disconnected"));
}
