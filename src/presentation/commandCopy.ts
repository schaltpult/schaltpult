// One catalog of user-facing command names and shared UI terms.
// Leaf module: no DOM, Node, vscode or host imports, and no import of
// src/messages/ (message-center entries quote command names from here).
//
// Command ids are new and never cross the wire. Catalog strings carry no
// ellipsis (progress text is the exception); surfaces add it with
// `withEllipsis` where convention 2 asks for it.

/** Appends the surface-owned ellipsis to a catalog string. */
export function withEllipsis(text: string): string {
  return `${text}…`;
}

export type SurfaceName = "terminal" | "vscode" | "panel";

/** Panel names that other catalog sentences quote. */
const CHATS = "Chats";
const SETTINGS = "Settings";

/** Shared terms that are not commands. */
export const SHARED_TERMS = {
  thisChat: "This chat",
  needsInput: "Needs input",
  /** Work state "Running"; distinct from the sidebar heading of the same text. */
  runningWork: "Running",
  stop: "Stop",
  marks: {
    on: "On",
    off: "Off",
  },
  cancel: "Cancel",
  showLabel: ({ label }: { label: string }) => `Show ${label}`,
  closeLabel: ({ label }: { label: string }) => `Close ${label}`,
  moreActionsFor: ({ title }: { title: string }) => `More actions for ${title}`,
  subagentsOf: ({ title }: { title: string }) => `Subagents of ${title}`,
  fallbackChatTitle: "this chat",
  stopAria: {
    background: ({ label }: { label: string }) => `Stop ${label}`,
    toolCall: "Stop this tool call",
    terminal: "Stop this terminal",
  },
  panels: {
    projects: "Projects",
    settings: SETTINGS,
    diagnostics: "Diagnostics",
    chats: CHATS,
    /** The whole left pane of the web app. */
    agentsAndChats: "Agents and chats",
    chat: "Chat",
    subagentChat: "Subagent chat",
    openAgentDefinitions: "Open agent definitions",
  },
  emptyStates: {
    noOpenChats: "No open chats",
    loadingOpenChats: "Loading open chats",
    overviewBody: "Open chats appear here. Earlier sessions live in Agents.",
    overviewBodyBrowser: "Open chats appear here.",
    noChatOpen: "No chat is open.",
    noChatsInProject: "No chats in this project",
    noChatSelected: "No chat selected",
    noChatSelectedBody: `Start a chat or choose one from ${CHATS}.`,
    noMessagesYet: "No messages yet — send a prompt to begin.",
    readyToBegin: "Ready. Send a message to begin.",
    noCurrentMessages: "No current messages",
    noRecentMessages: "No recent messages",
    noAgentsConfigured: "No agents configured.",
    noAgentsConfiguredTitle: "No agents configured",
    noAgentsConfiguredBody: "Add an agent definition, then start a chat.",
    noAgentsConfiguredHelp: `No agents configured. Add agent definitions under \`schaltpult.agents\` in ${SETTINGS}.`,
    noAgents: "No agents",
    noAgentsInProject: "This project has no agents.",
    noProjectSelected: "No project selected",
    noProjectSelectedBody: "Open a saved project or enter an absolute path.",
    directoryUnavailable: "Working directory unavailable",
    directoryUnavailableBody: "This project's directory is not available. Reopen the project from Projects or choose another project.",
    startingAgent: {
      progress: ({ name }: { name: string }) => {
        const trimmed = name.trim();
        return trimmed.length > 0 ? `Starting ${trimmed}…` : "Starting the agent…";
      },
    },
    chooseChatInList: ({ chatsKey, newChatKey }: { chatsKey: string; newChatKey: string }) =>
      `Choose a chat in the list (${chatsKey}), or start a new one (${newChatKey}).`,
    noChatsPressKey: ({ newChatKey }: { newChatKey: string }) => `This project has no chats. Press ${newChatKey} to start one.`,
    startChat: { progress: "Starting the chat…" },
    filesChooseProjectBody: "Choose a saved project in Projects to browse its files.",
    emptyFolder: "Empty folder",
    emptyFolderBody: "This folder has no entries.",
    noVisibleEntries: "No visible entries",
    noVisibleEntriesBody: "This folder contains only hidden entries. Choose Show hidden to include them.",
    noFileOpen: "No file open",
    noFileOpenBody: "Choose a file in the tree to read it.",
    filesNoProject: "No project",
    panelEmpty: {
      nothingToShow: "Nothing to show here.",
      noMessages: "No messages.",
      noUnsentText: "No unsent text is kept.",
      noFiles: "No files.",
      nothingRunningInBackground: "Nothing runs in the background.",
      noEntryForAgent: "The agent offers nothing for this entry.",
      noOptionByAgent: "The agent no longer offers this option.",
      noOptionsNamed: "The agent has not named any options. Some agents do so after the first message.",
      noOfferForMessage: "The agent offers this for no message now.",
      nothingQueued: "Nothing is queued.",
      messageNotScheduled: "This message is not scheduled any more.",
      noPromptSaved: "No prompt is saved.",
      nothingToCopy: "Nothing to copy yet.",
      noAnswerYet: "There is no answer yet.",
      noComments: "No comments.",
      agentDefinitionGone: "This agent definition no longer exists.",
      subagentGone: "This subagent is gone.",
      chatClosed: "This chat is closed.",
    },
  },
  worktreeNamed: ({ name }: { name: string }) => `${name} (worktree)`,
  sidebar: {
    context: "Context",
    planUsage: "Plan usage",
    queued: "Queued",
    plan: "Plan",
    running: "Running",
    nearlyFull: "Nearly full",
    nearLimit: "Near limit",
    held: "Held",
    changesScope: "In the whole project, whoever changed it",
    worktrees: ({ count }: { count: number }) => `${count} worktree${count === 1 ? "" : "s"}`,
    moreFiles: ({ count }: { count: number }) => `${count} more file${count === 1 ? "" : "s"}`,
    gone: "This is not shown in the chat. Its display may be set to hidden.",
    showAll: "Show all",
    empty: "The agent has reported no context use, plan or running work yet, and no message waits.",
  },
  counts: {
    needsInput: ({ count }: { count: number }) => count === 1 ? "1 needs input" : `${count} need input`,
    queuedBadge: ({ count }: { count: number }) => `${count} queued`,
    queuedChipAria: ({ count }: { count: number }) => count === 1 ? "1 message queued" : `${count} messages queued`,
    backgroundTasks: ({ count }: { count: number }) => count > 0 ? `${count} background task${count === 1 ? "" : "s"}` : "",
    backgroundRunning: ({ count }: { count: number }) =>
      count > 0 ? `${count} background task${count === 1 ? "" : "s"} ${count === 1 ? "is" : "are"} still running` : undefined,
    queuedLoss: ({ queued, next }: { queued: number; next: number }) => {
      const parts: string[] = [];
      if (queued > 0) parts.push(`${queued} queued prompt${queued === 1 ? "" : "s"}`);
      if (next > 0) parts.push(`${next} prompt${next === 1 ? "" : "s"} about to send`);
      return parts.length > 0 ? `${parts.join(" and ")} will be lost.` : undefined;
    },
  },
  away: {
    plain: "New since your last view",
    prefix: "Since you left",
    turns: ({ count }: { count: number }) => count === 1 ? "1 turn finished" : `${count} turns finished`,
    failed: ({ count }: { count: number }) => count === 1 ? "1 tool failed" : `${count} tools failed`,
    questions: ({ count }: { count: number }) => count === 1 ? "1 question open" : `${count} questions open`,
    permissions: ({ count }: { count: number }) =>
      count === 1 ? "1 permission request open" : `${count} permission requests open`,
  },
} as const;

export const COMMAND_COPY = {
  // --- 1. Chat / card commands ---------------------------------------------
  "chat.new": {
    label: "New chat",
    short: "New",
    help: "Start a new chat",
    start: "Start chat",
    heading: "Start a chat",
    progress: "Starting chat…",
    lead: "Start a chat without closing your other chats.",
    changeFolder: "Change folder",
    unknownAgentHint: "Reopening needs this agent's capabilities, which are not known yet. Start a chat with it once.",
    withTarget: ({ target }: { target: string }) => `New chat in ${target}`,
    surfaces: { terminal: "New chat in this project" },
  },
  "chat.newFromOverview": {
    label: "New chat from overview",
  },
  "chat.newWithAgent": {
    label: "New chat with this agent",
    withAgent: ({ agent }: { agent: string }) => `New chat with ${agent}`,
  },
  "chat.continueWith": {
    label: "Continue with",
    title: "Continue with another agent",
    withAgent: ({ agent }: { agent: string }) => `Continue with ${agent}`,
    help: "Open a new chat with another agent and put this chat's messages into its message box",
  },
  "chat.rename": {
    label: "Rename chat",
    thisChat: "Rename this chat",
    inputAria: ({ title }: { title: string }) => `Rename ${title}`,
  },
  "chat.markUnread": {
    label: "Mark as unread",
    thisChat: "Mark this chat as unread",
  },
  "chat.pin": {
    label: "Pin chat to the top",
    thisChat: "Pin this chat to the top",
  },
  "chat.unpin": {
    label: "Unpin chat",
    thisChat: "Unpin this chat",
  },
  "turn.stop": {
    label: "Stop turn",
    thisChat: "Stop this turn",
    short: "Stop",
    tooltip: ({ key }: { key: string }) => `Stop turn (${key})`,
    help: "Stop the turn",
  },
  "chat.restart": {
    label: "Restart the agent",
    question: "Restart the agent?",
    confirm: "Restart now",
    cancel: "Keep waiting",
  },
  "chat.stopAndClose": {
    label: "Stop and close chat",
    thisChat: "Stop and close this chat",
    short: "Close",
    accessibleName: "Close: stop and close this chat",
    question: ({ title }: { title: string }) => `Stop and close ${title}?`,
    questionThis: "Stop and close this chat?",
    questionWithAgent: ({ title, agent }: { title: string; agent: string }) => `Stop and close ${title} (${agent})?`,
    closeReason: "This chat has a running turn or an unsent draft.",
    confirm: "Stop and close",
    cancel: "Keep open",
  },
  "chat.markAllRead": {
    label: "Mark all read",
  },
  "chat.nextNeedingInput": {
    label: "Go to next chat needing input",
    short: "Next needing input",
    accessibleName: "Next needing input: go to the next chat needing input",
    help: "Go to the next chat that needs your answer",
  },
  "chat.fork": {
    label: "Fork chat",
    thisChat: "Fork this chat",
    tooltip: "Copy this chat into a new chat",
  },
  "chat.forkAtMessage": {
    label: "Fork or go back at a message",
  },
  "message.editInNewFork": {
    label: "Edit in new chat (fork)",
  },
  "message.forkFromHere": {
    label: "Fork from here",
  },
  "message.rewind": {
    label: "Edit here (rewind)",
    question: "Remove this message and everything after it? This can't be undone. Files changed since then stay as they are.",
    attachments: "Its attachments have to be added again.",
    confirm: "Remove and edit",
    cancel: "Cancel",
    progress: "Going back…",
  },

  // --- 2. Transcript / View-menu commands ----------------------------------
  "transcript.find": {
    label: "Find in this chat",
    help: ({ key }: { key: string }) => `Search the messages and the tools, folded ones too (${key})`,
  },
  "transcript.reviewChanges": {
    label: "Review changes",
    title: "Changes in this chat",
    back: "Back to chat",
    waiting: "The agent is waiting for your answer in the chat.",
    help: "Every file this chat's tools changed, with the diffs",
    summary: ({ files, added, removed }: { files: number; added: number; removed: number }) =>
      `${files} file${files === 1 ? "" : "s"} +${added} -${removed}`,
    failedEdits: ({ count }: { count: number }) =>
      `${count} edit${count === 1 ? "" : "s"} of failed tools ${count === 1 ? "is" : "are"} left out.`,
  },
  "transcript.uncommittedChanges": {
    label: "Uncommitted changes",
    help: "Every file of this project that differs from the last commit, whoever changed it",
    refresh: "Read again",
  },
  "chat.worktrees": {
    label: "Worktrees",
    help: "Give the agent a folder and a branch of its own, and remove those that are done",
    branch: "Branch name",
    create: "Create worktree",
    use: "Work here in this chat",
    remove: "Remove worktree",
    question: ({ name }: { name: string }) => `Remove the worktree ${name}?`,
    back: "Back to chat",
    cancel: "Cancel",
  },
  "transcript.previousMessage": {
    label: "Your previous message",
    help: "Go to your message before, or to the line where new text begins",
  },
  "transcript.backToLastSeen": {
    label: "Back to last seen",
    accessibleName: "Back to last seen",
  },
  "transcript.nextMessage": {
    label: "Your next message",
    help: "Go to your next message",
  },
  "transcript.ownMessages": {
    label: "Your messages in this chat",
    help: ({ key }: { key: string }) => `Choose one of your messages and go to it (${key})`,
  },
  "transcript.searchEarlier": {
    label: "Search earlier messages",
    help: ({ key }: { key?: string }) =>
      `What you sent in this project, in any chat; choosing one puts it in the message box${key === undefined ? "" : ` (${key})`}`,
  },
  "prompts.saved": {
    label: "Saved prompts",
    help: "Texts you keep under a name, in every project",
  },
  "transcript.saveMarkdown": {
    label: "Save as Markdown",
    title: "Save as Markdown",
    help: "The messages of this chat, with one line for each tool",
  },
  "transcript.writeInEditor": {
    label: "Write in your editor",
    surfaces: { vscode: "Write in an editor tab" },
    help: "Saving the tab puts the text into the message box",
  },
  "transcript.quote": {
    label: "Quote in message",
    help: "Put the selected text into the message box as a quote",
  },
  "transcript.copy": {
    label: "Copy from this chat",
    title: "Copy from this chat",
  },
  "transcript.attachFiles": {
    label: "Attach files",
    short: "Attach",
    title: "Files for the next message",
  },
  "composer.sendLater": {
    label: "Send later",
    confirm: "Send later",
  },

  // --- 3. Turn, recovery, close and subagent commands ----------------------
  "recovery.reconnect": {
    label: "Reconnect the agent",
  },
  "recovery.startNewSession": {
    label: "Start a new session",
    question: "Start a new session?",
  },
  "recovery.keepChat": {
    label: "Keep this chat",
  },
  "recovery.retryOpen": {
    label: "Retry opening this session",
  },
  "recovery.reconnectRestore": {
    label: "Reconnect and restore",
  },
  "child.stop": {
    label: "Stop this subagent's work",
    question: "Stop this subagent's work?",
    confirm: "Stop work",
    cancel: "Keep working",
    progress: "Stopping…",
  },
  "load.cancel": {
    label: "Cancel loading",
    progress: "Loading session…",
  },
  "recovery.dismissInactivityWarning": {
    label: "Dismiss inactivity warning",
    forTitle: ({ title }: { title: string }) => `Dismiss inactivity warning for ${title}`,
  },
  "recovery.inactivityWarningSettings": {
    label: "Warning settings",
    accessibleName: "Inactivity warning settings",
    tooltip: "Open the inactivity warning setting",
  },
  "auth.signIn": {
    label: "Sign in to the agent",
  },
  "auth.signOut": {
    label: "Sign out of the agent",
    question: "Sign out of the agent?",
    warning: "It may end chats that are already running.",
    cancel: "Stay signed in",
    confirm: "Sign out",
  },
  "auth.returnToChat": {
    label: "Return to chat",
  },

  // --- 4. Composer, queue and failed work ----------------------------------
  "composer.sendNow": {
    label: "Send now",
  },
  "composer.queue": {
    label: "Queue",
    accessibleName: "Add to queue",
  },
  "queue.send": {
    label: "Send queued",
  },
  "queue.discard": {
    label: "Discard",
  },
  "queue.clearAll": {
    label: "Clear all",
  },
  "queue.remove": {
    label: "Remove",
  },
  "turn.autoContinue": {
    label: "Continue by itself after a usage limit",
    about: "Until this chat is closed. It asks again after three limits in a row, and when the agent names no reset time.",
    choices: [
      { mode: "off", label: "Off", detail: "Ask each time" },
      { mode: "short", label: "Short limits only", detail: "The limit resets within 24 hours" },
      { mode: "any", label: "Any limit", detail: "Also a weekly one" },
    ],
  },
  "turn.continueLater": {
    label: "Continue later",
  },
  "turn.continueNow": {
    label: "Continue now",
  },
  "turn.continueThen": {
    label: "Continue then",
  },
  "turn.dismiss": {
    label: "Dismiss",
  },
  "turn.autoApprove": {
    label: "Auto-approve permission requests in this chat",
    requestCard: "Auto-approve further requests in this chat",
    badge: "Auto-approved",
  },
  "turn.stalledTitle": {
    label: "No activity",
  },
  "failedWork.recover": {
    label: "Recover",
  },
  "failedWork.retry": {
    label: "Retry",
  },
  "failedWork.discard": {
    label: "Discard",
  },

  // --- 5. Panels and administration ----------------------------------------
  "command.findChat": {
    label: "Find chat",
    help: "Find a chat or subagent by its name, agent or directory",
    pickerTitle: "Find a chat: type a part of its name, agent or directory",
  },
  "chat.filter": {
    label: "Filter chats",
    tooltip: "Filter chats (or just type in the list)",
  },
  "agents.filter": {
    label: "Filter agents and sessions",
    tooltip: "Filter agents and sessions (or just type in the list)",
  },
  "command.switchChat": {
    label: "Switch chat",
    surfaces: { terminal: "Go to the chat list" },
  },
  "command.duplicate": {
    label: "Duplicate tab",
    short: "Duplicate",
    accessibleName: "Duplicate tab",
  },
  "panel.agentDefinitions": {
    label: "Agent definitions",
    short: "Definitions",
  },
  "panel.alwaysAllowed": {
    label: "Always allowed",
  },
  "panel.keyboardShortcuts": {
    label: "Keyboard shortcuts",
    help: "All keys of the web app",
  },
  "panel.resetSettings": {
    label: "Reset settings and state",
    title: "Reset Schaltpult settings and state",
  },
  "panel.sessionOptions": {
    label: "Session options",
  },
  "panel.backgroundTasks": {
    label: "Background tasks",
    tooltip: "Show background tasks",
  },
  "panel.unsentTexts": {
    label: "Unsent texts",
    title: "Unsent texts of ended chats",
  },
  "panel.messages": {
    label: "Messages",
  },
  "panel.files": {
    label: "Files",
    aria: "Project files",
  },
  "panel.savedSessions": {
    label: "Saved sessions",
    title: "Saved sessions by agent",
    surfaces: { panel: "Agents" },
  },
  "panel.thisTerminalClient": {
    label: "This terminal client",
  },
  "panel.continueInBrowser": {
    label: "Continue in the browser",
    title: "Continue in the browser",
  },
  "panel.keepServer": {
    label: "Quit, but keep the server running",
  },
  "panel.stopServer": {
    label: "Stop the server and quit",
    question: "Stop the server?",
  },
  "panel.serverSettings": {
    label: "Server settings",
    title: "Server settings",
  },
  "panel.signedInDevices": {
    label: "Signed-in devices",
  },
  "device.signOut": {
    label: "Sign out",
    question: ({ name }: { name: string }) => `Sign out ${name}?`,
    cancel: "Keep signed in",
    confirm: "Sign out",
  },
  "panel.sidebar": {
    label: "Sidebar: context, plan, running and queued work",
  },
  "panel.theme": {
    label: "Theme",
  },
  "panel.displayOf": {
    label: ({ subject }: { subject: string }) => `Display of ${subject}`,
  },
  "view.options": {
    label: "View options",
  },
  "files.showHidden": {
    label: "Show hidden",
  },
  "files.refresh": {
    label: "Refresh files",
  },
  "files.close": {
    label: "Close Files",
  },
  "projects.choose": {
    label: "Choose a project",
  },
  "projects.manage": {
    label: "Manage projects",
  },
  "projects.open": {
    label: "Open project",
  },
  "projects.openFolder": {
    label: "Open a folder",
  },
  "projects.forget": {
    label: "Forget project",
  },
  "files.wrapLines": {
    label: "Wrap lines",
  },

  // --- Agent definitions: UI labels and native titles ----------------------
  "agents.addDefinition": {
    label: "Add agent definition",
    short: "Add agent",
  },
  "agents.editDefinition": {
    label: "Edit agent definition",
    short: "Edit agent",
  },
  "agents.removeDefinition": {
    label: "Remove agent definition",
    short: "Remove agent",
  },
  "agents.debugDefinitions": {
    label: "Debug agent definitions",
  },
  "agents.deleteSession": {
    label: "Delete session at the agent",
  },

  // --- History and other native-only VS Code commands ----------------------
  "history.chooseFolder": {
    label: "Choose history folder",
  },
  "history.copySessionId": {
    label: "Copy session ID",
    vscodePalette: "Copy Session ID",
  },
  "history.forgetSession": {
    label: "Forget session",
    vscodePalette: "Forget Session",
  },
  "history.loadMore": {
    label: "Load more sessions",
    short: "Load more",
    vscodePalette: "Load More Sessions",
  },
  "history.refreshSessions": {
    label: "Refresh sessions",
  },
  "native.showLog": {
    label: "Show log",
  },
  "native.showTraffic": {
    label: "Show protocol traffic",
  },
  "native.about": {
    label: "About",
  },
  "native.settings": {
    label: SHARED_TERMS.panels.settings,
  },
  "native.connectToAgent": {
    label: "Connect to agent",
  },
  "native.addSelectionToChat": {
    label: "Add selection to chat",
  },
  "native.addFileToChat": {
    label: "Add file to chat",
  },
  "native.openChatPanel": {
    label: "Open chat panel",
  },
  "native.openChatInEditor": {
    label: "Open chat in editor",
  },
  "native.moveChatToSidebar": {
    label: "Move chat to sidebar",
  },
  "native.setAgentMode": {
    label: "Set agent mode",
  },
  "native.setAgentModel": {
    label: "Set agent model",
  },
} as const;

export type CommandId = keyof typeof COMMAND_COPY;

/** The entry of a known command id; an unknown id fails at compile time. */
export function commandCopy<C extends CommandId>(id: C): (typeof COMMAND_COPY)[C] {
  return COMMAND_COPY[id];
}

/** A surface override when the entry has one, else the base label. */
export function surfaceLabel<C extends CommandId>(id: C, surface: SurfaceName): string {
  const entry = COMMAND_COPY[id] as { readonly label: string; readonly surfaces?: Partial<Record<SurfaceName, string>> };
  return entry.surfaces?.[surface] ?? entry.label;
}
