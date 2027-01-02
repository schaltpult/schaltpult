// A complete inert pi-tui TUI surface for component suites that only need
// `requestRender` and terminal dimensions. Every member is present so a new
// pi-tui interface member fails at compile time here.
import type { TUI, Terminal, OverlayHandle, TuiInputListener } from "@earendil-works/pi-tui";
import type { TuiClient } from "../../src/tui/client.js";
import type { MenuHost } from "../../src/tui/chatMenu.js";
import { createChatFeed } from "../../src/client/chatFeed.js";
import { createChatMemory } from "../../src/presentation/chatMemory.js";
import { createAgentDefinitions } from "../../src/tui/agentDefinitions.js";
import type { ServerSettingsView } from "../../src/tui/serverSettings.js";
import { createFailedWork } from "../../src/tui/failedWork.js";
import { createKeymap } from "../../src/tui/keymap.js";
import { createBackToLastSeen } from "../../src/presentation/backToLastSeen.js";

/** Every key of T must be present (optional ones may be explicitly undefined). */
function complete<T>(value: T & Record<keyof T, unknown>): T {
  return value;
}

export function tuiStub(options: { rows?: number; columns?: number } = {}): TUI {
  const rows = options.rows ?? 30;
  const columns = options.columns ?? 80;
  const terminal: Terminal = {
    start: () => {},
    stop: () => {},
    drainInput: async () => {},
    write: () => {},
    get columns() { return columns; },
    get rows() { return rows; },
    get kittyProtocolActive() { return false; },
    moveBy: () => {},
    hideCursor: () => {},
    showCursor: () => {},
    clearLine: () => {},
    clearFromCursor: () => {},
    clearScreen: () => {},
    setTitle: () => {},
    setProgress: () => {},
    setProgramStatus: () => {},
  };
  const overlay: OverlayHandle = {
    hide: () => {},
    setHidden: () => {},
    isHidden: () => false,
    focus: () => {},
    unfocus: () => {},
    isFocused: () => false,
    getBounds: () => undefined,
  };
  return {
    mode: "regular",
    children: [],
    terminal,
    fullRedraws: 0,
    render: () => [],
    invalidate: () => {},
    addChild: () => {},
    removeChild: () => {},
    clear: () => {},
    getShowHardwareCursor: () => false,
    setShowHardwareCursor: () => {},
    getClearOnShrink: () => false,
    setClearOnShrink: () => {},
    setFocus: () => {},
    showOverlay: () => overlay,
    hideOverlay: () => {},
    hasOverlay: () => false,
    start: () => {},
    stop: () => {},
    renderNow: () => {},
    requestRender: () => {},
    addInputListener: (_listener: TuiInputListener) => () => {},
    removeInputListener: () => {},
    onTerminalColorSchemeChange: () => () => {},
    setTerminalColorSchemeNotifications: () => {},
    setSuspendSignalHandler: () => {},
    queryTerminalColors: async () => ({}),
  };
}

/** The agents/sessions pane members a client stub needs, every one present. */
export function agentProjectsStub(
  overrides: Partial<TuiClient["agentProjects"]> = {},
): TuiClient["agentProjects"] {
  const defaults = complete<TuiClient["agentProjects"]>({
    list: () => [],
    own: () => ({ unfolded: false, index: 0 }),
    foldOwn: () => {},
    saved: () => [],
    refresh: () => {},
    setExpanded: () => {},
    send: () => false,
  });
  return { ...defaults, ...overrides };
}

export type TuiClientStubOverrides = Partial<Omit<TuiClient, "agentProjects">> & {
  agentProjects?: Partial<TuiClient["agentProjects"]>;
};

/** A complete TuiClient whose members are inert; a new interface member fails here. */
export function tuiClientStub(overrides: TuiClientStubOverrides = {}): TuiClient {
  const { agentProjects, ...rest } = overrides;
  const inertCommand: TuiClient["command"] = () => true;
  const defaults = complete<TuiClient>({
    feed: createChatFeed(),
    project: { projectId: "p", canonicalDir: "/p" },
    start: () => {},
    connection: () => "offline",
    usable: () => false,
    overview: () => undefined,
    projects: () => ({ groups: undefined, current: false }),
    cards: () => [],
    messages: () => [],
    emptyText: () => undefined,
    openChat: () => false,
    command: inertCommand,
    startChat: () => {},
    starting: () => false,
    listFiles: async () => [],
    readFile: async () => ({ text: "" }),
    earlierPrompts: async () => undefined,
    savedPrompts: async () => ({ prompts: [] }),
    continueOptions: async () => undefined,
    agentDefinitions: createAgentDefinitions({
      post: () => {},
      live: () => false,
      projectId: () => "p",
      nameOf: id => id,
      tell: () => {},
      changed: () => {},
    }),
    permissionRules: async () => ({ rules: [] }),
    keepsUnsent: () => false,
    serverSettings: serverSettingsStub(),
    queuedText: async () => undefined,
    unreadRow: () => undefined,
    lastSeen: createBackToLastSeen(),
    openChild: () => false,
    history: () => undefined,
    agentProjects: agentProjectsStub(),
    branch: () => undefined,
    git: { status: () => undefined, offered: () => false, changes: () => ({ state: "loading" }), loading: () => false, load: async () => {} },
    worktrees: { answer: () => undefined, busy: () => false, load: async () => {}, create: async () => undefined, remove: async () => {} },
    projectCommand: () => true,
    markAllRead: () => {},
    dismiss: () => {},
    refresh: () => {},
    reset: () => false,
    openLink: () => {},
    canOpenBrowser: false,
    stopDecision: () => undefined,
    answerStop: () => {},
    unsent: () => [],
    restoreUnsent: () => {},
    failed: createFailedWork({
      chatId: () => undefined,
      post: () => {},
      recovered: () => {},
      live: () => false,
      tell: () => {},
      changed: () => {},
    }),
    uncertain: () => 0,
    interacted: () => {},
    resumed: () => false,
    dispose: async () => {},
  });
  return {
    ...defaults,
    ...rest,
    agentProjects: agentProjectsStub(agentProjects),
  };
}

/** A complete server settings view whose members are inert. */
export function serverSettingsStub(overrides: Partial<ServerSettingsView> = {}): ServerSettingsView {
  const defaults = complete<ServerSettingsView>({
    facts: () => undefined,
    edit: () => undefined,
    busy: () => false,
    change: () => {},
    takeBack: () => {},
    discardDraft: () => {},
    save: () => ({ kind: "skipped" }),
    remove: () => ({ kind: "skipped" }),
    read: () => {},
    conflict: () => undefined,
    changedNotice: () => undefined,
    useChangedCurrent: () => {},
    applyConflict: () => ({ kind: "skipped" }),
    useCurrent: () => {},
    status: () => undefined,
  });
  return { ...defaults, ...overrides };
}

/** A complete MenuHost whose members are inert; a new interface member fails here. */
export function menuHostStub(overrides: Partial<MenuHost> = {}): MenuHost {
  const memory = createChatMemory();
  const defaults = complete<MenuHost>({
    close: () => {},
    back: () => {},
    attachPath: () => {},
    attachClipboard: () => {},
    viewFile: () => {},
    memory: () => memory,
    message: () => "",
    append: () => false,
    runCommand: () => false,
    sendLater: () => {},
    newChat: () => {},
    viewChanges: () => {},
    copy: () => {},
    tell: () => {},
    displayMode: () => "auto",
    setDisplayMode: () => {},
    keptTexts: () => [],
    removeKeptText: () => {},
    insert: () => false,
    keys: createKeymap(),
    searchPrompts: () => {},
    writeInEditor: undefined,
    editText: undefined,
    jump: () => {},
    backToLastSeen: () => false,
    goToLastSeen: () => {},
    findInChat: () => {},
    sidebar: () => {},
    ownMessages: () => {},
    saveNew: async () => undefined,
    newFilePath: name => name,
    view: () => ({ agentsHidden: false }),
    waiting: () => 0,
    startChat: () => {},
    nextInput: () => {},
    browserLink: () => ({
      onlyHere: true,
      endsWithClient: true,
      urls: Promise.resolve([]),
    }),
    signedInDevices: async () => ({ devices: [] }),
    keepServer: undefined,
    stopServer: undefined,
    setView: () => {},
    themeRefused: () => false,
    editSettings: undefined,
    changeKeys: undefined,
  });
  return { ...defaults, ...overrides };
}
