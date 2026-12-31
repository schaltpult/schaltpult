// The browser shell frame. Built once inside #app and never cleared by
// surface changes — the shared renderers mount into the region children. The
// frame owns the UI-SPEC §6 three regions, the resize separators, the narrow
// icon strip and the one drawer; the composition root (main.ts) owns surfaces,
// intents and the Escape stack.

import type { OverviewSelection } from "../agentOverview/contract.js";
import { COMMAND_COPY, SHARED_TERMS } from "../presentation/commandCopy.js";
import type { ChatDisplay } from "../client/ackGate.js";
import type { ConnectionState } from "../client/reconnect.js";
import { FILES_MAX_WIDTH, FILES_MIN_WIDTH } from "../files/contract.js";
import { el } from "../webview/dom.js";
import type { ActionMenuItem } from "../webview/actionMenu.js";
import { icon } from "../webview/icons.js";
import { createViewMenu } from "../webview/viewMenu.js";
import { createShellMenus } from "./shellMenus.js";
import { isBadStateWord, isWarnStateWord } from "../webview/stateWord.js";
import { SHORTCUTS_COPY } from "./shortcutsDialog.js";
import { focusableIn } from "./focusable.js";
import type { MessageBarHandle } from "../webview/messageView.js";
import type { UserMessage } from "../messages/model.js";
import {
  clampAgentsHeight,
  clampRailWidth,
  clampRailWidthStatic,
  decodeSizes,
  filesShellState,
  RAIL_MAX,
  RAIL_MIN,
  railSpace,
  REGION_MIN,
  stepRail,
  stepShellFiles,
  stepSplit,
  type ShellSizes,
} from "./shellSplit.js";
import { CHAT_MIN, SEPARATOR_SIZE } from "./splitMetrics.js";
import { isNarrow, NARROW_MAX_PX, viewportWidth } from "./viewport.js";
import { buildChatBody, buildMessageBar, type ShellView, buildChatHead, buildDrawer, buildFilesColumn, buildHeader, buildRail } from "./shellRegions.js";
import { safeGet, safeSet } from "./safeStorage.js";
import { bindSplitter } from "./splitterBinding.js";

/** What the right column shows. */
export type RightTab = "chat" | "files";
export type DrawerKey = "agents" | "running" | "files" | "projects" | "settings" | "agent-management" | "diagnostics";

/** What the shell's message bar asks of the composition root. */
export type ShellMessageHandlers = {
  /** The project this window shows, for the bar's view. */
  projectId(): string | undefined;
  projectName(projectId: string): string | undefined;
  chatTitle(chatId: string): string | undefined;
  childName(chatId: string, childId: string): string | undefined;
  /** "Details" on an entry that carries a `diagnosticRef`. */
  onDetails(message: UserMessage): void;
  /** Dismissal of an entry the shell (not the chat view) owns. */
  onDismiss(message: UserMessage): void;
  /** A button of a host-owned entry (`owner: "host"`) was pressed; the host runs it (`message/action`). */
  onHostAction?(message: UserMessage, actionId: string): void;
  /** The overlay list opened or closed (the Escape stack follows it). */
  onOpenChange(open: boolean): void;
  /** The set of entries changed (row pointers follow it). */
  onChange(): void;
};

/** Per-drawer lifecycle hooks: the shell owns when a registered drawer opens and closes. */
export type DrawerHooks = {
  onOpen?(): void;
  onClose?(reason: "close" | "widen"): void;
};

export type ShellHandlers = {
  messages?: ShellMessageHandlers;
  onStop?(chatId: string): void;
  onNewConversation?(): void;
  /** The chat-head View menu's open state, so the composition root
   * can register it on the one Escape stack. */
  onViewMenu?(open: boolean): void;
  /** The composition root performs the open (side effects + Escape stack). */
  onOpenDrawer?(which: DrawerKey): void;
  onOpenShortcuts?(): void;
  /** The right column opened, closed or shows its other tab. */
  onRightChange?(): void;
  /** The drawer's own Close button and scrim ask the composition root to close.
   * A widen crossing asks the same, but the region stays open in the
   * shell column, so the reason distinguishes it from a user close. */
  onCloseDrawer?(reason?: "close" | "widen"): void;
  /** A left-pane heading asked to fold or unfold its pane. */
  onToggleFold?(id: "agents" | "chats"): void;
};

type ShellRegions = {
  readonly header: HTMLElement;
  readonly headerActions: HTMLElement;
  readonly headerMore: HTMLButtonElement;
  readonly rail: HTMLElement;
  readonly agents: HTMLElement;
  readonly agentsMount: HTMLElement;
  readonly running: HTMLElement;
  readonly runningMount: HTMLElement;
  readonly agentsFilter: HTMLButtonElement;
  readonly runningFilter: HTMLButtonElement;
  readonly chat: HTMLElement;
  /** The fourth column container, its separator and triggers. */
  readonly files: HTMLElement;
  readonly filesResize: HTMLElement;
  readonly filesToggle: HTMLButtonElement;
  readonly sidebarToggle: HTMLButtonElement;
  readonly stripFiles: HTMLButtonElement;
  readonly chatBody: HTMLElement;
  readonly chatMount: HTMLElement;
  /** The drawer's scrim; the ack predicate reads its hidden state. */
  readonly scrim: HTMLElement;
  readonly chatEmpty: HTMLElement;
  readonly launcher: HTMLElement;
  /** The username/password sign-in form's container. */
  readonly login: HTMLElement;
  /** Pending-request strip region, list, overflow sentence
   * and its one status line. */
  readonly pendingRequests: HTMLElement;
  readonly pendingRequestList: HTMLElement;
  readonly pendingRequestsOverflow: HTMLElement;
  readonly pendingRequestsStatus: HTMLElement;
  /** The persistent delivery-uncertain notice. */
  readonly deliveryNotice: HTMLElement;
  readonly deliveryText: HTMLElement;
  /** The tab-private rejected-work slot. */
  readonly rejectedWork: HTMLElement;
  readonly rejectedWorkList: HTMLElement;
  readonly rejectedWorkOverflow: HTMLElement;
  /** The selected root ended while away. */
  readonly resumeEnded: HTMLElement;
  /** The shared `Failed to send` section. */
  readonly failedWork: HTMLElement;
  readonly failedWorkList: HTMLElement;
  readonly failedWorkOverflow: HTMLElement;
  readonly failedWorkStatus: HTMLElement;
  readonly chatActions: HTMLElement;
  readonly chatStateChip: HTMLElement;
  readonly chatSubtitle: HTMLElement;
  readonly viewMenuToggle: HTMLButtonElement;
  readonly viewMenu: HTMLElement;
  readonly viewMenuBody: HTMLElement;

  /** 7.3: the command palette's header entry point. */
  readonly paletteToggle: HTMLButtonElement;
  /** The deterministic Duplicate tab action. */
  readonly duplicateTab: HTMLButtonElement;
  readonly drawer: HTMLElement;
  readonly drawerTitle: HTMLElement;
  readonly drawerClose: HTMLElement;
  readonly projectsToggle: HTMLElement;
  /** Shown only while the rail is hidden. */
  readonly leftPaneShow: HTMLButtonElement;
  readonly leftPaneClose: HTMLButtonElement;
  readonly stripNav: HTMLElement;
  readonly stripMore: HTMLButtonElement;
  readonly stripAgentManagement: HTMLButtonElement;
  readonly railResize: HTMLElement;
  readonly railSplit: HTMLElement;
  readonly agentsHeading: HTMLElement;
  readonly agentsToggle: HTMLButtonElement;
  readonly agentsPlain: HTMLElement;
  readonly runningHeading: HTMLElement;
  readonly runningToggle: HTMLButtonElement;
  readonly runningPlain: HTMLElement;
  readonly chatHeadMore: HTMLButtonElement;
};

/** The Files view's width preference, the one owner of the persisted value. */
export type FilesWidthOwner = {
  /** Clamp `pref`, store it, and persist now or defer until the gesture ends. */
  set(pref: number, persist: boolean): number;
};

export type ShellController = {
  readonly root: HTMLElement;
  readonly regions: ShellRegions;
  setState(state: "connecting" | "authorized" | "unauthorized" | "disconnected"): void;
  /** The typed connection state; it never renames `data-state`
   * or `data-display`. */
  setConnection(state: ConnectionState): void;
  setProject(label: { name: string; path: string } | undefined): void;
  /** The git branch of the open project; undefined hides it. */
  /** The branch with its counts, and the same in words. */
  setBranch(branch: { readonly line: string; readonly words: string } | undefined): void;
  /** The one message bar of the window. */
  readonly messages: MessageBarHandle;
  /** Exactly one of the four chat-body surfaces is visible at a time. */
  showSurface(surface: "launcher" | "empty" | "chat" | "login"): void;
  /** The one machine-readable chat display state; the ack
   * predicate reads #chat-region[data-display] and nothing else. */
  setDisplay(state: ChatDisplay): void;
  /** The presented conversation drives the chat title and the
   * scoped stop control; `undefined`/`{t:"none"}` hides both. A displayed
   * child scope hides End: its root-only `chat/stop` cannot act from there. */
  setSelection(
    selection: OverviewSelection | undefined,
    title?: string,
    scope?: { childId?: string },
  ): void;
  /** The chat head's shared projection — agent name and live state word. */
  setChatAgent(agent: string | undefined): void;
  /** The presented conversation's own project, from its shared header frame. */
  setChatProject(project: { label: string; directory: string } | undefined): void;
  setChatState(stateWord: string | undefined): void;
  /** Re-parent the shared visibility pair into the View menu. */
  setViewControls(controls: HTMLElement | undefined): void;
  openViewMenu(): void;
  closeViewMenu(restoreFocus?: boolean): void;
  viewMenuOpen(): boolean;
  registerDrawer(key: DrawerKey, label: string, element: HTMLElement, hooks?: DrawerHooks): void;
  openDrawer(key: DrawerKey): void;
  closeDrawer(restoreFocus?: boolean, reason?: "close" | "widen"): void;
  drawerKey(): DrawerKey | undefined;
  sizes(): ShellSizes;
  setSizes(next: ShellSizes): void;
  /** The Files view owns the persisted width; gestures stage it here. */
  setFilesWidthOwner(owner: FilesWidthOwner | undefined): void;
  /** Open/close the right column (width optionally clamped on apply). */
  setFiles(open: boolean, width?: number): void;
  /** The tab of the right column, whether that is open or not. */
  rightTab(): RightTab;
  setRightTab(tab: RightTab): void;
  /** What its button does: open the column or drawer with this tab, or close it. */
  toggleRight(tab: RightTab): void;
  /** Is this tab on the screen, in the column or in the drawer? */
  rightShows(tab: RightTab): boolean;
  /** The right column stands where the conversation was, or in the drawer over it. */
  rightCoversChat(): boolean;
  /** The saved folds; the left panes honor only `agents` and `chats`. */
  setFolds(folds: ReadonlySet<string>): void;
  /** A pane with an open filter shows its rows; its saved fold stays. */
  setFilterOpen(pane: "agents" | "chats", open: boolean): void;
  dispose(): void;
};

export type ChatStateTone = "ok" | "info" | "warn" | "bad";

/** The chat-head chip's tone. The word stays the cue; the dot and
 * the chip tint only reinforce it. */
export function chatStateTone(word: string): ChatStateTone {
  const w = word.trim().toLowerCase();
  if (w === "ready") return "ok";
  if (isWarnStateWord(w)) return "warn";
  if (isBadStateWord(w)) return "bad";
  return "info";
}

export const RAIL_WIDTH_KEY = "schaltpult.shell.railWidth";
export const AGENTS_HEIGHT_KEY = "schaltpult.shell.agentsHeight";
export const DRAWER_KEY = "schaltpult.shell.drawer";

/** Keep the first and last path segment when the label
 * would not fit; the full path stays in `title`. */
function projectPathLabel(path: string, max = 48): string {
  if (path.length <= max) return path;
  const parts = path.split("/").filter((part) => part.length > 0);
  if (parts.length < 2) return path;
  const first = parts[0]!;
  const last = parts[parts.length - 1]!;
  return `${path.startsWith("/") ? "/" : ""}${first}/…/${last}`;
}

function readHint(key: string): string | null {
  return safeGet(typeof sessionStorage === "undefined" ? undefined : sessionStorage, key);
}

function writeHint(key: string, value: string): void {
  safeSet(typeof sessionStorage === "undefined" ? undefined : sessionStorage, key, value);
}

/** CSS custom properties: real CSSStyleDeclaration in browsers, a plain record
 * in the shared fake DOM. */
function setVar(node: HTMLElement, name: string, value: string): void {
  const style = node.style as CSSStyleDeclaration & Record<string, string>;
  if (typeof style.setProperty === "function") style.setProperty(name, value);
  else style[name] = value;
}

function regionHeading(element: HTMLElement): HTMLElement | undefined {
  return element.querySelector<HTMLElement>("h2") ?? undefined;
}

export function createShell(args: { root: HTMLElement; on: ShellHandlers }): ShellController {
  const { root } = args;

  const {
    header, projectName, projectPath, projectBranch, projectBranchName, projectsToggle, switcherName, headerActions, headerMore,
    paletteToggle,
  } = buildHeader();

  const body = el("div", "shell-body");
  const {
    rail, stripNav, stripAgents, stripRunning, stripFiles, stripProjects, stripSettings,
    stripAgentManagement, stripDiagnostics, stripMore, agents, agentsMount, split, running, runningFilter,
    agentsFilter, leftPaneClose, runningMount, railResize,
    agentsHeading, agentsToggle, agentsPlain, runningHeading, runningToggle, runningPlain,
  } = buildRail(args.on);

  const {
    chat, chatHead, chatTitle, chatStateChip, chatStateDot, chatStateText, chatSubtitle, subtitleAgent,
    subtitleSep, subtitleProject, viewMenuToggle, viewMenu, viewMenuBody, chatActions, stop, newConversation,
    duplicateTab, sidebarToggle, filesToggle, chatHeadMore, leftPaneShow,
  } = buildChatHead();

  const {
    chatBody, pendingRequests, pendingRequestList, pendingRequestsOverflow, pendingRequestsStatus,
    deliveryNotice, deliveryText, rejectedWork, rejectedWorkList, rejectedWorkOverflow, resumeEnded,
    failedWork, failedWorkList, failedWorkOverflow, failedWorkStatus, chatMount, chatEmpty, launcher, login,
  } = buildChatBody();
  chat.append(chatHead, chatBody);

  const { filesResize, filesRegion } = buildFilesColumn();

  body.append(rail, railResize, chat, filesResize, filesRegion);
  const { scrim, drawer, drawerHead, drawerTitle, drawerClose } = buildDrawer();

  root.append(header, body, scrim, drawer);
  root.dataset.shell = "ready";


  const regions: ShellRegions = {
    header, headerActions, headerMore, rail, agents, agentsMount, running, runningMount,
    agentsFilter, runningFilter,
    chat, files: filesRegion, filesResize, filesToggle, sidebarToggle, stripFiles,
    chatBody, chatMount, scrim,
    chatEmpty, launcher, login,
    pendingRequests, pendingRequestList, pendingRequestsOverflow, pendingRequestsStatus,
    deliveryNotice, deliveryText,
    rejectedWork, rejectedWorkList, rejectedWorkOverflow, resumeEnded,
    failedWork, failedWorkList, failedWorkOverflow, failedWorkStatus,
    chatActions, chatStateChip, chatSubtitle, viewMenuToggle, viewMenu, viewMenuBody,
    paletteToggle, duplicateTab, drawer, drawerTitle, drawerClose, projectsToggle, leftPaneShow, leftPaneClose,
    stripNav, stripMore, stripAgentManagement, railResize, railSplit: split, chatHeadMore,
    agentsHeading, agentsToggle, agentsPlain, runningHeading, runningToggle, runningPlain,
  };

  let sizes = decodeSizes(readHint(RAIL_WIDTH_KEY), readHint(AGENTS_HEIGHT_KEY));
  const shellView: ShellView = { selectedChatId: undefined, selectedChildId: undefined };
  let chatAgent: string | undefined;
  let chatProject: { label: string; directory: string } | undefined;
  let projectLabel: string | undefined;
  let currentProjectPath: string | undefined;
  let installedControls: HTMLElement | undefined;
  let openKey: DrawerKey | undefined;
  let rightTab: RightTab = "files";
  filesRegion.dataset.tab = rightTab;
  let openHome: { parent: HTMLElement; ref: Element | null } | undefined;
  let invoker: HTMLElement | undefined;
  let currentSurface: "launcher" | "empty" | "chat" | "login" = "chat";
  let stopScopeAllows = true;
  let paneFolds: ReadonlySet<string> = new Set();
  const openFilters = new Set<"agents" | "chats">();

  /** Duplicate and End belong to a shown conversation, never to the launcher
   * or a project without a selected chat. */
  function syncConversationActions(): void {
    const conversationShown = currentSurface === "chat" && shellView.selectedChatId !== undefined;
    duplicateTab.hidden = !(conversationShown && projectLabel !== undefined);
    stop.hidden = !(conversationShown && stopScopeAllows);
  }

  // The one message bar of the window (built by `buildMessageBar`).
  const messages = buildMessageBar(root, args.on.messages, shellView);
  const drawerSections = new Map<DrawerKey, { label: string; element: HTMLElement; hooks?: DrawerHooks }>([
    ["files", { label: COMMAND_COPY["panel.files"].label, element: filesRegion }],
  ]);
  const triggers = new Map<DrawerKey, HTMLElement[]>([
    ["agents", [stripAgents]],
    ["running", [stripRunning]],
    ["files", [filesToggle]],
    ["projects", [projectsToggle]],
  ]);
  const stripTriggers = new Map<DrawerKey, HTMLElement[]>([
    ["agents", [stripAgents]],
    ["running", [stripRunning]],
    ["files", [stripFiles]],
    ["projects", [stripProjects]],
    ["settings", [stripSettings]],
    ["agent-management", [stripAgentManagement]],
    ["diagnostics", [stripDiagnostics]],
  ]);

  function setExpanded(key: DrawerKey, expanded: boolean): void {
    for (const node of [...(triggers.get(key) ?? []), ...(stripTriggers.get(key) ?? [])]) {
      node.setAttribute("aria-expanded", String(expanded));
    }
  }

  /** The left panes: folds apply only beside the chat (not the narrow drawer),
   * and an open filter shows its pane without changing the saved fold. */
  function applyPaneLayout(): void {
    const inDrawer = isNarrow() || openKey === "agents" || openKey === "running";
    const folded = (pane: "agents" | "chats"): boolean => paneFolds.has(pane) && !openFilters.has(pane);
    const foldAgents = !inDrawer && folded("agents");
    const foldChats = !inDrawer && folded("chats");
    agents.dataset.folded = String(foldAgents);
    running.dataset.folded = String(foldChats);
    agentsMount.hidden = foldAgents;
    runningMount.hidden = foldChats;
    split.hidden = foldAgents || foldChats;
    agentsToggle.hidden = inDrawer;
    agentsPlain.hidden = !inDrawer;
    runningToggle.hidden = inDrawer;
    runningPlain.hidden = !inDrawer;
    agentsToggle.setAttribute("aria-expanded", String(!folded("agents")));
    runningToggle.setAttribute("aria-expanded", String(!folded("chats")));
    let paneLayout: "split" | "agents-folded" | "chats-folded" | "both-folded";
    if (foldAgents && foldChats) paneLayout = "both-folded";
    else if (foldAgents) paneLayout = "agents-folded";
    else if (foldChats) paneLayout = "chats-folded";
    else paneLayout = "split";
    rail.dataset.paneLayout = paneLayout;
    rail.dataset.agentsFolded = String(foldAgents);
    rail.dataset.chatsFolded = String(foldChats);
  }

  function applySizes(): void {
    const width = viewportWidth();
    // First, so that the heights below are read from the rail as it is shown.
    const railGone = sizes.railHidden && !isNarrow();
    body.dataset.rail = railGone ? "hidden" : "shown";
    leftPaneShow.hidden = !railGone;
    const railWidth = clampRailWidth(sizes.railWidth, width);
    setVar(root, "--shell-rail-width", `${railWidth}px`);
    const railHeight = rail.offsetHeight > 0 ? rail.offsetHeight : (rail.clientHeight > 0 ? rail.clientHeight : 0);
    if (sizes.agentsHeight === null) {
      setVar(root, "--agents-height", "");
    } else {
      setVar(root, "--agents-height", `${clampAgentsHeight(sizes.agentsHeight, railHeight || 600)}px`);
    }
    railBinding.sync();
    splitBinding.sync();

    // One width-derived layout state on every resize.
    const files = filesShellState(sizes, width, railSpace(sizes, width));
    const mode = isNarrow() ? "closed" : files.mode;
    body.dataset.files = mode;
    setVar(root, "--shell-files-width", `${files.width}px`);
    const hosted = filesRegion.dataset.hosted === "true";
    filesRegion.hidden = mode === "closed" && !hosted;
    filesResize.hidden = mode !== "column";
    filesBinding.sync();
    filesToggle.setAttribute("aria-expanded", String(sizes.filesOpen && rightTab === "files"));
    sidebarToggle.setAttribute("aria-expanded", String(sizes.filesOpen && rightTab === "chat"));
    stripFiles.setAttribute("aria-expanded", String(sizes.filesOpen && rightTab === "files"));
    applyPaneLayout();
  }

  function persistSizes(): void {
    writeHint(RAIL_WIDTH_KEY, String(clampRailWidthStatic(sizes.railWidth)));
    writeHint(AGENTS_HEIGHT_KEY, sizes.agentsHeight === null ? "" : String(sizes.agentsHeight));
  }

  function setSizes(next: ShellSizes): void {
    sizes = { ...next, railWidth: clampRailWidthStatic(next.railWidth) };
    applySizes();
  }

  function drawerSection(key: DrawerKey): { label: string; element: HTMLElement; hooks?: DrawerHooks } | undefined {
    if (key === "agents") return { label: COMMAND_COPY["panel.savedSessions"].surfaces.panel, element: agents };
    if (key === "running") return { label: SHARED_TERMS.panels.chats, element: running };
    if (key === "files" && rightTab === "chat") return { label: SHARED_TERMS.thisChat, element: filesRegion };
    return drawerSections.get(key);
  }

  function labelDrawer(label: string): void {
    drawerTitle.textContent = label;
    // 6.3: the close control is a ghost icon; its old visible text stays as the
    // accessible name.
    const closeLabel = SHARED_TERMS.closeLabel({ label });
    drawerClose.setAttribute("aria-label", closeLabel);
    drawerClose.title = closeLabel;
    drawer.setAttribute("aria-label", label);
  }

  function setRightTab(tab: RightTab): void {
    if (tab === rightTab) return;
    rightTab = tab;
    filesRegion.dataset.tab = tab;
    if (openKey === "files") labelDrawer(drawerSection("files")!.label);
    applySizes();
    args.on.onRightChange?.();
  }

  function toggleRight(tab: RightTab): void {
    const isOpen = isNarrow() ? openKey === "files" : sizes.filesOpen;
    if (isOpen && tab !== rightTab) return setRightTab(tab);
    setRightTab(tab);
    // The composition root closes the drawer when it is asked again.
    if (isNarrow()) args.on.onOpenDrawer?.("files");
    else setSizes({ ...sizes, filesOpen: !sizes.filesOpen });
    args.on.onRightChange?.();
  }

  function openDrawer(key: DrawerKey): void {
    const section = drawerSection(key);
    if (section === undefined) return;
    if (openKey !== undefined) closeDrawer(false);
    const parent = section.element.parentElement;
    if (parent === null) return;
    const siblings = Array.from(parent.children);
    const index = siblings.indexOf(section.element);
    openHome = { parent, ref: (index >= 0 ? siblings[index + 1] : undefined) ?? null };
    labelDrawer(section.label);
    const heading = regionHeading(section.element);
    heading?.classList.add("sr-only");
    drawer.append(drawerHead, section.element);
    if (key === "files") filesRegion.dataset.hosted = "true";
    openKey = key;
    drawer.hidden = false;
    scrim.hidden = false;
    setExpanded(key, true);
    applySizes();
    invoker = typeof document !== "undefined" ? document.activeElement as HTMLElement | undefined : undefined;
    drawerClose.focus();
    drawerSections.get(key)?.hooks?.onOpen?.();
  }

  function closeDrawer(restoreFocus = true, reason: "close" | "widen" = "close"): void {
    if (openKey === undefined) return;
    const section = drawerSection(openKey);
    const key = openKey;
    drawerSections.get(key)?.hooks?.onClose?.(reason);
    if (section !== undefined && openHome !== undefined) {
      regionHeading(section.element)?.classList.remove("sr-only");
      const { parent, ref } = openHome;
      const validRef = ref !== null && ref.parentElement === parent ? ref : null;
      parent.insertBefore(section.element, validRef);
    }
    if (key === "files") filesRegion.dataset.hosted = "false";
    drawerTitle.textContent = "";
    drawer.hidden = true;
    scrim.hidden = true;
    openKey = undefined;
    openHome = undefined;
    setExpanded(key, false);
    applySizes();
    if (restoreFocus && invoker !== undefined && invoker.isConnected) invoker.focus();
    invoker = undefined;
  }

  // --- resize wiring -------------------------------------------------------
  let filesWidthOwner: FilesWidthOwner | undefined;
  const railBinding = bindSplitter({
    separator: railResize,
    axis: "x",
    dragSign: 1,
    keys: ["ArrowLeft", "ArrowRight", "Home", "End", "Enter", " "],
    min: RAIL_MIN,
    get: () => clampRailWidth(sizes.railWidth, viewportWidth()),
    max: () => Math.max(RAIL_MIN, Math.min(RAIL_MAX, viewportWidth() - 240 - SEPARATOR_SIZE)),
    step: (current, key, shift) => stepRail(current, key, shift),
    clamp: value => clampRailWidth(value, viewportWidth()),
    set: value => setSizes({ ...sizes, railWidth: value }),
    persist: persistSizes,
  });
  const splitHeight = (): number => rail.offsetHeight > 0 ? rail.offsetHeight : 600;
  const splitBinding = bindSplitter({
    separator: split,
    axis: "y",
    dragSign: 1,
    keys: ["ArrowUp", "ArrowDown", "Home", "End", "Enter", " "],
    min: REGION_MIN,
    get: () => clampAgentsHeight(sizes.agentsHeight, splitHeight()),
    max: () => Math.max(REGION_MIN, splitHeight() - REGION_MIN - SEPARATOR_SIZE),
    step: (current, key, shift) => stepSplit(current, key, shift, splitHeight()),
    clamp: value => clampAgentsHeight(value, splitHeight()),
    set: value => setSizes({ ...sizes, agentsHeight: value }),
    persist: persistSizes,
  });
  const filesBinding = bindSplitter({
    separator: filesResize,
    axis: "x",
    dragSign: -1,
    keys: ["ArrowLeft", "ArrowRight", "Home", "End", "Enter", " "],
    min: FILES_MIN_WIDTH,
    get: () => filesShellState(sizes, viewportWidth(), railSpace(sizes, viewportWidth())).width,
    max: () => Math.max(
      FILES_MIN_WIDTH,
      Math.min(FILES_MAX_WIDTH, viewportWidth() - railSpace(sizes, viewportWidth()) - SEPARATOR_SIZE - CHAT_MIN - SEPARATOR_SIZE),
    ),
    step: (current, key, shift) => stepShellFiles(current, key, shift),
    clamp: value => filesShellState(
      { filesWidth: value, filesOpen: sizes.filesOpen },
      viewportWidth(),
      railSpace(sizes, viewportWidth()),
    ).width,
    set: value => {
      const applied = filesWidthOwner === undefined ? value : filesWidthOwner.set(value, false);
      setSizes({ ...sizes, filesWidth: applied });
    },
    persist: () => {
      if (filesWidthOwner === undefined) return;
      const current = filesShellState(sizes, viewportWidth(), railSpace(sizes, viewportWidth())).width;
      filesWidthOwner.set(current, true);
    },
  });
  applySizes();

  // --- narrow strip --------------------------------------------------------
  let narrowState = isNarrow();
  const applyNarrow = (): void => {
    const narrow = isNarrow();
    const crossing = narrow !== narrowState;
    narrowState = narrow;
    rail.dataset.collapsed = narrow ? "true" : "false";
    // Crossing while open moves the same node into (or out of)
    // the drawer; the composition root owns the Escape stack and focus.
    if (crossing && narrow && sizes.filesOpen && openKey !== "files") {
      args.on.onOpenDrawer?.("files");
    } else if (crossing && !narrow && openKey === "files") {
      args.on.onCloseDrawer?.("widen");
    }
    applySizes();
  };
  applyNarrow();
  let narrowQuery: MediaQueryList | undefined;
  try {
    narrowQuery = window.matchMedia(`(max-width: ${NARROW_MAX_PX}px)`);
    narrowQuery.addEventListener?.("change", applyNarrow);
  } catch {
    /* no media list in this environment */
  }
  const onViewportResize = (): void => applyNarrow();
  try {
    if (typeof window.addEventListener === "function") window.addEventListener("resize", onViewportResize);
  } catch {
    /* no viewport in this environment */
  }

  // --- Chat-head projection and the View menu -----------------------
  function renderSubtitle(): void {
    const agent = chatAgent?.trim() ?? "";
    const currentDirectory = currentProjectPath?.trim() ?? "";
    const sameProject = chatProject !== undefined && currentDirectory !== "" && chatProject.directory === currentDirectory;
    const project = sameProject
      ? ""
      : (chatProject?.label.trim() || projectLabel?.trim() || "");
    subtitleAgent.textContent = agent;
    subtitleProject.textContent = project;
    subtitleAgent.hidden = agent === "";
    subtitleProject.hidden = project === "";
    subtitleSep.hidden = agent === "" || project === "";
    chatSubtitle.hidden = shellView.selectedChatId === undefined || (agent === "" && project === "");
  }

  function setChatAgent(agent: string | undefined): void {
    chatAgent = agent;
    renderSubtitle();
  }

  function setChatProject(project: { label: string; directory: string } | undefined): void {
    chatProject = project;
    renderSubtitle();
  }

  function setChatState(stateWord: string | undefined): void {
    const word = stateWord?.trim() ?? "";
    if (word === "") {
      chatStateChip.hidden = true;
      chatStateText.textContent = "";
      delete chatStateChip.dataset.tone;
      delete chatStateDot.dataset.tone;
      return;
    }
    const tone = chatStateTone(word);
    chatStateText.textContent = word;
    chatStateChip.dataset.tone = tone;
    chatStateDot.dataset.tone = tone;
    chatStateChip.hidden = false;
  }

  const viewMenuController = createViewMenu({
    toggle: viewMenuToggle,
    menu: viewMenu,
    body: viewMenuBody,
    onOpenChange: (open) => args.on.onViewMenu?.(open),
    // At ≤600px the eye toggle is hidden and its menu opens from the head's
    // overflow button, so Escape returns focus to that visible control.
    restoreFocusTo: () => (isNarrow() ? chatHeadMore : viewMenuToggle),
  });

  function openViewMenu(): void {
    viewMenuController.open();
  }

  function closeViewMenu(restoreFocus = true): void {
    viewMenuController.close(restoreFocus);
  }

  function setViewControls(controls: HTMLElement | undefined): void {
    if (controls === undefined) {
      installedControls?.remove();
      installedControls = undefined;
      viewMenuToggle.hidden = true;
      closeViewMenu(false);
      return;
    }
    if (installedControls !== controls) {
      installedControls?.remove();
      viewMenuBody.append(controls);
      installedControls = controls;
    }
    viewMenuToggle.hidden = false;
  }

  // --- Shared overflow menus (header More, mobile tab-bar More, mobile chat head) ---
  const drawerMenuItem = (label: string, iconName: "folder-open" | "settings" | "bot" | "activity", key: DrawerKey): ActionMenuItem => ({
    label,
    icon: () => icon(iconName, 14),
    // The menu closes (focus back on the opener) before `run`, so the drawer
    // records the opener as the control its close returns focus to.
    run: () => args.on.onOpenDrawer?.(key),
  });

  const shortcutsMenuItem: ActionMenuItem = { label: SHORTCUTS_COPY.title, icon: () => icon("info", 14), run: () => args.on.onOpenShortcuts?.() };

  const headerMenuItems: readonly ActionMenuItem[] = [
    drawerMenuItem(SHARED_TERMS.panels.projects, "folder-open", "projects"),
    drawerMenuItem(SHARED_TERMS.panels.settings, "settings", "settings"),
    drawerMenuItem(COMMAND_COPY["panel.agentDefinitions"].label, "bot", "agent-management"),
    drawerMenuItem(SHARED_TERMS.panels.diagnostics, "activity", "diagnostics"),
    shortcutsMenuItem,
  ];

  // The mobile tab bar has five visible tabs; Settings, agent management and
  // diagnostics stay reachable through the same shared menu.
  const stripMenuItems: readonly ActionMenuItem[] = [
    drawerMenuItem(SHARED_TERMS.panels.settings, "settings", "settings"),
    drawerMenuItem(COMMAND_COPY["panel.agentDefinitions"].label, "bot", "agent-management"),
    drawerMenuItem(SHARED_TERMS.panels.diagnostics, "activity", "diagnostics"),
    shortcutsMenuItem,
  ];

  // The mobile chat head's one overflow control reuses the real button handlers.
  const chatHeadMenuItems: readonly ActionMenuItem[] = [
    { label: COMMAND_COPY["view.options"].label, icon: () => icon("eye", 14), run: () => { if (!viewMenuToggle.hidden) openViewMenu(); } },
    { label: SHARED_TERMS.thisChat, icon: () => icon("panel-right", 14), run: () => sidebarToggle.click() },
    { label: COMMAND_COPY["panel.files"].label, icon: () => icon("folder-tree", 14), run: () => filesToggle.click() },
    { label: COMMAND_COPY["chat.stopAndClose"].short, icon: () => icon("x", 14), run: () => { if (!stop.hidden) stop.click(); } },
    { label: COMMAND_COPY["chat.new"].short, icon: () => icon("plus", 14), run: () => newConversation.click() },
    { label: COMMAND_COPY["command.duplicate"].short, icon: () => icon("copy", 14), run: () => { if (!duplicateTab.hidden) duplicateTab.click(); } },
  ];

  createShellMenus([
    {
      slot: "header", opener: headerMore, host: headerActions, items: headerMenuItems,
      options: { className: "header-more-menu", menuId: "header-more-menu", menuFor: "header-more" },
    },
    {
      slot: "strip", opener: stripMore, host: stripNav, items: stripMenuItems,
      options: { className: "header-more-menu strip-more-menu", menuId: "strip-more-menu", menuFor: "strip-more", ariaLabel: "More" },
    },
    {
      slot: "chat", opener: chatHeadMore, host: chatHead, items: chatHeadMenuItems,
      options: { className: "header-more-menu chat-head-menu", menuId: "chat-head-menu", menuFor: "chat-head-more", ariaLabel: "Chat actions" },
    },
  ]);

  // --- drawer wiring -------------------------------------------------------
  const onTrigger = (key: DrawerKey) => (): void => {
    args.on.onOpenDrawer?.(key);
  };
  // 47-UI: agents/running are the same nodes in both maps (desktop trigger and
  // narrow-strip trigger). Bind each element once so one click opens once.
  const boundTriggers = new Set<HTMLElement>();
  for (const [key, nodes] of triggers) {
    if (key === "files") continue;
    for (const node of nodes) {
      if (boundTriggers.has(node)) continue;
      boundTriggers.add(node);
      node.addEventListener("click", onTrigger(key));
    }
  }
  for (const [key, nodes] of stripTriggers) {
    if (key === "files") continue;
    for (const node of nodes) {
      if (boundTriggers.has(node)) continue;
      boundTriggers.add(node);
      node.addEventListener("click", onTrigger(key));
    }
  }
  // Desktop toggles the column; narrow opens the drawer that hosts it.
  const onFilesTrigger = (): void => toggleRight("files");
  filesToggle.addEventListener("click", onFilesTrigger);
  stripFiles.addEventListener("click", onFilesTrigger);
  sidebarToggle.addEventListener("click", () => toggleRight("chat"));
  drawerClose.addEventListener("click", () => args.on.onCloseDrawer?.());
  scrim.addEventListener("click", () => args.on.onCloseDrawer?.());
  newConversation.addEventListener("click", () => args.on.onNewConversation?.());
  stop.addEventListener("click", () => {
    if (shellView.selectedChatId !== undefined) args.on.onStop?.(shellView.selectedChatId);
  });

  // The open drawer is a modal focus trap. Tab and
  // Shift+Tab wrap inside the drawer; nothing behind the scrim is reachable.
  drawer.addEventListener("keydown", event => {
    if ((event as KeyboardEvent).key !== "Tab") return;
    const focusables = focusableIn(drawer);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = typeof document !== "undefined" ? document.activeElement as HTMLElement | null : null;
    if ((event as KeyboardEvent).shiftKey) {
      if (active === first || active === null || !drawer.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  });

  const created = [header, body, scrim, drawer];

  return {
    root,
    regions,
    setState(state) {
      root.dataset.state = state;
    },
    setConnection(state) {
      root.dataset.connection = state;
    },
    setBranch(branch) {
      projectBranchName.textContent = branch?.line ?? "";
      projectBranch.title = branch === undefined ? "" : `Git branch: ${branch.words}`;
      projectBranch.hidden = branch === undefined;
    },
    setProject(label) {
      const name = label?.name ?? SHARED_TERMS.emptyStates.noProjectSelected;
      projectLabel = label?.name;
      currentProjectPath = label?.path;
      syncConversationActions();
      projectName.textContent = name;
      switcherName.textContent = name;
      const switcherLabel = label === undefined ? SHARED_TERMS.panels.projects : `${SHARED_TERMS.panels.projects}: ${label.name}`;
      projectsToggle.setAttribute("aria-label", switcherLabel);
      projectsToggle.title = switcherLabel;
      if (label === undefined) {
        projectName.removeAttribute("title");
        projectPath.textContent = "";
        projectPath.removeAttribute("title");
        projectPath.hidden = true;
        renderSubtitle();
        return;
      }
      projectName.title = label.name;
      projectPath.textContent = projectPathLabel(label.path);
      projectPath.title = label.path;
      projectPath.hidden = false;
      renderSubtitle();
    },
    messages,
    showSurface(surface) {
      currentSurface = surface;
      chatMount.hidden = surface !== "chat";
      chatEmpty.hidden = surface !== "empty";
      launcher.hidden = surface !== "launcher";
      login.hidden = surface !== "login";
      syncConversationActions();
    },
    setDisplay(state) {
      chat.dataset.display = state;
    },
    setSelection(selection, title, scope) {
      shellView.selectedChatId = selection === undefined || selection.t === "none" ? undefined : selection.chatId;
      shellView.selectedChildId = shellView.selectedChatId === undefined ? undefined : scope?.childId;
      chatTitle.textContent = title ?? SHARED_TERMS.panels.chat;
      stopScopeAllows = scope?.childId === undefined;
      syncConversationActions();
      if (shellView.selectedChatId === undefined) {
        setChatAgent(undefined);
        setChatProject(undefined);
        setChatState(undefined);
        setViewControls(undefined);
      }
      renderSubtitle();
      // The bar's labels and line follow the view.
      messages.refresh();
    },
    setChatAgent(agent) {
      setChatAgent(agent);
    },
    setChatProject(project) {
      setChatProject(project);
    },
    setChatState(stateWord) {
      setChatState(stateWord);
    },
    setViewControls(controls) {
      setViewControls(controls);
    },
    openViewMenu() {
      openViewMenu();
    },
    closeViewMenu(restoreFocus = true) {
      closeViewMenu(restoreFocus);
    },
    viewMenuOpen() {
      return viewMenuController.isOpen();
    },
    registerDrawer(key, label, element, hooks) {
      drawerSections.set(key, { label, element, ...(hooks === undefined ? {} : { hooks }) });
    },
    openDrawer(key) {
      openDrawer(key);
    },
    closeDrawer(restoreFocus = true, reason = "close") {
      closeDrawer(restoreFocus, reason);
    },
    drawerKey() {
      return openKey;
    },
    sizes() {
      return { ...sizes };
    },
    setSizes(next) {
      setSizes(next);
    },
    setFilesWidthOwner(owner) {
      filesWidthOwner = owner;
    },
    setFiles(open, width) {
      setSizes({
        ...sizes,
        filesOpen: open,
        ...(width === undefined ? {} : { filesWidth: width }),
      });
      args.on.onRightChange?.();
    },
    rightTab: () => rightTab,
    setRightTab,
    toggleRight,
    rightShows: tab => tab === rightTab && !filesRegion.hidden,
    rightCoversChat: () => openKey === "files" || body.dataset.files === "takeover",
    setFolds(folds) {
      paneFolds = folds;
      applyPaneLayout();
    },
    setFilterOpen(pane, open) {
      if (open) openFilters.add(pane); else openFilters.delete(pane);
      applyPaneLayout();
    },
    dispose() {
      try {
        if (typeof window.removeEventListener === "function") window.removeEventListener("resize", onViewportResize);
      } catch {
        /* no viewport in this environment */
      }
      narrowQuery?.removeEventListener?.("change", applyNarrow);
      viewMenuController.dispose();
      closeDrawer(false);
      messages.dispose();
      for (const node of created) node.remove();
      delete root.dataset.shell;
    },
  };
}
