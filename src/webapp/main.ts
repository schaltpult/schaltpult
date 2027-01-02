import type { ClientCommand } from "../wire/clientCommands.js";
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
import { browserChime, browserNotifications, createNotificationsFeature } from "./features/notificationsFeature.js";
import { createAppearanceFeature } from "./features/appearanceFeature.js";
import type { PendingAuthority } from "../client/answerAuthority.js";
import { createAttentionFeature, PAGE_TITLE } from "./features/attentionFeature.js";
import { createConfigurationFeature } from "./features/configurationFeature.js";
import { createDiagnosticsFeature } from "./features/diagnosticsFeature.js";
import { createLauncherFeature } from "./features/launcherFeature.js";
import { createLoginFeature } from "./features/loginFeature.js";
import { createPaletteFeature } from "./features/paletteFeature.js";
import { createShortcutsFeature } from "./features/shortcutsFeature.js";
import { createReadAckFeature } from "./features/readAckFeature.js";
import { createReceiptsFeature } from "../client/receipts.js";
import { createChatsFilterFeature } from "./features/chatsFilterFeature.js";
import { createPendingRequestsFeature } from "./features/pendingRequestsFeature.js";
import { createDuplicateFeature } from "./features/duplicateFeature.js";
import { createDisplayModesFeature } from "./features/displayModesFeature.js";
import { createFailedWorkFeature } from "./features/failedWorkFeature.js";
import { createChatSidebarFeature, type ChatSidebarFeature } from "./features/chatSidebarFeature.js";
import { mountLeftPaneFeature } from "./features/leftPaneFeature.js";
import { createFilesFeature } from "./features/filesFeature.js";
import { createSettingsFeature } from "./features/settingsFeature.js";
import { createResetFeature } from "./features/resetFeature.js";
import { createStopFeature } from "./features/stopFeature.js";
import { createViewPresentationFeature } from "../client/viewPresentation.js";
import { createRevisionHandoff } from "../client/revisionHandoff.js";
import { createChatHeadFeature } from "./features/chatHeadFeature.js";
import { createChatMountFeature, type ChatView } from "./features/chatMountFeature.js";
import { createCommandBridge, type LocalHostMessage } from "../client/commandBridge.js";
import { createEmptySurfaceFeature } from "./features/emptySurfaceFeature.js";
import { createProjectsFeature } from "./features/projectsFeature.js";
import { createTabLifecycleFeature } from "../client/tabLifecycle.js";
import { isImeComposing } from "../webview/ime.js";
import { pressed } from "../webview/shortcuts.js";
import type { ChatDisplay } from "../client/ackGate.js";
import { createHostMessageFeed } from "../client/hostMessages.js";
import type { ShellFrameHandler, ShellFrames } from "../client/frameHandler.js";
import { icon } from "../webview/icons.js";
import { readResumeToken } from "../client/resumeToken.js";
import type { SwitchTarget } from "../client/switchTarget.js";
import { clearChatHint, clearProjectHint, writeChatHint, writeProjectHint } from "../client/tabHints.js";
import { asksForProject, bootTarget, clearBootAddress } from "./bootTarget.js";
import { resumeBeaconBody, sendResumeBeacon, type ResumeBeaconTransport } from "./resumeBeacon.js";
import { safeGet, safeSet } from "./safeStorage.js";
import { createProjectSwitchFeature } from "./features/projectSwitchFeature.js";
import { createConnectionRecord } from "../client/connection.js";
import type { SurfaceState } from "../client/ports.js";
import { createAppScope, type Feature } from "./appScope.js";
import { holdPicture, startPage, type Handover, type Page, type PageApp } from "./page.js";
import { createInputRound, waitingEntries } from "../client/nextInput.js";
import { createRunningGroupsFeature } from "./features/runningGroupsFeature.js";
import { createFoldStore } from "./foldStorage.js";
import { otherProjects } from "../agentOverview/agentGroups.js";
import { projectDisplayName } from "./projectName.js";
import { createAgentProjects, createAgentsMemory } from "../client/agentProjects.js";
import { createProjectBranch } from "../client/projectBranch.js";
import { createProjectWorktrees } from "../client/projectWorktrees.js";
import { createProjectGit } from "../client/projectGit.js";
import { gitCountsInWords, gitLine } from "../presentation/uncommittedChanges.js";
import { createProjectFeed } from "../client/projectFeed.js";
import { createAgentProjectsFeature } from "./features/agentProjectsFeature.js";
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
import { withBuildCheck } from "../client/buildCheck.js";
import { fieldsOf } from "../util/guards.js";
import type { ViewSessionState } from "../client/viewSessionState.js";
import type { CatalogPort, ConnectionPort, DrawerPort, HostPort, ViewPort } from "./featurePorts.js";

type ConnectionFeature = ReturnType<typeof createConnectionFeature>;

export type WebappApp = PageApp & { show(state: SurfaceState): void };

/** The composition root: builds the shell and every feature, then exposes the
 * boot entry. Nothing here runs at import time. */
export function createApp(root: HTMLElement, page?: Page, handover?: Handover): WebappApp {
  const scope = createAppScope();
  /** Set while the chat of another project is on its way. */
  let opening = handover;
  let resolvePresented: () => void = () => {};
  const presented = new Promise<void>(resolve => { resolvePresented = resolve; });
  function settlePresented(): void {
    opening = undefined;
    delete root.dataset.opening;
    resolvePresented();
  }
  /** The non-null view for closures: control-flow narrowing of `root` does not
   * cross a function boundary. */
  const appRoot: HTMLElement = root;
  /** 7.1/7.2, round 2: the appearance choice is per-browser and applied before
   * the shell mounts. The theme is also read by the served document's pre-paint
   * bootstrap; Mocha and Compact are the defaults, so both calls are idempotent
   * there. "System" resolves through the OS media query and stays live. */
  const appearance = createAppearanceFeature({ appRoot, systemPrefersDark, applyTheme, applyDensity });
  appearance.begin();
  const foldStore = createFoldStore(browserStorage());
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
  /** Assigned once the last feature is built; the facade below reads it late. */
  let connectionFeature: ConnectionFeature | undefined;
  function connectionFeatureNow(): ConnectionFeature {
    if (connectionFeature === undefined) throw new Error("connection feature read before construction");
    return connectionFeature;
  }
  /** Built once the frames and the git branch have a source. */
  let sidebar: ChatSidebarFeature | undefined;
  const shell = createShell({
    root,
    on: {
      onOpenDrawer: (key: DrawerKey) => openShellDrawer(key),
      onOpenShortcuts: () => shortcuts.open(),
      onRightChange: () => sidebar?.rightChanged(),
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
          if (open) escapeStack.open("messages", () => shell.messages.close());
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
        if (open) escapeStack.open("menu", () => shell.closeViewMenu(true));
        else escapeStack.close("menu");
      },
      onToggleFold: id => {
        // An open filter shows a folded pane: folding it starts with the filter.
        const filter = id === "agents" ? agentGroups.box : chatsFilter;
        if (filter?.isOpen() === true) {
          filter.close();
          if (foldStore.current().has(id)) return;
        }
        foldStore.toggle(id);
      },
    },
  });
  shell.setFolds(foldStore.current());
  foldStore.subscribe(folds => shell.setFolds(folds));
  /** One instance of each shared port; features compose what they need. */
  const viewPort: ViewPort = { shell, session, escapeStack };
  const hostPort: HostPort = { postToHost };
  const connectionPort: ConnectionPort = {
    connectionState: () => connection.state,
    connectionIsLive: () => connectionFeatureNow().connectionIsLive(),
    connectionIsUsable: () => connectionFeatureNow().connectionIsUsable(),
    socketOpen: () => connectionFeatureNow().socketOpen(),
    lastOverviewSnapshot: () => connection.lastOverviewSnapshot,
  };
  const catalogPort: CatalogPort = {
    recentRecords: () => projects.recentRecords(),
    catalogEntries: () => projects.catalogEntries(),
    launcherEntries: entries => projects.launcherEntries(entries),
  };
  const drawerPort: DrawerPort = { openDrawer: openShellDrawer, closeDrawer: closeShellDrawer };
  /** Host-owned messages (the host MessageCenter) live in the window's bar next to the local ones. */
  const hostMessages = createHostMessageFeed(shell.messages, () => Date.now());
  /** The browser's own facts (connection, the local clone ticket) raise here (4C). */
  const localStatus = createLocalStatus(shell.messages);
  /** Every request of this app also tells whether the server is of its build. */
  const http = withBuildCheck(scope.http, { localStatus, code: "connection.page-other-build" });
  /** The one `Reconnecting…` sentence (the reconnect machine owns its line). */
  const RECONNECTING_STATUS = messageText("connection.reconnecting");
  // One thin strip above the transcript while the socket is held for
  // a retry. The shell root already carries `data-connection`; CSS owns the
  // visibility, so the strip cannot disagree with the reconnect machine.
  mountLeftPaneFeature({ shell, storage: browserStorage(), signal: scope.signal });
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
    ...viewPort,
    ...hostPort,
    ...drawerPort,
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
    pendingRequests.renderPendingStrip();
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
    ...viewPort,
    ...hostPort,
    signal: scope.signal,
    reconnectState: () => connection.reconnect?.state(),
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
    ...viewPort,
    ...connectionPort,
    socket: () => connection.socket,
    flushChatAnchor: () => chatView?.flushAnchor(),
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
    navigation,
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
  // The address names a project, and maybe a chat of it. With a chat, or in a
  // sign-in link, that is where to go; otherwise the project is only suggested.
  const boot = bootTarget(location.search, location.hash, sessionStorage);
  const choosesProject = asksForProject(location.search);
  const switchTarget = boot.target;
  if (boot.fromAddress) clearBootAddress(history, location);
  // Answer authority learned from the host's interaction facts — the
  // typed wire owner id and the owning generation, echoed verbatim on answer.
  // The same facts carry the host-pushed URL target for the gesture-bound
  // opener; a URL is never sent back to the host.
  const pendingAuthority = new Map<string, PendingAuthority>(); // chatId → facts


  let groupsReady = false;
  const attention = createAttentionFeature({
    ...viewPort,
    ...hostPort,
    pendingAuthority,
    navigation,
    waiting: () => groupsReady ? { own: runningGroups.model().waiting - runningGroups.model().waitingElsewhere, elsewhere: runningGroups.model().waitingElsewhere } : { own: 0, elsewhere: 0 },
    nextElsewhere: () => nextElsewhere(),
  });
  attention.mount();

  const launcher = createLauncherFeature({
    ...viewPort,
    ...hostPort,
    ...connectionPort,
    ...catalogPort,
    ...drawerPort,
    navigation,
    loadLauncherAgents: (projectId, message) => projects.loadLauncherAgents(projectId, message),
    scopeForAgent: agentKey => configuration.scopeForAgent(agentKey),
    chatView: () => chatView,
    setDisplay,
    clearLoadingConversation,
    openAgentManagement: () => configuration.open(),
  });
  launcher.mount();

  const stop = createStopFeature({
    ...viewPort,
    ...hostPort,
    applyShellSelection,
    forgetDisplayedChild: ack.forgetDisplayedChild,
    setDisplay,
    clearStoredChat,
    clearLoadingConversation,
    announce: text => failed.announce(text),
    endReceiptOwner: chatId => receipts.endOwner(chatId),
    forgetChat: chatId => files.forgetChat(chatId),
    retireChatView: () => chatMount.retireStopped(),
    resumeEndedTitle: () => receipts.resumeEndedTitle(),
  });
  stop.mount();

  const failed = createFailedWorkFeature({
    ...viewPort,
    ...hostPort,
    ...connectionPort,
    recoveredText: () => stop.recoveredText(),
    stoppedChatId: () => stop.stoppedChatId(),
    presentedComposer,
    requestRootActivation,
    deliverLocal,
    renderRecovered: message => stop.renderRecovered(message),
  });
  failed.mount();
  receipts.mount();

  const diagnostics = createDiagnosticsFeature({
    ...viewPort,
    ...hostPort,
    ...connectionPort,
    ...catalogPort,
    drawerHome,
    browserActions,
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
    escapeStack.open("drawer", () => closeShellDrawer(true));
    shell.openDrawer(key);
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

  function closeShellDrawer(restoreFocus = true, reason: "close" | "widen" = "close"): void {
    const key = shell.drawerKey();
    if (key === undefined) return;
    escapeStack.close("drawer");
    shell.closeDrawer(restoreFocus, reason);
    // A programmatic widening crossing always returns focus to the
    // Files toggle, never to whatever happened to be active when it opened.
    if (reason === "widen" && key === "files") (shell.rightTab() === "chat" ? shell.regions.sidebarToggle : shell.regions.filesToggle).focus();
    ack.scheduleMeasure();
  }

  /** The pending-request strip: its own surface from the same roots snapshot. */
  const pendingRequests = createPendingRequestsFeature({
    ...viewPort,
    ...hostPort,
    ...connectionPort,
    otherProjects: () => otherProjects(projectFeed.state().groups, session.selection.kind === "present" ? session.selection.projectId : undefined),
    openOther: target => runningGroups.pane.open(target),
    setPendingStripFocusChatId: next => { connection.pendingStripFocusChatId = next; },
    requestRootActivation,
    closeLauncher: restoreFocus => launcher.close(restoreFocus),
  });

  /** Going to a chat leaves the open launcher, also when that chat is behind it already. */
  function leaveLauncher(): void {
    if (escapeStack.isOpen("launcher")) launcher.close(false);
  }

  /** The one zero-ACP activation path — a card click, a search
   * result and a strip row all record the navigation epoch and post this intent.
   * Nothing here answers, launches, closes or sends a session frame. */
  function requestRootActivation(chatId: string): boolean {
    // Not "live": in a project that shows no chat yet, this makes it live.
    if (!connectionPort.connectionIsUsable()) return false;
    leaveLauncher();
    navigation.request(chatId);
    postToHost({ command: "overview/activate", chatId });
    return true;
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

  const shortcuts = createShortcutsFeature({ signal: scope.signal, escapeStack });
  const palette = createPaletteFeature({
    ...viewPort,
    ...connectionPort,
    ...catalogPort,
    ...drawerPort,
    openShortcuts: () => shortcuts.open(),
    signal: scope.signal,
    otherProjects: () => otherProjects(projectFeed.state().groups, session.selection.kind === "present" ? session.selection.projectId : undefined),
    openOther: target => runningGroups.pane.open(target),
    openReset: () => reset.open(),
    chatIsLive,
    openSavedPrompts: () => chatView?.openSavedPrompts(),
    requestRootActivation,
    openRecent: projectId => projects.openRecent(projectId),
    openLauncher: sourceChatId => launcher.open(sourceChatId),
    selectLauncherAgent: (agentKey, card) => launcher.selectAgent(agentKey, card),
    focusLauncherChoice: () => launcher.focusChoice(),
    setThemeChoice: next => appearance.setThemeChoice(next),
  });
  palette.mount();

  document.addEventListener("keydown", event => {
    if (isImeComposing(event)) return;
    if (!pressed("close", event)) return;
    const surface = escapeStack.topmost();
    if (surface === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const closeTopmost = escapeStack.topmostClose();
    // A reserved surface opened without a callback (rename/confirm) is dropped
    // so it cannot pin Escape.
    if (closeTopmost === undefined) escapeStack.close(surface);
    else closeTopmost();
  }, { signal: scope.signal });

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
  function postToHost(message: ClientCommand): void {
    if (scope.disposed()) return;
    commandBridge.postToHost(message);
  }

  /** Deliver a host-shaped message to the mounted renderer without a
   * server round-trip (the local URL-open failure path). */
  function deliverLocal(message: LocalHostMessage): void {
    commandBridge.deliverLocal(message);
    chatMount.noteAnswer(message);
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
    post: message => {
      if (agentProjects.passesOwn(message)) postToHost(message);
    },
    actions: browserActions,
    openAgentManagement: () => configuration.open(),
  });
  const agentsMemory = handover?.agents ?? createAgentsMemory();
  /** The server has bound this connection to the project. */
  let attached = false;
  const agentProjects = createAgentProjects({
    memory: agentsMemory,
    isOwnReady: () => attached && connectionPort.connectionIsUsable(),
    sendOwn: postToHost,
    http, timers: scope.timers, openSocket: scope.openSocket,
    openProjectId: () => session.selection.kind === "present" ? session.selection.projectId : opening?.projectId,
    changed: agentsChanged,
    opened: target => goToProject(target),
  });
  const watchedProject = {
    http, timers: scope.timers,
    projectId: () => session.selection.kind === "present" && document.visibilityState === "visible" ? session.selection.projectId : undefined,
  };
  const showBranch = (): void => {
    const status = projectGit.status();
    const branch = projectBranch.text();
    shell.setBranch(branch === undefined ? undefined : { line: gitLine(branch, status), words: [branch, gitCountsInWords(status)].filter(text => text !== "").join(", ") });
  };
  const gitListeners = createEmitter<[]>();
  const projectGit = createProjectGit({
    ...watchedProject,
    changed: () => {
      showBranch();
      const status = projectGit.status();
      files.setGitChanges(status?.state === "ready" ? status.files : []);
      gitListeners.emit();
      sidebar?.refresh();
    },
  });
  const worktreeListeners = createEmitter<[]>();
  const projectWorktrees = createProjectWorktrees({
    http,
    // Also while the tab is hidden: the answer belongs to what the user asked before.
    projectId: () => session.selection.kind === "present" ? session.selection.projectId : undefined,
    changed: () => worktreeListeners.emit(),
  });
  const projectBranch = createProjectBranch({ ...watchedProject, changed: () => { showBranch(); sidebar?.refresh(); } });
  sidebar = createChatSidebarFeature({
    ...viewPort,
    ...hostPort,
    signal: scope.signal, files, storage: browserStorage(),
    foldStore,
    card: chatId => connection.lastOverviewSnapshot === undefined ? undefined : cardById(connection.lastOverviewSnapshot.cards, chatId),
    branch: () => projectBranch.text(),
    git: projectGit.status,
    openChanges: path => chatView?.openUncommitted(path),
    goToRow: (rowId, terminalId) => chatView?.goToRow(rowId, terminalId) === true,
    closeDrawer: () => closeShellDrawer(false),
  });
  bridgeListeners.on(frame => { if (typeof frame === "object" && frame !== null) sidebar?.noteFrame(frame as Record<string, unknown>); });
  document.addEventListener("visibilitychange", () => { projectBranch.refresh(); projectGit.refresh(); }, { signal: scope.signal });
  let chatsFilter: ReturnType<typeof createChatsFilterFeature> | undefined;
  let ownAgents: AgentsSnapshot | undefined;
  function agentsChanged(): void {
    agentGroups.render();
    const { snapshot } = agentProjects.own();
    if (snapshot === undefined || snapshot === ownAgents) return;
    ownAgents = snapshot;
    agentsListeners.emit(snapshot);
    agentGroups.filterOwn(agentsMount.view);
  }
  const agentGroups = createAgentProjectsFeature({
    root: shell.regions.agentsMount,
    projects: agentProjects,
    actions: browserActions,
    memory: agentsMemory,
    filterButton: shell.regions.agentsFilter,
    filterChanged: open => shell.setFilterOpen("agents", open),
    openProject: () => {
      const { selection } = session;
      return selection.kind !== "present" ? opening
        : { projectId: selection.projectId, name: projectDisplayName(projects.recentRecords(), selection.projectId, selection.canonicalDir) };
    },
  });
  const agentsMount = mountAgentsView({
    root: agentGroups.own,
    scrollHost: agentGroups.scrollHost,
    filterBox: false,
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

  /** The shared Chats (overview) component mounts once in the rail; the
   * server snapshot reaches it through this adapter (no renderer fork). */
  const overviewListeners = createEmitter<[OverviewSnapshot]>({ snapshot: false });
  const notifications = createNotificationsFeature({
    storage: browserStorage(),
    api: browserNotifications(),
    chime: browserChime(),
    inFront: () => document.visibilityState === "visible" && document.hasFocus(),
    openChat: (projectId, chatId) => (page?.openChat ?? openChat)(projectId, chatId),
  });
  function openChat(projectId: string, chatId: string): void {
    if (session.selection.kind === "present" && session.selection.projectId === projectId) requestRootActivation(chatId);
    else runningGroups.pane.open({ projectId, chatId });
  }
  const projectFeed = createProjectFeed(() => {
    groupsChanged();
    agentProjects.noteProjects((projectFeed.state().groups ?? []).map(group => group.projectId));
    chatsFilter?.apply();
    pendingRequests.renderPendingStrip();
  }, handover?.groups);
  function groupsChanged(): void {
    runningGroups.refresh();
    agentGroups.render();
    attention.render();
    notifications.observe(runningGroups.model());
  }
  const runningGroups = createRunningGroupsFeature({
    storage: browserStorage(),
    sessionStorage,
    session,
    feed: projectFeed,
    follows: handover !== undefined,
    cards: () => connection.lastOverviewSnapshot?.cards,
    projectName: (projectId, canonicalDir) => projectDisplayName(projects.recentRecords(), projectId, canonicalDir),
    openLauncher: () => launcher.open(),
    switchProject: goToProject,
  });
  groupsReady = true;
  const inputRound = createInputRound(sessionStorage);
  /** The next chat or subagent that waits, over all projects. False: nothing
   * waits elsewhere, and the host chooses within this project as ever. */
  function nextElsewhere(): boolean {
    const model = runningGroups.model();
    if (!model.current || model.waitingElsewhere === 0) return false;
    const { selection, currentChatId: chatId, currentChildId: childId } = session;
    const displayed = selection.kind !== "present" || chatId === undefined ? undefined
      : { projectId: selection.projectId, chatId, ...(childId === undefined ? {} : { childId }) };
    const next = inputRound.next(waitingEntries(model), displayed);
    if (next === undefined) return false;
    if (selection.kind !== "present" || next.projectId !== selection.projectId) runningGroups.pane.open(next);
    else pendingRequests.openPendingRequest(next.chatId, next.childId);
    return true;
  }
  /** Leave for another project; the user hears why when that fails. */
  function goToProject(target: SwitchTarget): void {
    void projectSwitch.switchProject(target).then(outcome => {
      if (outcome.kind === "refused") projects.showRefusal(outcome.reason);
    });
  }
  let launcherNext = switchTarget?.launcher === true;
  overviewListeners.on(() => {
    groupsChanged();
    sidebar?.refresh();
    if (!launcherNext) return;
    launcherNext = false;
    // The first list arrives with the chat this tab showed here last.
    scope.timers.schedule(0, () => launcher.open());
  });
  const overviewMount = mountOverviewView({
    groups: runningGroups.pane,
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
        } else if (command === "overview/select-child") {
          leaveLauncher();
        } else if (command === "overview/next-input") {
          if (nextElsewhere()) return;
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
  chatsFilter = createChatsFilterFeature({
    region: shell.regions.running,
    rows: shell.regions.runningMount,
    button: shell.regions.runningFilter,
    view: overviewMount.view,
    memory: agentsMemory,
    changed: open => shell.setFilterOpen("chats", open),
  });
  overviewListeners.on(() => chatsFilter?.apply());

  // Severity glyphs on the Running rows point at the bar; the bar's own changes
  // (see `onChange` above) and the rail's re-renders keep them current.
  pointers = createMessagePointers({ messages: () => shell.messages.entries(), rows: shell.regions.runningMount });
  pointers.sync();

  /** The delivery, rejected-work and failed-work forms stay; the bar points at them. */
  const sectionMessages = createSectionMessages({ shell, session });

  /** The chat renderer mount and its switch/retire lifecycle. */
  const chatMount = createChatMountFeature({
    ...viewPort,
    ...hostPort,
    focusFirstChat: switchTarget !== undefined && switchTarget.launcher !== true,
    bridge: bridgeListeners,
    browserActions,
    chatView: () => chatView,
    setChatView: next => { chatView = next; },
    revisions,
    setDisplay,
    openLauncher: sourceChatId => launcher.open(sourceChatId),
    uncommitted: { ...projectGit, subscribe: run => gitListeners.on(run) },
    worktrees: {
      ...projectWorktrees, offered: projectGit.offered,
      subscribe(run) {
        const ends = [gitListeners.on(run), worktreeListeners.on(run)];
        return () => { for (const end of ends) end(); };
      },
      rename: (chatId, title) => hostPort.postToHost({ command: "overview/rename", chatId, title }),
    },
    localStatus,
    storage: browserStorage(),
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
    sidebar?.refresh();
    // The presented root's own requests are never strip rows.
    pendingRequests.renderPendingStrip();
    // The form sections point at the presented chat (setSelection refreshed the bar's view).
    sectionMessages.sync();
    // Only the open Projects drawer shows the lock; skip layout work otherwise.
    if (shell.drawerKey() === "projects") projects.syncProjectFormState();
  }

  /** The shared component's sr-only status is the announcement
   * surface for a truthful no-target next-input result. */
  function announceOverview(text: string): void {
    const status = shell.regions.runningMount.querySelector<HTMLElement>("[data-role='overview-status']");
    // Nothing in a hidden pane is read out.
    if (status !== null && !shell.sizes().railHidden) status.textContent = text;
    else localStatus.raise("overview.announcement", { kind: "app" }, { text }, { key: LOCAL_KEYS.overview });
  }

  /** One project per tab — once the chat surface is live, this tab can
   * no longer switch projects in place. */
  function chatIsLive(): boolean {
    return chatView !== undefined || session.currentChatId !== undefined;
  }

  /** The Projects drawer, the recents catalog and the one-time
   * startup hint. `mount()` appends and registers the drawer before `show`. */
  function sideLists(): { agents: HTMLElement; running: HTMLElement } {
    const { runningMount } = shell.regions;
    return { agents: agentGroups.scrollHost, running: runningMount.querySelector<HTMLElement>(".overview-groups") ?? runningMount };
  }
  function handoverTo({ projectId, chatId }: SwitchTarget, canonicalDir: string): Handover {
    const { groups } = projectFeed.state();
    const recents = projects.recentRecords();
    const chatTitle = groups?.find(group => group.projectId === projectId)?.cards.find(card => card.chatId === chatId)?.title;
    const { agents, running } = sideLists();
    return {
      projectId, canonicalDir, name: projectDisplayName(recents, projectId, canonicalDir),
      ...(chatTitle === undefined ? {} : { chatTitle }),
      groups, recents, agents: agentsMemory, passwordLogin: tabLifecycle.canPasswordLogin(),
      scroll: { agents: agents.scrollTop, running: running.scrollTop },
    };
  }
  const projectSwitch = createProjectSwitchFeature({
    http,
    storage: sessionStorage,
    session,
    connectionIsUsable: connectionPort.connectionIsUsable,
    hasUnsavedEdits: () => configuration.hasUnsavedEdits() || settings.hasUnsavedEdits(),
    confirm: question => window.confirm(question),
    flushChatAnchor: () => chatView?.flushAnchor(),
    holdInput() {
      const { chat } = shell.regions;
      const focused = document.activeElement;
      chat.inert = true;
      return () => {
        chat.inert = false;
        if (focused instanceof HTMLElement && chat.contains(focused)) focused.focus();
      };
    },
    release: projectId => connectionFeatureNow().release(projectId),
    rememberProject,
    forgetStoredChat() {
      const stored = safeGet(sessionStorage, LAST_CHAT_KEY);
      clearStoredChat();
      return () => {
        if (stored !== null) safeSet(sessionStorage, LAST_CHAT_KEY, stored);
      };
    },
    restart: (target, canonicalDir) => {
      markResumable();
      if (page === undefined) location.reload();
      else page.restart(handoverTo(target, canonicalDir));
    },
  });

  const projects = createProjectsFeature({
    ...viewPort,
    ...hostPort,
    ...connectionPort,
    ...drawerPort,
    http,
    localStatus,
    drawerHome,
    root: appRoot,
    chatView: () => chatView,
    chatIsLive,
    /** A tab that showed this project before gets that place back. */
    leavesProjectFor: projectId => session.selection.kind === "present" && session.selection.projectId !== projectId
      && (chatIsLive() || readResumeToken(sessionStorage, projectId) !== undefined),
    switchProject: target => projectSwitch.switchProject(target),
    openLauncher: () => launcher.open(),
    renderChatEmpty: () => empty.render(),
    syncFilesProject: () => { files.syncProject(); projectBranch.refresh(); projectGit.refresh(); },
    syncDuplicateAvailability: () => duplicate.syncAvailability(),
    applyLauncherCatalog: (projectId, entries) => launcher.applyCatalog(projectId, entries),
    refreshConfiguration: () => configuration.refresh(),
    applyConfigurationPreselect: () => configuration.applyPreselect(),
    settingsOpen: () => settings.isOpen(),
    requestSettingsRead: () => settings.requestRead(),
    setDisplay,
    clearLoadingConversation,
    rememberProject,
    relativeTimeLabel,
    bootProjectHint: () => bootProjectHint,
    ...(handover === undefined ? {} : { knownRecents: handover.recents }),
  });
  projects.mount();

  const configuration = createConfigurationFeature({
    ...viewPort,
    ...hostPort,
    ...drawerPort,
    http,
    drawerHome,
    showRefusal: reason => projects.showRefusal(reason),
    refreshLauncher: () => projects.refreshLauncher(),
  });
  configuration.mount();

  const settings = createSettingsFeature({
    ...viewPort,
    ...hostPort,
    ...connectionPort,
    openReset: () => reset.open(),
    http,
    drawerHome,
  });
  settings.mount();
  appearance.mountPanel(settings.settingsShell);
  notifications.mountPanel(settings.settingsShell);
  runningGroups.mountPanel(settings.settingsShell);

  /** The request this document was opened with, captured before any
   * replaceState. It outranks the tab's stored project hint. */
  const bootProjectHint = boot.projectHint;

  /** N-7: boot, the refresh restore, the clone-ticket and resume state, the
   * authorized handshake and the `tab/*` lifecycle frames. */
  const tabLifecycle = createTabLifecycleFeature({
    http,
    timers: scope.timers,
    sessionStorage,
    bootFragment: () => location.hash.slice(1),
    clearBootFragment: () => history.replaceState(null, "", location.pathname + location.search),
    setConnection: state => {
      shell.setConnection(state);
      // The transcript follows the view frame at once.
      if (state === "live") {
        scope.timers.schedule(50, settlePresented);
        agentProjects.ownReady();
      } else attached = false;
      chatView?.setConnectionLive(state === "live");
    },
    agentManagementOpen: () => shell.drawerKey() === "agent-management",
    localStatus,
    localDraft,
    bootProjectHint,
    ...(handover === undefined ? {} : { passwordLogin: handover.passwordLogin }),
    ...(switchTarget === undefined ? {} : { switchTarget }),
    onAuthorized: (ws, features) => {
      projectFeed.connected(ws, features);
      agentProjects.connected(features);
    },
    openLastProject: choosesProject ? () => {} : () => { void recentsListed.then(projects.openLast); },
    onAttached: () => { attached = true; agentProjects.ownReady(); },
    lastChatKey: LAST_CHAT_KEY,
    lastProjectKey: LAST_PROJECT_KEY,
    session,
    socket: () => connection.socket,
    reconnect: () => connection.reconnect,
    setReconnect: machine => { connection.reconnect = machine; },
    chatMounted: () => chatView !== undefined,
    show,
    openSocket: () => connectionFeatureNow().openSocket(),
    setDisplay,
    clearStoredChat,
    clearStoredProject,
    postToHost,
    applyConnectionGating: state => connectionFeatureNow().applyConnectionGating(state),
    refreshFailedGating: () => failed.refreshGating(),
    resetTransientUi,
    clearProbeFailures: () => connectionFeatureNow().clearProbeFailures(),
    noteReceiptsConnectionState: state => receipts.onConnectionState(state),
    filesConnectionRestored: () => files.connectionRestored(),
    showResumeEnded: (chatId, title) => receipts.showResumeEnded(chatId, title),
    forgetChat: chatId => files.forgetChat(chatId),
    refreshDuplicateButtonState: () => duplicate.refreshButtonState(),
    onCloneTicket: ticket => duplicate.onTicket(ticket),
    onCloneResult: (outcome, reason) => duplicate.onResult(outcome, reason),
    onCloneExpired: () => duplicate.onExpired(),
    renderPendingStrip: () => pendingRequests.renderPendingStrip(),
    scheduleAckMeasure: () => ack.scheduleMeasure(),
    applySelectionState: (projectId, canonicalDir) => {
      projects.applySelectionState(projectId, canonicalDir);
      runningGroups.refresh();
    },
    loadLauncherAgents: projectId => projects.loadLauncherAgentsReporting(projectId),
    renderNoConversationSurface: () => { settlePresented(); projects.renderNoConversationSurface(); },
    showRefusal: reason => { settlePresented(); projects.showRefusal(reason); },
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
    http,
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
  const SHELL_FRAME_HANDLERS: ShellFrames = new Map<string, ShellFrameHandler>([
    ...tabLifecycle.frames,
    ...projectFeed.frames,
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
    ...viewPort,
    ...catalogPort,
    ...drawerPort,
    preselection: () => projects.preselection(),
    directoryAvailable: directory => launcher.directoryAvailable(directory),
    openRecent: (projectId, trigger) => projects.openRecent(projectId, trigger),
    openLauncher: () => launcher.open(),
    openAgentManagement: () => configuration.open(),
    submitProjectDirectory: (input, button, message) => projects.submitProjectDirectory(input, button, message),
    relativeTimeLabel,
    opening: () => opening,
  });

  function welcome() {
    if (session.selection.kind === "present") {
      projects.adoptProjectSelection(session.selection.projectId, session.selection.canonicalDir);
      void projects.loadLauncherAgents(session.selection.projectId, null);
      if (chatView && shell.regions.launcher.hidden) shell.showSurface("chat");
      return;
    }
    root!.dataset.project = "";
    if (opening === undefined) delete root!.dataset.opening;
    else root!.dataset.opening = opening.projectId;
    shell.setProject(opening === undefined ? undefined : { name: opening.name, path: opening.canonicalDir });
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

  let recentsListed: Promise<void> = Promise.resolve();
  function show(state: SurfaceState) {
    connection.state = state;
    if (state === "unauthorized" || state === "disconnected") settlePresented();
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
      recentsListed = projects.loadRecents().then(projects.applyInitialHint);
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
    pendingRequests.renderPendingStrip();
    // The action is only usable on an authorized, project-bound tab.
    duplicate.syncAvailability();
  }
  function clearStoredChat(): void {
    clearChatHint(sessionStorage, LAST_CHAT_KEY);
  }
  function clearStoredProject(): void {
    clearProjectHint(sessionStorage, LAST_PROJECT_KEY);
  }
  function rememberProject(projectId: string, canonicalDir: string): void {
    writeProjectHint(sessionStorage, { projectId, canonicalDir }, LAST_PROJECT_KEY);
  }
  function rememberChat(chatId: string): void {
    if (session.selection.kind !== "present") return;
    writeChatHint(sessionStorage, {
      projectId: session.selection.projectId,
      canonicalDir: session.selection.canonicalDir,
      chatId,
    }, LAST_CHAT_KEY);
  }

  /** The unload mark that makes this tab's context resumable.
   * sendBeacon survives the unload; a refused beacon falls back to a keepalive
   * fetch. Never carries draft or form text. */
  const resumeBeaconTransport: ResumeBeaconTransport = {
    sendBeacon: (url, data) => navigator.sendBeacon(url, data),
    fetch: (url, init) => fetch(url, init),
  };
  window.addEventListener("pagehide", (event) => {
    // A page entering the back/forward cache is paused, not destroyed, and is
    // restored with this same document: disposing there would leave a dead app.
    if (!event.persisted) {
      agentsBridge.dispose();
      agentsMount.dispose();
    }
    // A scroll is reported when it comes to rest; a refresh right after it would
    // bring back the place before.
    chatView?.flushAnchor();
    markResumable();
  }, { signal: scope.signal });
  function markResumable(): void {
    if (session.selection.kind !== "present") return;
    const token = readResumeToken(sessionStorage, session.selection.projectId);
    if (token === undefined) return;
    sendResumeBeacon(resumeBeaconBody(session.selection.projectId, token, tabLifecycle.ownTabId()), resumeBeaconTransport);
  }


  /** Q-7: consent, welcome, the superseded `show-chat` drop, the mount swap
   * and the refresh memory of the message pipeline. */
  const viewPresentation = createViewPresentationFeature({
    showChatSurface: () => shell.showSurface("chat"),
    display: () => shell.regions.chat.dataset.display as ChatDisplay | undefined,
    clearEndedSurfaces: () => {
      // A live root replaces the ended surface.
      shell.regions.resumeEnded.hidden = true;
      receipts.clearResumeEnded();
      stop.onChatSurface();
    },
    navigation,
    chatMount,
    ack,
    launcher,
    stop,
    failed,
    projects,
    chatView: () => chatView,
    session,
    rememberChat,
    clearStoredChat,
    welcome: () => { settlePresented(); welcome(); },
    setDisplay,
    clearLoadingConversation,
    applyShellSelection,
  });

  /** The one connection feature: sockets, session probe, gating and install. */
  connectionFeature = createConnectionFeature({
    projectFeed,
    root,
    shell,
    session,
    connection,
    http,
    timers: scope.timers,
    openClientSocket: scope.openSocket,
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
    search: {
      renderResults: () => chatsFilter?.apply(),
      focusAfterRootReveal: () => chatMount.focusAfterRootReveal(),
    },
    ack,
    attention,
    launcher,
    duplicate,
    failed,
    diagnostics,
    configuration,
    chatHead,
    hostMessages,
    bridgeListeners,
    agentsListeners: { emit: snapshot => agentProjects.receiveOwn(snapshot) },
    agentProjects,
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


  /** One explicit cleanup order: the reverse of this list runs on dispose. */
  const features: Feature[] = [
    appearance,
    {
      dispose: () => {
        shell.dispose();
        // What features wrote on the root. The next app sets its own.
        for (const name of Object.keys(root.dataset)) delete root.dataset[name];
      },
    },
    { dispose: () => drawerHome.remove() },
    { dispose: () => chatView?.dispose() },
    displayModes,
    { dispose: () => { document.title = PAGE_TITLE; } },
    reset,
    shortcuts,
    palette,
    agentProjects,
    projectBranch,
    projectGit,
    agentGroups,
    overviewMount,
    { dispose: () => pointers?.dispose() },
    sectionMessages,
    {
      dispose: () => {
        // Stop reporting clipboard results once the view can no longer carry them.
        agentsBridge.dispose();
        agentsMount.dispose();
      },
    },
    {
      dispose: () => {
        connection.reconnect?.dispose();
        connectionFeatureNow().dispose();
        files.dispose();
      },
    },
  ];
  for (const feature of features) scope.adopt(feature);

  if (handover !== undefined) {
    // Before the picture changes: the side column looks as it did.
    welcome();
    groupsChanged();
    agentsChanged();
    const { agents, running } = sideLists();
    agents.scrollTop = handover.scroll.agents;
    running.scrollTop = handover.scroll.running;
  }
  // The app before this one was signed in; a connection that is not says so.
  return { start: handover === undefined ? tabLifecycle.start : async () => { show("connecting"); tabLifecycle.startAuthorized(); }, show, presented: () => presented, openChat, dispose: () => scope.dispose() };
}

/** The webpack entry: the DOM root is resolved here, never at module scope. */
export function start(): void {
  const root = document.getElementById("app");
  if (!root) throw new Error("Missing application root");
  startPage((page, handover) => createApp(root, page, handover), { hold: holdPicture, reload: () => location.reload() });
}
