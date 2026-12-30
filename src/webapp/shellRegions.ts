// The static DOM of the browser shell, one builder per region in the order `createShell` calls them.
// Each builder creates its elements exactly as the frame always did and returns the ones the
// controller wires; `createShell` appends them and owns all behaviour.

import { COMMAND_COPY, SHARED_TERMS } from "../presentation/commandCopy.js";
import { FILES_MIN_WIDTH } from "../files/contract.js";
import { icon, type IconName } from "../webview/icons.js";
import { el } from "../webview/dom.js";
import { keyText } from "../webview/shortcuts.js";
import { brandLockup } from "./brand.js";
import { foldHeadingButton } from "./foldHeading.js";
import { RAIL_MIN, REGION_MIN } from "./shellSplit.js";
import { focusableIn } from "./focusable.js";
import { createMessageBarHandle, type MessageBarHandle } from "../webview/messageView.js";
import { messageText } from "../messages/catalog.js";
import type { MessageAnchor } from "../messages/model.js";
import type { ShellHandlers, ShellMessageHandlers } from "./shell.js";

function button(id: string, label: string, cls?: string): HTMLButtonElement {
  const node = el("button", id, cls);
  node.type = "button";
  node.textContent = label;
  return node;
}

/** 47 + round 3: a strip button is icon over a short label; the accessible
 * name stays the full label. The icon inherits `currentColor`. */
function stripIcon(id: string, label: string, name: IconName, short: string): HTMLButtonElement {
  const node = button(id, "");
  node.setAttribute("aria-label", label);
  node.title = label;
  node.appendChild(icon(name, 16));
  const text = el("span", "strip-label");
  text.setAttribute("aria-hidden", "true");
  text.textContent = short;
  node.appendChild(text);
  return node;
}

/** A 32px icon-only control. The old visible label moves
 * to aria-label and title, so role/name lookups keep matching. */
function iconButton(id: string, label: string, name: IconName, size: 14 | 16 = 16): HTMLButtonElement {
  const node = button(id, "", "acp-icon-btn");
  node.setAttribute("aria-label", label);
  node.title = label;
  node.appendChild(icon(name, size));
  return node;
}

/** The header: brand, project switcher and the header actions (palette, bell, More menu). */
export function buildHeader() {
  const header = el("header", "shell-header");
  const identity = el("div", "shell-identity");
  // The visible name lives in the switcher; this mirror keeps the existing
  // #shell-project-name reads working without a second visible title.
  const projectName = el("span", "shell-project-name");
  const projectPath = el("span", "shell-project-path");
  const projectBranch = el("span", "shell-project-branch");
  projectBranch.hidden = true;
  const projectBranchName = document.createElement("span");
  projectBranch.append(icon("git-branch", 14), projectBranchName);
  const projectsToggle = button("projects-toggle", "", "project-switcher");
  projectsToggle.setAttribute("aria-controls", "shell-drawer");
  projectsToggle.setAttribute("aria-expanded", "false");
  projectsToggle.setAttribute("aria-label", SHARED_TERMS.panels.projects);
  const switcherName = el("span", undefined, "project-switcher-name");
  switcherName.textContent = SHARED_TERMS.emptyStates.noProjectSelected;
  projectsToggle.append(switcherName, icon("chevron-down", 14));
  projectName.textContent = SHARED_TERMS.emptyStates.noProjectSelected;
  projectPath.hidden = true;
  identity.append(brandLockup(20), projectName, projectsToggle, projectPath, projectBranch);
  const headerActions = el("div", "shell-header-actions");
  // 7.3: the palette stays reachable at every width; the drawers live in the
  // More menu here and in the rail strip at narrow widths.
  const paletteToggle = iconButton("command-palette", "Command palette", "search");
  paletteToggle.title = `Command palette (${keyText("palette")})`;
  paletteToggle.setAttribute("aria-haspopup", "dialog");
  paletteToggle.setAttribute("aria-keyshortcuts", "Control+K Meta+K");
  const headerMore = iconButton("header-more", "More", "ellipsis");
  headerMore.setAttribute("aria-haspopup", "menu");
  headerMore.setAttribute("aria-controls", "header-more-menu");
  headerMore.setAttribute("aria-expanded", "false");
  headerActions.append(
    paletteToggle,
    headerMore,
  );
  header.append(identity, headerActions);
  return {
    header, projectName, projectPath, projectBranch, projectBranchName, projectsToggle, switcherName, headerActions, headerMore,
    paletteToggle,
  };
}

/** The left rail: narrow strip, agents region, the split and the running region, then the rail separator. */
export function buildRail(on: ShellHandlers) {
  const rail = el("aside", "shell-rail");
  rail.setAttribute("aria-label", SHARED_TERMS.panels.chats);

  const stripNav = el("nav", "shell-strip-nav");
  stripNav.setAttribute("aria-label", "Shell surfaces");
  const stripAgents = stripIcon("strip-agents", COMMAND_COPY["panel.savedSessions"].surfaces.panel, "list-checks", COMMAND_COPY["panel.savedSessions"].surfaces.panel);
  const stripRunning = stripIcon("strip-running", SHARED_TERMS.panels.chats, "play", SHARED_TERMS.panels.chats);
  const stripFiles = stripIcon("strip-files", COMMAND_COPY["panel.files"].label, "folder-tree", COMMAND_COPY["panel.files"].label);
  stripFiles.setAttribute("aria-controls", "shell-drawer");
  const stripProjects = stripIcon("strip-projects", SHARED_TERMS.panels.projects, "folder-open", SHARED_TERMS.panels.projects);
  const stripSettings = stripIcon("strip-settings", SHARED_TERMS.panels.settings, "settings", SHARED_TERMS.panels.settings);
  const stripAgentManagement = stripIcon("strip-agent-management", COMMAND_COPY["panel.agentDefinitions"].label, "bot", COMMAND_COPY["panel.agentDefinitions"].short);
  const stripDiagnostics = stripIcon("strip-diagnostics", SHARED_TERMS.panels.diagnostics, "activity", SHARED_TERMS.panels.diagnostics);
  // Round 3 mobile tab bar: the fifth visible tab opens the drawer extras.
  const stripMore = stripIcon("strip-more", "More", "ellipsis", "More");
  stripMore.setAttribute("aria-haspopup", "menu");
  stripMore.setAttribute("aria-controls", "strip-more-menu");
  stripMore.setAttribute("aria-expanded", "false");
  const stripSeparator = el("div", "shell-strip-separator");
  // The stylesheet selects the class; the id alone rendered nothing.
  stripSeparator.classList.add("shell-strip-separator");
  stripSeparator.setAttribute("aria-hidden", "true");
  stripNav.append(
    stripAgents,
    stripRunning,
    stripFiles,
    stripSeparator,
    stripProjects,
    stripSettings,
    stripAgentManagement,
    stripDiagnostics,
    stripMore,
  );

  const agents = el("section", "agents-region");
  agents.dataset.region = "agents";
  agents.setAttribute("aria-labelledby", "agents-heading");
  const agentsHead = el("div", undefined, "region-head");
  const agentsHeading = el("h2", "agents-heading");
  const agentsLabel = COMMAND_COPY["panel.savedSessions"].surfaces.panel;
  const agentsToggle = foldHeadingButton({
    key: "fold:agents", label: agentsLabel, expanded: true, controls: "agents-body",
    onToggle: () => { on.onToggleFold?.("agents"); },
  });
  const agentsPlain = el("span", undefined, "region-heading-text");
  agentsPlain.textContent = agentsLabel;
  agentsHeading.append(agentsToggle, agentsPlain);
  agentsHead.appendChild(agentsHeading);
  const agentsMount = el("div", undefined, "region-body");
  agentsMount.id = "agents-body";
  agentsMount.dataset.role = "agents-mount";
  agents.append(agentsHead, agentsMount);

  const split = el("div", "rail-split");
  split.setAttribute("role", "separator");
  split.setAttribute("aria-orientation", "horizontal");
  split.setAttribute("aria-label", "Resize agents and chats");
  split.setAttribute("aria-valuemin", String(REGION_MIN));
  split.tabIndex = 0;

  const running = el("section", "running-region");
  running.dataset.region = "running";
  running.setAttribute("aria-labelledby", "running-heading");
  const runningHead = el("div", undefined, "region-head");
  const runningHeading = el("h2", "running-heading");
  const runningLabel = SHARED_TERMS.panels.chats;
  const runningToggle = foldHeadingButton({
    key: "fold:chats", label: runningLabel, expanded: true, controls: "running-body",
    onToggle: () => { on.onToggleFold?.("chats"); },
  });
  const runningPlain = el("span", undefined, "region-heading-text");
  runningPlain.textContent = runningLabel;
  runningHeading.append(runningToggle, runningPlain);
  const runningSearch = iconButton("running-search", COMMAND_COPY["command.findChat"].searchAria, "search");
  runningSearch.setAttribute("aria-expanded", "false");
  runningSearch.setAttribute("aria-controls", "running-search-row");
  // The launcher gets a rail entry point beside search.
  const runningNew = iconButton("running-new", `${COMMAND_COPY["chat.new"].label} in rail`, "plus");
  runningNew.addEventListener("click", () => on.onNewConversation?.());
  runningHead.append(runningHeading, runningSearch, runningNew);
  const searchRow = el("div", "running-search-row");
  searchRow.id = "running-search-row";
  searchRow.hidden = true;
  const searchInput = el("input", "running-search-input");
  searchInput.type = "search";
  searchInput.placeholder = COMMAND_COPY["command.findChat"].placeholder;
  searchInput.setAttribute("aria-label", COMMAND_COPY["command.findChat"].searchAria);
  const searchClose = button("running-search-close", "Close search");
  searchRow.append(searchInput, searchClose);
  const searchStatus = el("p", "running-search-status");
  searchStatus.setAttribute("role", "status");
  searchStatus.setAttribute("aria-live", "polite");
  const searchResults = el("section", "running-search-results");
  searchResults.setAttribute("role", "list");
  searchResults.setAttribute("aria-label", "Search results");
  searchResults.hidden = true;
  const runningMount = el("div", undefined, "region-body");
  runningMount.id = "running-body";
  runningMount.dataset.role = "running-mount";
  running.append(runningHead, searchRow, searchStatus, searchResults, runningMount);

  rail.append(stripNav, agents, split, running);

  const railResize = el("div", "rail-resize");
  railResize.setAttribute("role", "separator");
  railResize.setAttribute("aria-orientation", "vertical");
  railResize.setAttribute("aria-label", "Resize left rail");
  railResize.setAttribute("aria-valuemin", String(RAIL_MIN));
  railResize.tabIndex = 0;
  return {
    rail, stripNav, stripAgents, stripRunning, stripFiles, stripProjects, stripSettings, stripAgentManagement,
    stripDiagnostics, stripMore, agents, agentsMount, split, running, runningSearch, searchRow, searchInput, searchClose,
    searchStatus, searchResults, runningMount, railResize,
    agentsHeading, agentsToggle, agentsPlain, runningHeading, runningToggle, runningPlain,
  };
}

/** The chat region and its head: title, state chip, subtitle, View menu and the chat actions. */
export function buildChatHead() {
  const chat = el("section", "chat-region");
  chat.dataset.region = "chat";
  // Nothing has been presented yet; never let an absent value read as live.
  chat.dataset.display = "loading";
  chat.setAttribute("aria-labelledby", "chat-region-title");
  const chatHead = el("div", "chat-region-head");
  const chatTitle = el("h2", "chat-region-title");
  chatTitle.textContent = SHARED_TERMS.panels.chat;
  // The live state word and the "agent · project" subtitle.
  // `[data-role='banner-state']` stays the renderer's projection; main.ts
  // mirrors the same frame here.
  const chatStateChip = el("span", "chat-state-chip", "acp-chip chat-state-chip");
  chatStateChip.hidden = true;
  const chatStateDot = el("span", undefined, "acp-dot");
  chatStateDot.setAttribute("aria-hidden", "true");
  const chatStateText = el("span", undefined, "chat-state-text");
  chatStateChip.append(chatStateDot, chatStateText);
  const chatSubtitle = el("p", "chat-subtitle");
  chatSubtitle.id = "chat-subtitle";
  chatSubtitle.hidden = true;
  const subtitleAgent = el("span", undefined, "chat-subtitle-agent");
  const subtitleSep = el("span", undefined, "chat-subtitle-sep");
  subtitleSep.textContent = "·";
  subtitleSep.setAttribute("aria-hidden", "true");
  const subtitleProject = el("span", undefined, "chat-subtitle-project");
  chatSubtitle.append(subtitleAgent, subtitleSep, subtitleProject);
  // The View menu re-parents the shared visibility pair here; the
  // button stays out of #chat-actions so the action order is untouched.
  const headTools = el("div", "chat-head-tools");
  // Files is a panel toggle beside the View button, not a top-bar icon.
  const filesToggle = iconButton("files-toggle", COMMAND_COPY["panel.files"].label, "folder-tree");
  filesToggle.setAttribute("aria-controls", "files-region");
  filesToggle.setAttribute("aria-expanded", "false");
  const sidebarToggle = iconButton("chat-sidebar-toggle", `${SHARED_TERMS.thisChat} (${keyText("chatSidebar")})`, "panel-right");
  sidebarToggle.setAttribute("aria-controls", "files-region");
  sidebarToggle.setAttribute("aria-expanded", "false");
  const viewMenuToggle = iconButton("chat-view-toggle", COMMAND_COPY["view.options"].label, "eye");
  viewMenuToggle.setAttribute("aria-controls", "chat-view-menu");
  viewMenuToggle.setAttribute("aria-expanded", "false");
  viewMenuToggle.hidden = true;
  const viewMenu = el("div", "chat-view-menu");
  viewMenu.id = "chat-view-menu";
  viewMenu.hidden = true;
  viewMenu.setAttribute("role", "group");
  viewMenu.setAttribute("aria-label", COMMAND_COPY["view.options"].label);
  const viewMenuBody = el("div", "chat-view-menu-body");
  viewMenu.append(viewMenuBody);
  headTools.append(sidebarToggle, filesToggle, viewMenuToggle, viewMenu);
  const chatActions = el("div", "chat-actions");
  // The scoped stop control targets the presented root only;
  // visibility follows the host-confirmed selection, never an optimistic click.
  // This control ends the agent process; the composer's Stop owns
  // the red turn-cancel. Neutral ghost, a neutral glyph, the word "Close".
  const stop = button("stop-chat", COMMAND_COPY["chat.stopAndClose"].short);
  stop.setAttribute("aria-label", COMMAND_COPY["chat.stopAndClose"].accessibleName);
  stop.title = COMMAND_COPY["chat.stopAndClose"].accessibleName;
  stop.prepend(icon("x", 14));
  stop.hidden = true;
  const newConversation = button("new-conversation", COMMAND_COPY["chat.new"].short);
  newConversation.setAttribute("aria-label", COMMAND_COPY["chat.new"].label);
  newConversation.title = COMMAND_COPY["chat.new"].label;
  newConversation.prepend(icon("plus", 14));
  // Third action, project-gated like New. The
  // label rides beside the icon from 900px; below it the accessible name and
  // title carry the icon-only control.
  const duplicateTab = iconButton("duplicate-tab", COMMAND_COPY["command.duplicate"].label, "copy", 14);
  const duplicateLabel = el("span", undefined, "duplicate-label");
  duplicateLabel.textContent = COMMAND_COPY["command.duplicate"].short;
  duplicateTab.append(duplicateLabel);
  duplicateTab.hidden = true;
  chatActions.append(stop, newConversation, duplicateTab);
  // Round 3 mobile head: one overflow control holds the head actions.
  const chatHeadMore = iconButton("chat-head-more", "Chat actions", "ellipsis");
  chatHeadMore.setAttribute("aria-haspopup", "menu");
  chatHeadMore.setAttribute("aria-controls", "chat-head-menu");
  chatHeadMore.setAttribute("aria-expanded", "false");
  chatHead.append(chatTitle, chatStateChip, chatSubtitle, headTools, chatActions, chatHeadMore);
  return {
    chat, chatHead, chatTitle, chatStateChip, chatStateDot, chatStateText, chatSubtitle, subtitleAgent,
    subtitleSep, subtitleProject, viewMenuToggle, viewMenu, viewMenuBody, chatActions, stop, newConversation,
    duplicateTab, sidebarToggle, filesToggle, chatHeadMore,
  };
}

/** The chat body slots: pending requests, delivery notice, rejected and failed work, then the mount, empty and launcher surfaces. */
export function buildChatBody() {
  /** One `section > h3 + ul + sr-only overflow` slot. */
  function listSection(
    id: string,
    headingText: string,
    listId: string,
    overflowText: string,
  ): { section: HTMLElement; list: HTMLElement; overflow: HTMLElement } {
    const section = el("section", id);
    section.setAttribute("aria-labelledby", `${id}-heading`);
    section.hidden = true;
    section.dataset.count = "0";
    const heading = el("h3", `${id}-heading`);
    heading.textContent = headingText;
    const list = el("ul", listId);
    list.setAttribute("role", "list");
    const overflow = el("p", `${id}-overflow`, "sr-only");
    overflow.hidden = true;
    overflow.textContent = overflowText;
    section.append(heading, list, overflow);
    return { section, list, overflow };
  }

  const chatBody = el("div", "chat-body");
  // The pending-request strip is the second
  // #chat-body child — after the notices, before the host-inserted stop
  // surfaces and the chat mount. Built once, hidden by the attribute.
  const {
    section: pendingRequests,
    list: pendingRequestList,
    overflow: pendingRequestsOverflow,
  } = listSection(
    "pending-requests",
    "Pending requests",
    "pending-request-list",
    "More requests are listed below. Scroll the request list.",
  );
  const pendingRequestsStatus = el("p", "pending-requests-status", "sr-only");
  pendingRequestsStatus.setAttribute("role", "status");
  pendingRequestsStatus.setAttribute("aria-live", "polite");
  // The persistent, chat-owned delivery uncertainty notice.
  // Built once, hidden by the attribute, no control and not a live region.
  const deliveryNotice = el("section", "delivery-notice");
  deliveryNotice.setAttribute("aria-labelledby", "delivery-notice-heading");
  deliveryNotice.hidden = true;
  const deliveryHeading = el("h3", "delivery-notice-heading");
  deliveryHeading.textContent = messageText("section.delivery");
  const deliveryText = el("p", "delivery-notice-text");
  deliveryNotice.append(deliveryHeading, deliveryText);
  // The tab-private rejected-work slot. Built
  // once, hidden by the attribute. It holds a title, an ordinal and a count —
  // never text, a preview or an action id.
  const {
    section: rejectedWork,
    list: rejectedWorkList,
    overflow: rejectedWorkOverflow,
  } = listSection(
    "rejected-work",
    messageText("section.rejected-work"),
    "rejected-work-list",
    "More unsent messages are listed below. Scroll the list.",
  );
  // The selected root ended while this tab was
  // away. A static sentence — not focusable, not a live region. The
  // composition root places it after the inherited stop-ended surface.
  const resumeEnded = el("p", "resume-ended");
  resumeEnded.hidden = true;
  // The shared failed-work section. Chat-owned, not
  // tab-private; built once, hidden by the attribute. Appended immediately
  // before the chat mount so the composition root's stop surfaces land after
  // it. Its status line sits outside the section, so it still announces when
  // the last row hides the section.
  const {
    section: failedWork,
    list: failedWorkList,
    overflow: failedWorkOverflow,
  } = listSection(
    "failed-work",
    messageText("section.failed-work"),
    "failed-work-list",
    "More failed messages are listed below. Scroll the list.",
  );
  failedWork.dataset.overflow = "false";
  const failedWorkStatus = el("p", "failed-work-status", "sr-only");
  failedWorkStatus.setAttribute("role", "status");
  failedWorkStatus.setAttribute("aria-live", "polite");
  const chatMount = el("div", "chat-mount");
  chatMount.dataset.role = "chat-mount";
  const chatEmpty = el("div");
  chatEmpty.dataset.role = "chat-empty";
  chatEmpty.hidden = true;
  const launcher = el("section");
  launcher.dataset.role = "launcher";
  launcher.hidden = true;
  const login = el("section", undefined, "login-surface");
  login.dataset.role = "login";
  login.hidden = true;
  chatBody.append(
    pendingRequests, pendingRequestsStatus,
    deliveryNotice,
    rejectedWork, resumeEnded,
    failedWork, failedWorkStatus,
    chatMount, chatEmpty, launcher, login,
  );
  return {
    chatBody, pendingRequests, pendingRequestList, pendingRequestsOverflow, pendingRequestsStatus,
    deliveryNotice, deliveryText, rejectedWork, rejectedWorkList, rejectedWorkOverflow, resumeEnded,
    failedWork, failedWorkList, failedWorkOverflow, failedWorkStatus, chatMount, chatEmpty, launcher, login,
  };
}

/** The Files column container and its separator. */
export function buildFilesColumn() {
  // The fourth column — built once, moved into the
  // drawer at ≤600px, never remounted. The view fills its internals.
  const filesResize = el("div", "files-resize");
  filesResize.setAttribute("role", "separator");
  filesResize.setAttribute("aria-orientation", "vertical");
  filesResize.setAttribute("aria-label", "Resize files");
  filesResize.setAttribute("aria-valuemin", String(FILES_MIN_WIDTH));
  filesResize.tabIndex = 0;
  filesResize.hidden = true;
  const filesRegion = el("section", "files-region");
  filesRegion.dataset.region = "files";
  filesRegion.setAttribute("aria-labelledby", "files-heading");
  filesRegion.dataset.hosted = "false";
  filesRegion.hidden = true;
  return {
    filesResize, filesRegion,
  };
}

/** The one drawer: scrim, dialog and its head. */
export function buildDrawer() {
  const scrim = el("div", "shell-scrim");
  scrim.hidden = true;
  const drawer = el("aside", "shell-drawer");
  drawer.setAttribute("role", "dialog");
  drawer.setAttribute("aria-modal", "true");
  drawer.hidden = true;
  const drawerHead = el("div", "shell-drawer-head");
  const drawerTitle = el("h2", "shell-drawer-title");
  const drawerClose = iconButton("shell-drawer-close", "Close", "x");
  drawerHead.append(drawerTitle, drawerClose);
  return {
    scrim, drawer, drawerHead, drawerTitle, drawerClose,
  };
}

/** What the message bar's view reads of the shell's current selection. */
export type ShellView = { selectedChatId: string | undefined; selectedChildId: string | undefined };

/** The one message bar of the window, bound to the shell's current selection. */
export function buildMessageBar(
  root: HTMLElement,
  messageHandlers: ShellMessageHandlers | undefined,
  shellView: ShellView,
): MessageBarHandle {
  // The one message bar of the window: the last child of the root, full width
  // under rail, chat and files, present on every surface. The chat view binds a
  // second layer over this one while it is mounted.
  const messages = createMessageBarHandle({
    mount: root,
    onOpenChange: (open) => messageHandlers?.onOpenChange(open),
    onChange: () => messageHandlers?.onChange(),
  });
  /** "Go to" for one of the form sections the bar lists; nothing else lives outside the chat view. */
  function goToSection(anchor: Extract<MessageAnchor, { kind: "card" }>): void {
    const section = root.querySelector<HTMLElement>(`#${anchor.cardId}`);
    if (section === null || section.hidden) return;
    const target = focusableIn(section)[0];
    if (target !== undefined) target.focus();
    section.scrollIntoView?.({ block: "nearest" });
  }
  messages.bind({
    view: () => {
      const projectId = messageHandlers?.projectId();
      return {
        ...(projectId !== undefined ? { projectId } : {}),
        ...(shellView.selectedChatId !== undefined ? { chatId: shellView.selectedChatId } : {}),
        ...(shellView.selectedChatId !== undefined && shellView.selectedChildId !== undefined ? { childId: shellView.selectedChildId } : {}),
      };
    },
    names: {
      project: (projectId) => messageHandlers?.projectName(projectId) ?? projectId,
      chat: (chatId) => messageHandlers?.chatTitle(chatId) ?? chatId,
      child: (chatId, childId) => messageHandlers?.childName(chatId, childId) ?? childId,
    },
    onAction: (message, actionId) => {
      if (actionId === "details") messageHandlers?.onDetails(message);
      if (message.owner === "host") messageHandlers?.onHostAction?.(message, actionId);
    },
    onDismiss: (message) => messageHandlers?.onDismiss(message),
    goTo: goToSection,
  });
  return messages;
}
