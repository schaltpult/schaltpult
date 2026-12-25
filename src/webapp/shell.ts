// The browser shell frame. Built once inside #app and never cleared by
// surface changes — the shared renderers mount into the region children. The
// frame owns the UI-SPEC §6 three regions, the resize separators, the narrow
// icon strip and the one drawer; the composition root (main.ts) owns surfaces,
// intents and the Escape stack.

import type { AgentsIntent } from "../agentsView/contract.js";
import type { OverviewIntent, OverviewSelection } from "../agentOverview/contract.js";
import { SIDEBAR_COPY } from "../client/chatSidebar.js";
import type { ChatDisplay } from "../client/ackGate.js";
import type { ConnectionState } from "../client/reconnect.js";
import { FILES_MAX_WIDTH, FILES_MIN_WIDTH } from "../files/contract.js";
import { el } from "../webview/dom.js";
import { createActionMenu, type ActionMenu, type ActionMenuItem } from "../webview/actionMenu.js";
import { icon } from "../webview/icons.js";
import { createViewMenu } from "../webview/viewMenu.js";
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
  REGION_MIN,
  stepRail,
  stepShellFiles,
  stepSplit,
  type ShellSizes,
} from "./shellSplit.js";
import { CHAT_MIN, SEPARATOR_SIZE } from "./splitMetrics.js";
import { buildChatBody, buildMessageBar, type ShellView, buildChatHead, buildDrawer, buildFilesColumn, buildHeader, buildRail } from "./shellRegions.js";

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

export type ShellHandlers = {
  messages?: ShellMessageHandlers;
  /** Shared-component intents (wired by later shell plans). */
  onIntent?(intent: OverviewIntent | AgentsIntent): void;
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
};

export type ShellRegions = {
  readonly header: HTMLElement;
  readonly headerActions: HTMLElement;
  readonly headerMore: HTMLButtonElement;
  readonly rail: HTMLElement;
  readonly agents: HTMLElement;
  readonly agentsMount: HTMLElement;
  readonly running: HTMLElement;
  readonly runningMount: HTMLElement;
  readonly runningSearch: HTMLButtonElement;
  readonly searchRow: HTMLElement;
  readonly searchInput: HTMLInputElement;
  readonly searchClose: HTMLButtonElement;
  readonly searchStatus: HTMLElement;
  readonly searchResults: HTMLElement;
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
  readonly stripNav: HTMLElement;
  readonly stripMore: HTMLButtonElement;
  readonly stripAgentManagement: HTMLButtonElement;
  readonly railResize: HTMLElement;
  readonly railSplit: HTMLElement;
  readonly chatHeadMore: HTMLButtonElement;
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
  setBranch(branch: string | undefined): void;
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
  registerDrawer(key: DrawerKey, label: string, element: HTMLElement): void;
  openDrawer(key: DrawerKey): void;
  closeDrawer(restoreFocus?: boolean): void;
  drawerKey(): DrawerKey | undefined;
  sizes(): ShellSizes;
  setSizes(next: ShellSizes): void;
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
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeHint(key: string, value: string): void {
  try {
    if (typeof sessionStorage !== "undefined") sessionStorage.setItem(key, value);
  } catch {
    /* storage is a hint only */
  }
}

/** CSS custom properties: real CSSStyleDeclaration in browsers, a plain record
 * in the shared fake DOM. */
function setVar(node: HTMLElement, name: string, value: string): void {
  const style = node.style as CSSStyleDeclaration & Record<string, string>;
  if (typeof style.setProperty === "function") style.setProperty(name, value);
  else style[name] = value;
}

export function isNarrow(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function"
      && window.matchMedia("(max-width: 600px)").matches;
  } catch {
    return false;
  }
}

function viewportWidth(): number {
  return typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth > 0
    ? window.innerWidth
    : 1440;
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
    stripAgentManagement, stripDiagnostics, stripMore, agents, agentsMount, split, running, runningSearch, searchRow,
    searchInput, searchClose, searchStatus, searchResults, runningMount, railResize,
  } = buildRail(args.on);

  const {
    chat, chatHead, chatTitle, chatStateChip, chatStateDot, chatStateText, chatSubtitle, subtitleAgent,
    subtitleSep, subtitleProject, viewMenuToggle, viewMenu, viewMenuBody, chatActions, stop, newConversation,
    duplicateTab, sidebarToggle, filesToggle, chatHeadMore,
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
    runningSearch, searchRow, searchInput, searchClose, searchStatus, searchResults,
    chat, files: filesRegion, filesResize, filesToggle, sidebarToggle, stripFiles,
    chatBody, chatMount, scrim,
    chatEmpty, launcher, login,
    pendingRequests, pendingRequestList, pendingRequestsOverflow, pendingRequestsStatus,
    deliveryNotice, deliveryText,
    rejectedWork, rejectedWorkList, rejectedWorkOverflow, resumeEnded,
    failedWork, failedWorkList, failedWorkOverflow, failedWorkStatus,
    chatActions, chatStateChip, chatSubtitle, viewMenuToggle, viewMenu, viewMenuBody,
    paletteToggle, duplicateTab, drawer, drawerTitle, drawerClose, projectsToggle,
    stripNav, stripMore, stripAgentManagement, railResize, railSplit: split, chatHeadMore,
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

  /** Duplicate and End belong to a shown conversation, never to the launcher
   * or a project without a selected chat. */
  function syncConversationActions(): void {
    const conversationShown = currentSurface === "chat" && shellView.selectedChatId !== undefined;
    duplicateTab.hidden = !(conversationShown && projectLabel !== undefined);
    stop.hidden = !(conversationShown && stopScopeAllows);
  }

  // The one message bar of the window (built by `buildMessageBar`).
  const messages = buildMessageBar(root, args.on.messages, shellView);
  const drawerSections = new Map<DrawerKey, { label: string; element: HTMLElement }>([
    ["files", { label: "Files", element: filesRegion }],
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

  function applySizes(): void {
    const width = viewportWidth();
    const railWidth = clampRailWidth(sizes.railWidth, width);
    setVar(root, "--shell-rail-width", `${railWidth}px`);
    const railHeight = rail.offsetHeight > 0 ? rail.offsetHeight : (rail.clientHeight > 0 ? rail.clientHeight : 0);
    if (sizes.agentsHeight === null) {
      setVar(root, "--agents-height", "");
    } else {
      setVar(root, "--agents-height", `${clampAgentsHeight(sizes.agentsHeight, railHeight || 600)}px`);
    }
    const max = Math.max(RAIL_MIN, Math.min(RAIL_MAX, width - 240 - SEPARATOR_SIZE));
    railResize.setAttribute("aria-valuemax", String(max));
    railResize.setAttribute("aria-valuenow", String(Math.round(railWidth)));
    railResize.setAttribute("aria-valuetext", `${Math.round(railWidth)} pixels`);
    const splitMax = Math.max(REGION_MIN, (railHeight || 600) - REGION_MIN - SEPARATOR_SIZE);
    split.setAttribute("aria-valuemax", String(splitMax));
    const agentsHeight = clampAgentsHeight(sizes.agentsHeight, railHeight || 600);
    split.setAttribute("aria-valuenow", String(Math.round(agentsHeight)));
    split.setAttribute("aria-valuetext", `${Math.round(agentsHeight)} pixels`);

    // One width-derived layout state on every resize.
    const files = filesShellState(sizes, width, railWidth);
    const mode = isNarrow() ? "closed" : files.mode;
    body.dataset.files = mode;
    setVar(root, "--shell-files-width", `${files.width}px`);
    const hosted = filesRegion.dataset.hosted === "true";
    filesRegion.hidden = mode === "closed" && !hosted;
    filesResize.hidden = mode !== "column";
    const filesMax = Math.max(
      FILES_MIN_WIDTH,
      Math.min(FILES_MAX_WIDTH, width - railWidth - SEPARATOR_SIZE - CHAT_MIN - SEPARATOR_SIZE),
    );
    filesResize.setAttribute("aria-valuemax", String(filesMax));
    filesResize.setAttribute("aria-valuenow", String(Math.round(files.width)));
    filesResize.setAttribute("aria-valuetext", `${Math.round(files.width)} pixels`);
    filesToggle.setAttribute("aria-expanded", String(sizes.filesOpen && rightTab === "files"));
    sidebarToggle.setAttribute("aria-expanded", String(sizes.filesOpen && rightTab === "chat"));
    stripFiles.setAttribute("aria-expanded", String(sizes.filesOpen && rightTab === "files"));
  }

  function persistSizes(): void {
    writeHint(RAIL_WIDTH_KEY, String(clampRailWidthStatic(sizes.railWidth)));
    writeHint(AGENTS_HEIGHT_KEY, sizes.agentsHeight === null ? "" : String(sizes.agentsHeight));
  }

  function setSizes(next: ShellSizes): void {
    sizes = { ...next, railWidth: clampRailWidthStatic(next.railWidth) };
    applySizes();
  }

  function drawerSection(key: DrawerKey): { label: string; element: HTMLElement } | undefined {
    if (key === "agents") return { label: "Agents", element: agents };
    if (key === "running") return { label: "Running agents", element: running };
    if (key === "files" && rightTab === "chat") return { label: SIDEBAR_COPY.title, element: filesRegion };
    return drawerSections.get(key);
  }

  function labelDrawer(label: string): void {
    drawerTitle.textContent = label;
    // 6.3: the close control is a ghost icon; its old visible text stays as the
    // accessible name.
    drawerClose.setAttribute("aria-label", `Close ${label}`);
    drawerClose.title = `Close ${label}`;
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
    writeHint(DRAWER_KEY, key);
    applySizes();
    invoker = typeof document !== "undefined" ? document.activeElement as HTMLElement | undefined : undefined;
    drawerClose.focus();
  }

  function closeDrawer(restoreFocus = true): void {
    if (openKey === undefined) return;
    const section = drawerSection(openKey);
    const key = openKey;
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
    writeHint(DRAWER_KEY, "");
    applySizes();
    if (restoreFocus && invoker !== undefined && invoker.isConnected) invoker.focus();
    invoker = undefined;
  }

  // --- resize wiring -------------------------------------------------------
  applySizes();

  railResize.addEventListener("keydown", event => {
    const key = (event as KeyboardEvent).key;
    if (key === undefined) return;
    const next = stepRail(clampRailWidth(sizes.railWidth, viewportWidth()), key, (event as KeyboardEvent).shiftKey === true);
    if (key === "ArrowLeft" || key === "ArrowRight" || key === "Home" || key === "End" || key === "Enter" || key === " ") {
      event.preventDefault();
      setSizes({ ...sizes, railWidth: next });
      persistSizes();
    }
  });
  split.addEventListener("keydown", event => {
    const key = (event as KeyboardEvent).key;
    if (key === undefined) return;
    const railHeight = rail.offsetHeight > 0 ? rail.offsetHeight : 600;
    const current = clampAgentsHeight(sizes.agentsHeight, railHeight);
    const next = stepSplit(current, key, (event as KeyboardEvent).shiftKey === true, railHeight);
    if (key === "ArrowUp" || key === "ArrowDown" || key === "Home" || key === "End" || key === "Enter" || key === " ") {
      event.preventDefault();
      setSizes({ ...sizes, agentsHeight: next });
      persistSizes();
    }
  });
  // ArrowLeft grows Files, ArrowRight shrinks it.
  filesResize.addEventListener("keydown", event => {
    const key = (event as KeyboardEvent).key;
    if (key === undefined) return;
    if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End" && key !== "Enter" && key !== " ") return;
    event.preventDefault();
    const width = viewportWidth();
    const current = filesShellState(sizes, width, clampRailWidth(sizes.railWidth, width)).width;
    const next = stepShellFiles(current, key, (event as KeyboardEvent).shiftKey === true);
    setSizes({ ...sizes, filesWidth: next });
  });

  type DragEvent = { clientX?: number; clientY?: number; pointerId?: number; preventDefault?(): void };
  let drag: { kind: "rail" | "split" | "files"; start: number; value: number } | undefined;
  const beginDrag = (kind: "rail" | "split" | "files") => (event: Event): void => {
    const pointer = event as unknown as DragEvent;
    if (kind === "rail") drag = { kind, start: pointer.clientX ?? 0, value: clampRailWidth(sizes.railWidth, viewportWidth()) };
    else if (kind === "split") drag = { kind, start: pointer.clientY ?? 0, value: clampAgentsHeight(sizes.agentsHeight, rail.offsetHeight || 600) };
    else drag = {
      kind,
      start: pointer.clientX ?? 0,
      value: filesShellState(sizes, viewportWidth(), clampRailWidth(sizes.railWidth, viewportWidth())).width,
    };
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture?.(pointer.pointerId ?? 1);
  };
  const moveDrag = (event: Event): void => {
    if (drag === undefined) return;
    const pointer = event as unknown as DragEvent;
    if (drag.kind === "rail") {
      setSizes({ ...sizes, railWidth: clampRailWidth(drag.value + (pointer.clientX ?? 0) - drag.start, viewportWidth()) });
    } else if (drag.kind === "split") {
      // Agents sits above the split: dragging down grows it.
      setSizes({ ...sizes, agentsHeight: clampAgentsHeight(drag.value + (pointer.clientY ?? 0) - drag.start, rail.offsetHeight || 600) });
    } else {
      const width = viewportWidth();
      // Files sits on the right: dragging left (clientX decreases) grows it.
      const next = filesShellState(
        { filesWidth: drag.value + (drag.start - (pointer.clientX ?? 0)), filesOpen: true },
        width,
        clampRailWidth(sizes.railWidth, width),
      );
      setSizes({ ...sizes, filesWidth: next.width });
    }
  };
  const endDrag = (event: Event): void => {
    if (drag === undefined) return;
    (event.currentTarget as HTMLElement).releasePointerCapture?.((event as unknown as DragEvent).pointerId ?? 1);
    drag = undefined;
    persistSizes();
  };
  railResize.addEventListener("pointerdown", beginDrag("rail"));
  railResize.addEventListener("pointermove", moveDrag);
  railResize.addEventListener("pointerup", endDrag);
  railResize.addEventListener("pointercancel", endDrag);
  split.addEventListener("pointerdown", beginDrag("split"));
  split.addEventListener("pointermove", moveDrag);
  split.addEventListener("pointerup", endDrag);
  split.addEventListener("pointercancel", endDrag);
  filesResize.addEventListener("pointerdown", beginDrag("files"));
  filesResize.addEventListener("pointermove", moveDrag);
  filesResize.addEventListener("pointerup", endDrag);
  filesResize.addEventListener("pointercancel", endDrag);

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
    narrowQuery = window.matchMedia("(max-width: 600px)");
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
  type MenuSlot = "header" | "strip" | "chat";
  let openMenuSlot: { slot: MenuSlot; menu: ActionMenu } | undefined;

  function toggleSlotMenu(
    slot: MenuSlot,
    opener: HTMLElement,
    host: HTMLElement,
    items: readonly ActionMenuItem[],
    options: { className: string; menuId: string; menuFor: string; ariaLabel?: string },
  ): void {
    if (openMenuSlot?.slot === slot) {
      openMenuSlot.menu.close();
      return;
    }
    if (openMenuSlot !== undefined) openMenuSlot.menu.close(false);
    let menu: ActionMenu | undefined;
    menu = createActionMenu({
      opener, host, items,
      className: options.className,
      itemClassName: "header-more-item",
      menuFor: options.menuFor,
      outsideClickHost: document.body,
      restoreFocusOnOutsideClick: false,
      onClose: () => { if (menu !== undefined && openMenuSlot?.menu === menu) openMenuSlot = undefined; },
    });
    openMenuSlot = { slot, menu };
    menu.element.id = options.menuId;
    if (options.ariaLabel !== undefined) menu.element.setAttribute("aria-label", options.ariaLabel);
    menu.element.addEventListener("keydown", event => {
      if ((event as KeyboardEvent).key === "Tab") menu?.close(false);
    });
  }

  function slotKeydown(
    slot: MenuSlot,
    opener: HTMLElement,
    host: HTMLElement,
    items: readonly ActionMenuItem[],
    options: { className: string; menuId: string; menuFor: string; ariaLabel?: string },
  ): (event: Event) => void {
    return event => {
      const key = (event as KeyboardEvent).key;
      if (key !== "ArrowDown" && key !== "ArrowUp") return;
      event.preventDefault();
      if (openMenuSlot?.slot === slot) return;
      toggleSlotMenu(slot, opener, host, items, options);
    };
  }

  function bindMenu(
    slot: MenuSlot,
    opener: HTMLElement,
    host: HTMLElement,
    items: readonly ActionMenuItem[],
    options: { className: string; menuId: string; menuFor: string; ariaLabel?: string },
  ): void {
    opener.addEventListener("click", event => {
      event.stopPropagation();
      toggleSlotMenu(slot, opener, host, items, options);
    });
    opener.addEventListener("keydown", slotKeydown(slot, opener, host, items, options));
  }

  const drawerMenuItem = (label: string, iconName: "folder-open" | "settings" | "bot" | "activity", key: DrawerKey): ActionMenuItem => ({
    label,
    icon: () => icon(iconName, 14),
    // The menu closes (focus back on the opener) before `run`, so the drawer
    // records the opener as the control its close returns focus to.
    run: () => args.on.onOpenDrawer?.(key),
  });

  const shortcutsMenuItem: ActionMenuItem = { label: SHORTCUTS_COPY.title, icon: () => icon("info", 14), run: () => args.on.onOpenShortcuts?.() };

  const headerMenuItems: readonly ActionMenuItem[] = [
    drawerMenuItem("Projects", "folder-open", "projects"),
    drawerMenuItem("Settings", "settings", "settings"),
    drawerMenuItem("Agent management", "bot", "agent-management"),
    drawerMenuItem("Diagnostics", "activity", "diagnostics"),
    shortcutsMenuItem,
  ];
  bindMenu("header", headerMore, headerActions, headerMenuItems, {
    className: "header-more-menu", menuId: "header-more-menu", menuFor: "header-more",
  });

  // The mobile tab bar has five visible tabs; Settings, agent management and
  // diagnostics stay reachable through the same shared menu.
  const stripMenuItems: readonly ActionMenuItem[] = [
    drawerMenuItem("Settings", "settings", "settings"),
    drawerMenuItem("Agent management", "bot", "agent-management"),
    drawerMenuItem("Diagnostics", "activity", "diagnostics"),
    shortcutsMenuItem,
  ];
  bindMenu("strip", stripMore, stripNav, stripMenuItems, {
    className: "header-more-menu strip-more-menu",
    menuId: "strip-more-menu",
    menuFor: "strip-more",
    ariaLabel: "More",
  });

  // The mobile chat head's one overflow control reuses the real button handlers.
  const chatHeadMenuItems: readonly ActionMenuItem[] = [
    { label: "View options", icon: () => icon("eye", 14), run: () => { if (!viewMenuToggle.hidden) openViewMenu(); } },
    { label: SIDEBAR_COPY.title, icon: () => icon("panel-right", 14), run: () => sidebarToggle.click() },
    { label: "Files", icon: () => icon("folder-tree", 14), run: () => filesToggle.click() },
    { label: "End", icon: () => icon("x", 14), run: () => { if (!stop.hidden) stop.click(); } },
    { label: "New", icon: () => icon("plus", 14), run: () => newConversation.click() },
    { label: "Duplicate", icon: () => icon("copy", 14), run: () => { if (!duplicateTab.hidden) duplicateTab.click(); } },
  ];
  bindMenu("chat", chatHeadMore, chatHead, chatHeadMenuItems, {
    className: "header-more-menu chat-head-menu",
    menuId: "chat-head-menu",
    menuFor: "chat-head-more",
    ariaLabel: "Chat actions",
  });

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
      projectBranchName.textContent = branch ?? "";
      projectBranch.title = branch === undefined ? "" : `Git branch: ${branch}`;
      projectBranch.hidden = branch === undefined;
    },
    setProject(label) {
      const name = label?.name ?? "No project selected";
      projectLabel = label?.name;
      currentProjectPath = label?.path;
      syncConversationActions();
      projectName.textContent = name;
      switcherName.textContent = name;
      const switcherLabel = label === undefined ? "Projects" : `Projects: ${label.name}`;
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
      chatTitle.textContent = title ?? (shellView.selectedChatId === undefined ? "Chat" : "Conversation");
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
    registerDrawer(key, label, element) {
      drawerSections.set(key, { label, element });
    },
    openDrawer(key) {
      openDrawer(key);
    },
    closeDrawer(restoreFocus = true) {
      closeDrawer(restoreFocus);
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
