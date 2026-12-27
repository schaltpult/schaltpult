// The terminal application: which screen is up, where keys go, and how it ends.
// It receives its terminal and its server starter, so tests run it in-process.

import { Container, isKeyRelease, matchesKey, parseKey, wrapTextWithAnsi, VStack, type Component, type OverlayHandle, type Terminal } from "@earendil-works/pi-tui";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { CHAT_EVENT_TEXT, createChatEventWatcher, watchedChats, type ChatEvent } from "../presentation/chatEvents.js";
import type { OverviewSnapshot } from "../agentOverview/contract.js";
import { errorMessage } from "../util/errorMessage.js";
import { signInLocally, type LocalServerRecord } from "../util/localServer.js";
import { createDisplayModeStore, DISPLAY_MODE_FIELD } from "../wire/displayModes.js";
import { nextMode, type DisplayModeKind, type VisibilityMode } from "../wire/visibilityMode.js";
import { MODE_LABEL, MODE_SUBJECT } from "../presentation/displayModeCopy.js";
import { hasWork, quitQuestion } from "./runningWork.js";
import { browserLink, waitForRestart, checkSession, listAgents, listProjects, openDirectory, openProject, signInWithPassword, signInWithToken, type ListedProject, type SignInResult } from "./api.js";
import type { BrowserLink } from "./browserPage.js";
import { createAgentsMemory, type AgentsMemory } from "../client/agentProjects.js";
import type { ListPlace } from "./views/listView.js";
import { launcherEntries } from "../client/agentChoices.js";
import { SIDEBAR_COPY } from "../client/chatSidebar.js";
import { isLivePhase } from "../client/chatModel.js";
import { MESSAGE_CAP } from "../client/composerSubmission.js";
import { basename, dirname, join, resolve } from "node:path";
import { MAX_CLIENT_IMAGE_BYTES } from "../attachments/limits.js";
import { readForAttachment } from "./attachmentFile.js";
import { chatMenu, modelPage, settingPage, settingsPage, sessionSettings, type Dialog, type MenuEntry, type MenuHost, type MenuPage, type ScreenPlace, THEME_REFUSED } from "./chatMenu.js";
import { chatRowMenu } from "./chatRowMenu.js";
import { agentPaneEntries, historyPage } from "./agentRows.js";
import { openKeptTexts, type KeptTexts } from "./keptText.js";
import { editText } from "./messageFile.js";
import { ownPromptList, promptList } from "./promptList.js";
import { openViewSettings, type LastPlace, type ViewSettingsStore } from "./viewSettings.js";
import { messageText } from "../messages/catalog.js";
import { createFinishedTurns, programStatus, statusCards, type StatusView } from "./programStatus.js";
import { LinesView, type Pickable } from "./views/linesView.js";
import { createChatMemory, type ChatMemory } from "../presentation/chatMemory.js";
import { notePlace, REVIEW_NOTE_COPY, type ReviewNotes } from "../presentation/reviewNotes.js";
import { AGENT_MANAGEMENT_COPY } from "../presentation/agentManagement.js";
import { agentForm } from "./agentDefinitions.js";
import { chosenLines, noteLines, shownFile, type ShownFile } from "./changesPage.js";
import { createFileView } from "./views/fileView.js";
import { createQueuePages } from "./queuePages.js";
import { createPrompts, stopQuestion, type Prompts } from "./prompts.js";
import { type ResetResult, createTuiClient, type Project, type TuiClient } from "./client.js";
import { linksInEveryTerminal } from "./terminalLink.js";
import { createTerminalClipboard } from "./terminalClipboard.js";
import { createKeymap, liveKeymap, pressedKey, type KeyAction, type KeyChanges, type Keymap } from "./keymap.js";
import type { KeyValueStore } from "../client/ports.js";
import { createMemoryStore, createServerLink, nodeTimers, type ServerLink } from "./nodePorts.js";
import { parseLoginLink, type Target } from "./options.js";
import type { OwnServer } from "./ownServer.js";
import { SearchingTui } from "./searchingTui.js";
import { cleanLine, cleanText, copyableText } from "./sanitize.js";
import type { Theme } from "./theme.js";
import { createThemeSwitch } from "./themeSwitch.js";
import { BoxedOverlay } from "./views/box.js";
import { createInputRound, waitingEntries } from "../client/nextInput.js";
import type { ProjectFeedState } from "../client/projectFeed.js";
import type { SwitchTarget } from "../client/switchTarget.js";
import { buildAgentGroups, DEFAULT_OTHER_SUBAGENTS, type AgentGroupsModel } from "../agentOverview/agentGroups.js";
import { PROJECT_LINE_HEIGHT, createChatScreen, type ChatScreen } from "./views/chatScreen.js";
import { ComposerView } from "./views/composerView.js";
import type { SidebarAction } from "./views/sidebarView.js";
import { SettingsLine } from "./views/settingsLine.js";
import { ListView } from "./views/listView.js";
import { TwoPaneMenu, type TwoPanePane } from "./views/twoPaneMenu.js";
import { PromptPanel } from "./views/promptPanel.js";
import { PromptView } from "./views/prompt.js";
import { TextBlock } from "./views/textBlock.js";

const MIN_COLUMNS = 40;
const MIN_ROWS = 10;
const DOCKED_COLUMNS = 90;
/** The chat list, a readable conversation and "This chat". */
const SIDEBAR_COLUMNS = 140;
/** The grouped menu has room for the group list beside the entries. */
const TWO_PANE_COLUMNS = 72;
/** Holds the longest label of a context menu. */
const CONTEXT_MENU_WIDTH = 48;
/** A button goes down; not a wheel turn, a move or a release. */
const MOUSE_PRESS = /^\x1b\[<(?:\d|[12]\d|3[01]);\d+;\d+M$/;
const QUIT_CONFIRM_MS = 3000;
const LONG_HINT_MS = 12_000;
const LOCK_RETRY_MS = 250;
const RESTART_TIMEOUT_MS = 20_000;
/** Of an agent that ended at its start. */
const FAILURE_LINES = 12;
const CURRENT_DIRECTORY = "current-directory";
const OTHER_DIRECTORY = "other-directory";
const ADD_PROJECT = "add-project";
/** Never an agent's key. */
const OTHER_PROJECT = "\u0000other-project";
const ADD_AGENT = "\u0000add-agent";

export type AppOptions = {
  terminal: Terminal;
  theme: Theme;
  /** Absent: the usual keys. */
  keys?: Keymap;
  target: Target;
  /** Open this directory without asking. */
  project?: string;
  /** Ask for the project, wherever the user was. */
  choose?: boolean;
  cwd: string;
  /** The server that already uses this computer's state directory, if any. */
  findServer(): Promise<LocalServerRecord | undefined>;
  /** Reserve the start of a server on this computer; undefined while another
   * client has it. The result gives it back. */
  lockStart(): (() => void) | undefined;
  startServer(args: readonly string[]): Promise<OwnServer>;
  /** Stop the joined server at this address; the reason when that failed. */
  stopServer?(origin: string): Promise<string | undefined>;
  /** Open an address in the user's browser; absent without a desktop. */
  openBrowser?(url: string): void;
  /** Show a file of this computer in the user's editor; resolves when it ends. */
  editFile?(path: string): Promise<void>;
  /** Open the file with the user's keys and colours; the keys in it afterwards. */
  editSettings?(): Promise<{ readonly keys: Keymap; readonly notice?: string }>;
  /** Save new keys; throws a sentence when that is not possible. */
  changeKeys?(changes: KeyChanges): Keymap;
  /** A sentence about that file for the start. */
  notice?: string;
  /** The image in the clipboard as PNG; absent without a desktop, where the terminal is asked for it. */
  readClipboardImage?(): Promise<Buffer | undefined>;
  /** Where unsent texts of ended chats are kept; absent: only in memory. */
  keptTextsPath?: string;
  /** Where the choices about the screen are kept; absent: only in memory. */
  viewSettingsPath?: string;
  log?(text: string): void;
  /** The app is over and the terminal is restored; `problem` says why, if not by request. */
  /** `notice` is for the shell after a requested quit. */
  ended(problem?: string, notice?: string): void;
};

export type App = {
  start(): void;
  /** Restore the terminal and stop the own server. Safe to call twice. */
  quit(problem?: string): Promise<void>;
};

type ReopenChatClient = {
  usable(): boolean;
  overview(): unknown;
  cards(): readonly { chatId: string }[];
  openChat(chatId: string): unknown;
  readonly feed: {
    surface(): string;
    readonly model: { readonly session: { readonly currentChatId?: string } };
  };
};

/** Go on in the chat of the last time once the connection can carry it. While
 * offline the request waits instead of taking the notice or losing the chat. */
export function reopenChatWhenUsable(
  pending: { chatId: string | undefined },
  client: ReopenChatClient,
  open: (chatId: string) => void,
): void {
  if (pending.chatId === undefined || client.overview() === undefined) return;
  if (!client.usable()) return;
  const chatId = pending.chatId;
  pending.chatId = undefined;
  if (client.feed.surface() !== "none" && client.feed.surface() !== "chat") return;
  if (client.feed.model.session.currentChatId === chatId || !client.cards().some(card => card.chatId === chatId)) return;
  open(chatId);
}

export function createApp(options: AppOptions): App {
  linksInEveryTerminal();
  const { terminal, theme, target } = options;
  let keymap = options.keys ?? createKeymap();
  const keys = liveKeymap(() => keymap);
  /** Its directories are ours: the server was started or joined here. */
  const local = target.kind === "own";
  /** We started the server, so it ends with us. */
  let own = false;
  let terminalFocused = true;
  /** Not every terminal reports its focus. */
  let focusKnown = false;
  const finishedTurns = createFinishedTurns();
  const terminalClipboard = createTerminalClipboard({ write: data => terminal.write(data), limit: MAX_CLIENT_IMAGE_BYTES, tooLarge: "the image is larger than 8 MB" });
  tapInput(terminal, (input, dispatch) => { for (const data of terminalClipboard.input(input)) receive(data, () => dispatch(data)); });
  function receive(data: string, dispatch: () => void): void {
    const focus = data === "\x1b[I" ? true : data === "\x1b[O" ? false : undefined;
    if (focus !== undefined) {
      terminalFocused = focus;
      focusKnown = true;
    }
    // Decided before the key acts: the Enter that opens a chat did not read it.
    const reading = readsChat(data);
    const contextMenu = MOUSE_PRESS.test(data) && menu?.pages[menu.pages.length - 1]?.at !== undefined ? menu : undefined;
    pressedInside = false;
    dispatch();
    const seen = Object.values(finishedTurns.count()).some(count => count > 0) && (focus === true || MOUSE_PRESS.test(data) || (parseKey(data) !== undefined && !isKeyRelease(data)));
    if (seen) finishedTurns.seen();
    if (focus !== undefined || seen) render();
    // A press beside a context menu closes it, and still does what it does there.
    if (contextMenu !== undefined && !pressedInside && menu === contextMenu) { closeOverlay(); settleFocus(); render(); }
    if (reading) chat?.client.interacted();
  }
  const tui = new SearchingTui(terminal, false, undefined, {
    scrollToEndIndicator: () => theme.reverse(" Newer text below. End: go there "),
  });
  const themes = createThemeSwitch(tui, theme, () => { if (over) return; refreshMenu(); chat?.client.refresh(); tell(THEME_REFUSED, LONG_HINT_MS); });
  const render = (): void => {
    if (over) return;
    reportStatus();
    tui.requestRender();
  };

  let reported = "";
  /** The number of chats with a question or a sign-in in the title of the terminal. */
  let titled = 0;
  function statusView({ client, prompts }: { client: TuiClient; prompts: Prompts }): StatusView | undefined {
    const { currentChatId: chatId, childSelection } = client.feed.model.session;
    if (chatId === undefined || (client.feed.surface() !== "chat" && client.feed.surface() !== "child")) return undefined;
    return {
      chatId, ...(childSelection === null ? {} : { childId: childSelection.childId }),
      watched: focusKnown && terminalFocused && overlay === undefined && !tooSmall(),
      answered: prompts.answered(),
    };
  }
  /** pi-tui sends it only to terminals that know the protocol, and clears it on exit. */
  function reportStatus(): void {
    const groups = chat === undefined ? undefined : groupsOf(chat.client);
    const status = programStatus(groups === undefined ? [] : statusCards(groups, statusView(chat!)), finishedTurns.count());
    const waiting = groups === undefined ? 0 : statusCards(groups).filter(card => card.asks || card.signIn).length;
    if (waiting !== titled) {
      titled = waiting;
      terminal.setTitle(waiting === 0 ? "Schaltpult" : `(${waiting}) Schaltpult`);
    }
    const key = `${status.state} ${status.message ?? ""}`;
    if (key === reported) return;
    reported = key;
    terminal.setProgramStatus(status);
  }

  let over = false;
  let ending: Promise<void> | undefined;
  let server: OwnServer | undefined;
  /** Set while the own server is starting, so that quitting waits for it. */
  let serverStart: Promise<OwnServer> | undefined;
  let link: ServerLink | undefined;
  let chat: { client: TuiClient; screen: ChatScreen; composer: ComposerView; panel: PromptPanel; prompts: Prompts } | undefined;
  let overlay: { kind: "help" | "chats" | "agents" | "menu" | "find" | "dialog" | "file" | "sidebar"; handle: OverlayHandle; dialog?: Dialog; /** The chat it asks to stop. */ stops?: string } | undefined;
  /** The last mouse press was on the open list window. */
  let pressedInside = false;
  /** The menu pages Esc goes back to from a question or file. */
  let under: readonly MenuPage[] | undefined;
  let kept: KeptTexts | undefined;
  let view: ViewSettingsStore | undefined;
  /** The last choice counts for every chat; the web app keeps one per chat. */
  const modes = createDisplayModeStore({ read: () => view?.current(), write: choice => view?.set(choice) });
  const scrollbars = (): boolean => view?.current().scrollbars !== false;
  const displayMode = (kind: DisplayModeKind): VisibilityMode => modes.defaults()[DISPLAY_MODE_FIELD[kind]];
  /** Set while the user looks at the projects: Esc goes back to this one. */
  let cameFrom: Project | undefined;
  /** Offer the agents as soon as the chosen project is open. */
  let newChatNext = false;
  /** Another program has the terminal. */
  let lent = false;
  /** The chat of the last time, until its project shows it. */
  const reopen: { chatId: string | undefined } = { chatId: undefined };
  let finder: ListView | undefined;
  let menu: { pages: readonly MenuPage[]; view: ListView | TwoPaneMenu } | undefined;
  let goBack: (() => void) | undefined;
  let armed: { what: "quit" | "stop"; until: number } | undefined;
  let hint = "";
  let hintTimer: unknown;
  const openedProjects = new Set<string>();
  const collapsedProjects = new Set<string>();
  /** Comments and dismissed notices, per server and project. */
  const memories = new Map<string, ChatMemory>();
  function memoryOf(client: TuiClient): ChatMemory {
    const key = JSON.stringify([link?.origin, client.project.projectId]);
    const memory = memories.get(key) ?? createChatMemory();
    memories.set(key, memory);
    return memory;
  }
  /** The Agents pane of the last client, per server. */
  const agentPanes = new Map<string, { readonly memory: AgentsMemory; place?: ListPlace }>();
  function agentPaneOf(at: ServerLink): { readonly memory: AgentsMemory; place?: ListPlace } {
    let pane = agentPanes.get(at.origin);
    if (pane === undefined) agentPanes.set(at.origin, pane = { memory: createAgentsMemory() });
    return pane;
  }
  const inputRound = createInputRound(createMemoryStore());
  let switching = false;
  /** What the server holds for this client, by the address of the server. */
  const stores = new Map<string, KeyValueStore>();
  function storeOf(at: ServerLink): KeyValueStore {
    const known = stores.get(at.origin);
    if (known !== undefined) return known;
    const store = createMemoryStore();
    stores.set(at.origin, store);
    return store;
  }
  /** The last chat screen's connection is on its way out. */
  let leaving: Promise<void> = Promise.resolve();
  /** Drafts of the projects left, also among the kept texts until the server
   * proves that it still has them. */
  let carried: readonly { readonly project: string; readonly chatId: string; readonly text: string }[] = [];

  const wide = (): boolean => terminal.columns >= DOCKED_COLUMNS;
  const tooSmall = (): boolean => terminal.columns < MIN_COLUMNS || terminal.rows < MIN_ROWS;
  const prompt = new PromptView(theme);

  /** One line above the edge of the screen, for a few seconds. */
  function tell(text: string, ms = QUIT_CONFIRM_MS): void {
    hint = text;
    nodeTimers.cancel(hintTimer);
    hintTimer = over ? undefined : nodeTimers.schedule(ms, () => { hint = ""; render(); });
    render();
  }

  /** The second press of a key that ends something. */
  function confirmed(what: "quit" | "stop"): boolean {
    const now = nodeTimers.now();
    const again = armed?.what === what && now < armed.until;
    armed = again ? undefined : { what, until: now + QUIT_CONFIRM_MS };
    return again;
  }

  // --- Screens -----------------------------------------------------------

  const host = new VStack();
  function show(component: Component, focus: Component | null): void {
    closeOverlay();
    host.clear();
    host.addChild(new TextBlock(() => [`Terminal too small: ${terminal.columns}x${terminal.rows}.`, `Needed: ${MIN_COLUMNS}x${MIN_ROWS}.`]), { visible: tooSmall });
    host.addChild(component, { basis: 0, grow: 1, visible: () => !tooSmall() });
    host.addChild(new TextBlock(() => hint === "" ? [] : [theme.warning(hint)]), { shrink: 0 });
    tui.setFocus(focus);
    render();
  }

  function page(heading: string, content: Component): Component {
    return new VStack([
      { component: new TextBlock(() => [theme.bold(heading)]), shrink: 0 },
      { component: content, basis: 0, grow: 1 },
      { component: new TextBlock(() => [theme.dim(`${goBack === undefined ? "" : "Esc: back | "}${keys.name("help")} help | ${keys.name("quit")} twice: quit`)]), shrink: 0 },
    ]);
  }

  function showWait(text: string): void {
    goBack = undefined;
    prompt.wait(text);
    show(page("Schaltpult", prompt), prompt);
  }

  // --- Sign-in -----------------------------------------------------------

  function insecureHost(origin: string): boolean {
    const { hostname } = new URL(origin);
    return hostname !== "localhost" && hostname !== "[::1]" && !hostname.startsWith("127.");
  }

  async function askSignIn(at: ServerLink, problem?: string): Promise<void> {
    const { password } = await checkSession(at);
    if (over) return;
    goBack = undefined;
    const intro = [
      `Sign in to ${at.origin}`,
      ...(insecureHost(at.origin) ? [theme.warning("This connection is not encrypted. Use it only in a network you trust, or through an SSH tunnel.")] : []),
      "The server prints a login link when it starts. Each link works once.",
    ];
    const attempt = (work: Promise<SignInResult>): void => {
      prompt.wait("Signing in…");
      render();
      run(async () => {
        const result = await work;
        if (result.ok) await chooseProject(at);
        else await askSignIn(at, result.reason);
      });
    };
    const askPassword = (username: string): void => {
      goBack = () => run(() => askSignIn(at));
      prompt.ask({
        intro: [`Sign in to ${at.origin} as ${cleanLine(username)}`], label: "Password", secret: () => true,
        answer: value => attempt(signInWithPassword(at, username, value)),
      });
      render();
    };
    prompt.ask({
      intro,
      label: password ? "Login link or username" : "Login link",
      ...(problem === undefined ? {} : { problem }),
      secret: value => value.includes("#"),
      answer: value => {
        const pasted = parseLoginLink(value);
        if (pasted !== undefined && pasted.origin === at.origin) attempt(signInWithToken(at, pasted.token));
        else if (pasted !== undefined) run(() => askSignIn(at, `This login link belongs to ${pasted.origin}.`));
        else if (password && !value.includes("#")) askPassword(value.trim());
        else run(() => askSignIn(at, "This is not a login link. It looks like http://host:port/#…"));
      },
    });
    show(page("Schaltpult", prompt), prompt);
  }

  // --- Projects ----------------------------------------------------------

  async function chooseProject(at: ServerLink): Promise<void> {
    if (options.project !== undefined && openedProjects.size === 0) {
      showWait("Opening the project…");
      return enterProject(at, () => openDirectory(at, options.project!));
    }
    showWait("Loading the projects…");
    const projects = await listProjects(at);
    if (over) return;
    const last = openedProjects.size === 0 ? lastPlace(at) : undefined;
    // Whoever starts the client inside a project wants that one.
    const here = local && last !== undefined ? projects.find(project => project.canonicalDir === options.cwd) : undefined;
    const found = here ?? projects.find(project => project.canonicalDir === last?.directory);
    if (found?.available !== true) return showProjects(at, projects);
    if (found.canonicalDir === last?.directory) reopen.chatId = last.chatId;
    showWait("Opening the project…");
    await enterProject(at, () => openProject(at, found.projectId), projects);
    tell(`${keys.name("projects")}: other projects`, LONG_HINT_MS);
  }

  /** Where the user was on this server, if they want to go on there. */
  function lastPlace(at: ServerLink): LastPlace | undefined {
    const { last, askProject } = view?.current() ?? {};
    return options.choose === true || askProject === true || last?.server !== placeServer(at) ? undefined : last;
  }
  const placeServer = (at: ServerLink): string | undefined => local ? undefined : at.origin;

  function rememberPlace(at: ServerLink, client: TuiClient): void {
    const { canonicalDir: directory } = client.project;
    const { currentChatId } = client.feed.model.session;
    const last = view?.current().last;
    // Without a chat on the screen the one of the last time still counts.
    const chatId = currentChatId !== "" ? currentChatId : last?.directory === directory ? last.chatId : undefined;
    const server = placeServer(at);
    if (last?.directory === directory && last.chatId === chatId && last.server === server) return;
    view?.set({ last: { directory, ...(chatId === undefined ? {} : { chatId }), ...(server === undefined ? {} : { server }) } });
  }

  /** The list of chats arrived: go to the one of the last time. */
  function reopenChat(client: TuiClient): void {
    reopenChatWhenUsable(reopen, client, chatId => {
      if (overlay?.kind === "chats") closeOverlay();
      client.openChat(chatId);
      tui.setFocus(null);
      settleFocus(chatId);
    });
  }

  // --- Notifications -----------------------------------------------------

  /** A bell and OSC 9, which terminals show on the desktop. Titles stay out:
   * a desktop shows its notifications to anyone who looks. */
  function notify(events: readonly ChatEvent[]): void {
    if (events.length === 0 || terminalFocused || lent || view?.current().quiet === true) return;
    const [first] = events;
    const elsewhere = first!.projectId === chat?.client.project.projectId ? "" : " in another project";
    const text = events.length === 1 ? `${CHAT_EVENT_TEXT[first!.kind]}${elsewhere}` : `${events.length} chats have news`;
    // Such a terminal shows the end of a turn itself; many show a bell as a call for the user.
    const silent = knowsProgramStatus(terminal) && events.every(({ kind }) => kind === "finished" || kind === "failed");
    terminal.write(`${silent ? "" : "\x07"}\x1b]9;Schaltpult: ${text}\x07`);
  }

  function showProjects(at: ServerLink, projects: readonly ListedProject[], problem?: string): void {
    const list = new ListView({
      theme, scrollbars, title: "Choose a project", empty: "",
      height: () => terminal.rows - 5,
      onOpen: id => {
        if (id === OTHER_DIRECTORY) return askDirectory(at, projects);
        showWait("Opening the project…");
        run(() => enterProject(at, () => id === CURRENT_DIRECTORY ? openDirectory(at, options.cwd) : openProject(at, id), projects));
      },
    });
    list.setRows([
      ...(local ? [{ id: CURRENT_DIRECTORY, label: "Current directory", detail: cleanLine(options.cwd) }] : []),
      ...projects.map(project => ({
        id: project.projectId,
        label: cleanLine(project.name),
        detail: cleanLine(project.canonicalDir),
        ...(project.available ? project.liveChats === 0 ? {} : { mark: `${project.liveChats} open` } : { mark: theme.warning("missing") }),
      })),
      { id: OTHER_DIRECTORY, label: "Open another directory…", detail: local ? "On this computer" : "On the server" },
    ]);
    const back = cameFrom;
    goBack = back === undefined ? undefined : () => returnTo(at, back);
    show(page("Schaltpult", new VStack([
      { component: new TextBlock(() => [problem !== undefined ? theme.error(problem) : local && !own ? theme.dim(`Using the server that already runs at ${at.origin}`) : own && target.kind === "own" && target.exposedHost !== undefined ? theme.warning(`The network can reach this server (${target.exposedHost}). The connection is not encrypted.`) : ""]), shrink: 0 },
      { component: list, basis: 0, grow: 1 },
    ])), list);
  }

  /** Back to the project that was left for a choice. */
  function returnTo(at: ServerLink, project: Project): void {
    newChatNext = false;
    run(async () => { await leaving; if (!over) showChat(at, project); });
  }

  function askDirectory(at: ServerLink, projects: readonly ListedProject[]): void {
    goBack = () => showProjects(at, projects);
    askPath("Schaltpult", undefined, value => enterProject(at, () => openDirectory(at, value), projects));
  }

  /** A directory becomes a saved project when it is opened. */
  function askNewProject(at: ServerLink, back: Project, problem?: string): void {
    goBack = () => returnTo(at, back);
    askPath("Add a project", problem, value => enterProject(at, () => openDirectory(at, value), undefined, reason => askNewProject(at, back, reason)));
  }

  function askPath(heading: string, problem: string | undefined, enter: (directory: string) => Promise<void>): void {
    prompt.ask({
      intro: [local ? "Which directory on this computer?" : "Which directory on the server?"],
      label: "Absolute path",
      ...(problem === undefined ? {} : { problem }),
      answer: value => {
        showWait("Opening the project…");
        run(() => enter(value.trim()));
      },
    });
    show(page(heading, prompt), prompt);
  }

  /** `refused` says where to go on when the project cannot be opened; without
   * it that is the list of projects. */
  async function enterProject(at: ServerLink, open: () => Promise<Project>, listed?: readonly ListedProject[], refused?: (reason: string) => void): Promise<void> {
    let project: Project;
    try {
      project = await open();
    } catch (error) {
      if (over) return;
      const reason = cleanLine(errorMessage(error));
      if (refused !== undefined) return refused(reason);
      return showProjects(at, listed ?? await listProjects(at), reason);
    }
    if (over) return;
    // Coming back while the server still counts the old connection would begin
    // with nothing: no draft, no place.
    leaveChat();
    await leaving;
    if (over) return;
    openedProjects.add(project.projectId);
    showChat(at, project);
  }

  /** Go to a chat of another project, or offer a new one there. Nothing changes
   * when that project cannot be opened. */
  function switchProject(at: ServerLink, target: SwitchTarget, agentKey?: string): void {
    if (switching) return;
    if (chat?.client.connection() !== "live") return tell("Not connected to the server. You are still in this project.", LONG_HINT_MS);
    switching = true;
    run(async () => {
      try {
        const project = await openProject(at, target.projectId).catch((error: unknown) => {
          tell(`The project was not opened: ${cleanLine(errorMessage(error))}`, LONG_HINT_MS);
        });
        if (project === undefined || over || chat === undefined) return;
        collapsedProjects.delete(project.projectId);
        closeOverlay();
        // The screen stays until the next one is there; it takes no input.
        tui.setFocus(null);
        leaveChat();
        render();
        await leaving;
        if (over) return;
        openedProjects.add(project.projectId);
        newChatNext = target.launcher === true;
        showChat(at, project, target, agentKey);
      } finally {
        switching = false;
      }
    });
  }

  function groupsOf(client: TuiClient): AgentGroupsModel {
    const { projectId, canonicalDir } = client.project;
    const { groups, current } = client.projects();
    const known = groups?.find(group => group.projectId === projectId);
    return buildAgentGroups({
      // Until its own list arrives, the project is listed like the others.
      ...(client.overview() === undefined && known !== undefined ? {} : {
        open: { projectId, name: known?.name ?? basename(canonicalDir), directory: canonicalDir, cards: client.cards() },
      }),
      feed: groups, current, collapsed: collapsedProjects,
      subagents: view?.current().otherSubagents ?? DEFAULT_OTHER_SUBAGENTS,
    });
  }

  // --- Chat --------------------------------------------------------------

  /** `agentKey`: start a chat with this agent as soon as the project has its list. */
  function showChat(at: ServerLink, project: Project, target?: SwitchTarget, agentKey?: string): void {
    leaveChat();
    cameFrom = undefined;
    const holder: { composer?: ComposerView } = {};
    const watcher = createChatEventWatcher();
    let watched: OverviewSnapshot | undefined;
    let watchedGroups: ProjectFeedState["groups"];
    let settled = false;
    const client = createTuiClient({
      link: at, project, timers: nodeTimers, storage: storeOf(at), agentsMemory: agentPaneOf(at).memory,
      ...(target === undefined ? {} : { target }),
      changed: change => {
        if (chat === undefined) return;
        const overview = client.overview();
        const { groups } = client.projects();
        if (overview !== undefined && (overview !== watched || groups !== watchedGroups)) {
          watched = overview;
          watchedGroups = groups;
          const chats = watchedChats(groupsOf(client));
          const events = watcher.observe(chats);
          finishedTurns.note(events, chats);
          notify(events);
        }
        if (overview !== undefined && !settled) {
          settled = true;
          if (agentKey !== undefined) client.startChat(agentKey);
          settleCarried(client);
        }
        reopenChat(client);
        chat.screen.update(change);
        if (overview !== undefined) rememberPlace(at, client);
        refreshMenu();
        askStop(client);
        settleFocus();
        render();
      },
      openedElsewhere: opened => switchProject(at, opened),
      signedOut: () => run(async () => {
        leaveChat();
        if (own) await quit("The Schaltpult server ended this session.");
        else await askSignIn(at, "The server ended this session. Sign in again.");
      }),
      away: () => !terminalFocused || lent,
      chatVisible: () => chat !== undefined && terminalFocused && overlay === undefined && !tooSmall(),
      composer: {
        text: () => holder.composer?.text() ?? "",
        textOf: chatId => holder.composer?.textOf(chatId) ?? "",
        takeStored: chatId => holder.composer?.takeStored(chatId) ?? "",
        focus: () => holder.composer?.focus(),
        onFrame: frame => holder.composer?.onFrame(frame),
        remember: text => holder.composer?.remember(text),
        chatClosed: () => holder.composer?.chatClosed(),
      },
      tell: text => tell(cleanLine(text), LONG_HINT_MS),
      keep: (title, text) => kept?.keep({ project: project.canonicalDir, title, text }),
      serverReset: result => run(() => afterReset(at, result)),
      launchFailed(reason, agentOutput) {
        const lines = cleanText(agentOutput).trim().split("\n").slice(-FAILURE_LINES);
        openDialog(() => ({
          key: "launch-failed", title: "The chat was not started",
          rows: [
            { kind: "text", text: cleanText(reason) },
            ...(lines.join("") === "" ? [] : [{ kind: "text" as const, text: theme.bold("Last output of the agent") }, { kind: "text" as const, text: lines.join("\n") }]),
            { kind: "choice", label: "Close", run: () => { closeOverlay(); settleFocus(); } },
          ],
        }), []);
        render();
      },
      ...(options.openBrowser === undefined ? {} : { openBrowser: options.openBrowser }),
    });
    const composer = new ComposerView({
      theme, keys, tui, feed: client.feed,
      command: client.command,
      ownCommands: () => [...(modelPage(client, theme) === undefined ? [] : [{
        name: "model", description: "Choose the model", run: (query: string) => { openMenu([modelPage(client, theme)!], query); render(); },
      }]), {
        name: "options", description: "Model and other options of this chat", run: query => { openMenu([settingsPage(client, theme)], query); render(); },
      }],
      notice: () => {
        const { currentChatId, currentUsage, availableCommands } = client.feed.model.session;
        const notice = memoryOf(client).contextNotices.of(currentChatId, currentUsage, availableCommands);
        return notice === undefined ? undefined : `${notice.text} (${keys.name("menu")}: what to do)`;
      },
      listFiles: client.listFiles,
      focus: () => tui.setFocus(composer),
      tell: text => tell(text, LONG_HINT_MS),
      // It is in the box again: the copy kept here would be the same text twice.
      received: text => {
        const { canonicalDir } = client.project;
        const copy = kept?.list(canonicalDir).find(entry => entry.text === text);
        if (copy !== undefined) kept?.remove(copy.id);
      },
    });
    holder.composer = composer;
    const prompts = createPrompts(client, theme);
    const panel = new PromptPanel({
      theme, model: prompts.current, now: nodeTimers.now,
      maxHeight: () => client.feed.surface() === "setup" ? Math.max(5, terminal.rows - 5) : Math.max(5, Math.floor(terminal.rows / 2)),
    });
    const newChatIn = (projectId: string): void => {
      if (projectId !== project.projectId) return switchProject(at, { projectId, launcher: true });
      closeOverlay();
      openAgents();
      render();
    };
    const paneEntries = (): readonly MenuEntry[] => agentPaneEntries(client, theme, menuHost(client, composer));
    const chatScreen = createChatScreen({
      theme, keys, client, timers: nodeTimers, composer, panel, search: tui,
      settings: new SettingsLine(theme, () => sessionSettings(client), id => {
        const page = settingPage(client, theme, id);
        if (page !== undefined) openMenu([page]);
      }, () => {
        openMenu([settingsPage(client, theme)]);
      }),
      listDocked: wide,
      listHeight: () => overlay?.kind === "chats" ? Math.max(3, terminal.rows - 6) : Math.max(1, terminal.rows - 3 - PROJECT_LINE_HEIGHT),
      onOpen: (chatId, childId) => {
        closeOverlay();
        tui.setFocus(null);
        if (childId === undefined) client.openChat(chatId); else client.openChild(chatId, childId);
        settleFocus(chatId);
        render();
      },
      groups: () => groupsOf(client),
      onOpenOther: other => { switchProject(at, other); render(); },
      onCollapse(projectId, collapsed) {
        if (collapsed) collapsedProjects.add(projectId); else collapsedProjects.delete(projectId);
        client.refresh();
      },
      onNewChat: newChatIn,
      sidebarFits: () => terminal.columns >= SIDEBAR_COLUMNS,
      sidebarWanted: () => { const choice = view?.current().sidebar; return choice === undefined ? undefined : choice === "shown"; },
      sidebarHeight: () => overlay?.kind === "sidebar" ? Math.max(3, terminal.rows - 6) : Math.max(3, terminal.rows - 3 - PROJECT_LINE_HEIGHT),
      onSidebar: action => { followSidebar(client, action); render(); },
      agentsShown: () => view?.current().agentsHidden !== true,
      agentRows: paneEntries,
      columns: () => terminal.columns,
      sizes: () => view?.current() ?? {},
      onResize: (change, done) => { view?.set(change, done); render(); },
      onAgentRow(id) {
        const entry = paneEntries().find(candidate => candidate.id === id);
        if (entry?.ask !== undefined) openDialog(entry.ask(), []);
        else {
          if (entry?.stays !== true) tui.setFocus(null);
          entry?.run?.();
          settleFocus();
        }
        render();
      },
      onAgentMenu(id, place) {
        const page = paneEntries().find(candidate => candidate.id === id)?.menu?.();
        if (page !== undefined) openMenu([{ ...page, at: place }]);
        render();
      },
      onChatMenu(id, target, place) {
        // Read at the click: the menu closes the window the list may be in.
        const host = { ...menuHost(client, composer), open: () => chatScreen.open(id), newChatIn };
        openMenu([{ ...chatRowMenu(client, theme, host, target), at: place }]);
        render();
      },
      onProjects: () => { openProjectMenu(client); render(); },
      onHint: action => { if (action === "quit") requestQuit(); else perform(action, ""); render(); },
      rows: () => terminal.rows,
      scrollbars,
      displayMode,
      onCopy: copy,
      onOpenSession: childId => openConversation(client, childId),
      requestRender: render,
      leaving: () => chat?.client !== client,
    });
    const { place } = agentPaneOf(at);
    if (place !== undefined) chatScreen.agents.restore(place);
    chat = { client, screen: chatScreen, composer, panel, prompts };
    goBack = undefined;
    show(chatScreen.root, wide() && target?.chatId === undefined ? chatScreen.list : null);
    client.start();
    if (newChatNext) {
      newChatNext = false;
      openAgents();
    } else if (!wide() && target?.chatId === undefined) openChats();
  }

  /** Put the keyboard where the user can go on, without taking it from a view
   * that is still there. `opening` is a chat that is on its way. */
  function settleFocus(opening?: string): void {
    // An update must not take the keys from the search box.
    if (chat === undefined || overlay !== undefined || tui.finding) return;
    if (chat.screen.sidebar.focused && !chat.screen.sidebarDocked()) tui.setFocus(null);
    const { composer, panel, client } = chat;
    const asked = panelOpen();
    if (client.feed.surface() === "setup") {
      if (!asked || panel.focused) return;
      panel.guard();
      tui.setFocus(panel);
      return;
    }
    if (listFocused() || (panel.focused && asked)) return;
    const { surface, model } = client.feed;
    const target = surface() === "chat" && (opening === undefined || model.session.currentChatId === opening) ? composer : null;
    if (target === null ? composer.focused || panel.focused : !composer.focused) tui.setFocus(target);
  }

  const panelOpen = (): boolean => chat !== undefined && chat.panel.open();

  /** The first list of chats is there: a draft that the server still has needs
   * no copy, and the user hears about the texts that remain. */
  function settleCarried(client: TuiClient): void {
    const { canonicalDir } = client.project;
    const back = client.resumed() ? carried.filter(draft => draft.project === canonicalDir && client.cards().some(card => card.chatId === draft.chatId)) : [];
    carried = carried.filter(draft => draft.project !== canonicalDir);
    for (const { text } of back) {
      const copy = kept?.list(canonicalDir).find(entry => entry.text === text);
      if (copy !== undefined) kept?.remove(copy.id);
    }
    const texts = kept?.list(canonicalDir).length ?? 0;
    if (texts > 0) tell(`${texts} unsent text${texts === 1 ? "" : "s"} of ended chats ${texts === 1 ? "is" : "are"} kept: ${keys.name("menu")}, Unsent texts.`, LONG_HINT_MS);
  }

  /** `serverEnds` is false when the own server is kept running: its saved
   * draft is not offered to the next client then. */
  function leaveChat(serverEnds = true): void {
    if (chat !== undefined) {
      // The server keeps a draft for this client, but it can end before the return.
      const { client, composer } = chat;
      for (const { chatId, text } of composer.unsentTexts()) {
        const card = client.cards().find(entry => entry.chatId === chatId);
        const saved = serverEnds && own && card !== undefined && client.keepsUnsent() && client.connection() === "live" && text.length <= MESSAGE_CAP;
        const title = card?.title ?? "Chat";
        if (!saved) kept?.keep({ project: client.project.canonicalDir, title, text });
        // Text typed without a connection never reached the server, and of a very
        // long one the server has only the beginning.
        if (client.connection() === "live" && text.length <= MESSAGE_CAP) carried = [...carried, { project: client.project.canonicalDir, chatId, text }];
      }
      leaving = client.dispose();
      if (link !== undefined) agentPaneOf(link).place = chat.screen.agents.place();
      chat.screen.dispose();
    }
    chat = undefined;
  }

  function openChats(): void {
    if (chat === undefined) return;
    if (wide()) return tui.setFocus(chat.screen.list);
    const box = new BoxedOverlay(theme, "Enter: open  Esc: close", chat.screen.list);
    overlay = { kind: "chats", handle: tui.showOverlay(box, { width: "90%", maxHeight: "90%", visible: () => !tooSmall() }) };
  }

  /** A list in a window of its own. */
  function openList(kind: "agents" | "menu" | "find", hintText: string, list: ListView | TwoPaneMenu, place?: ScreenPlace | "drop-down", width: "80%" | "90%" = "80%"): void {
    overlay = { kind, handle: tui.showOverlay(new BoxedOverlay(theme, hintText, list, () => { pressedInside = true; }), {
      maxHeight: "90%", visible: () => !tooSmall(),
      ...(typeof place === "object" ? { width: Math.min(CONTEXT_MENU_WIDTH, terminal.columns), col: place.x, row: place.y } : {
        width, ...(place === undefined ? {} : { anchor: "top-left" as const, offsetY: PROJECT_LINE_HEIGHT }),
      }),
    }) };
  }

  function openAgents(): void {
    if (chat === undefined || link === undefined) return;
    const { client } = chat;
    const at = link;
    let loaded = false;
    const list = new ListView({
      theme, scrollbars, title: "Start a new chat with", filter: true, empty: "Loading the agents…",
      height: () => Math.max(3, terminal.rows - 6),
      onOpen: agentKey => { closeOverlay(); if (agentKey === OTHER_PROJECT) return showOtherProjects(true); if (agentKey === ADD_AGENT) return addAgent(client); tui.setFocus(null); client.startChat(agentKey); settleFocus(); render(); },
    });
    openList("agents", "Enter: start  Esc: close  Letters: filter", list);
    run(async () => {
      try {
        const agents = launcherEntries(await listAgents(at, client.project.projectId));
        loaded = true;
        list.setRows([...agents.map(agent => ({
          id: agent.agentKey, label: cleanLine(agent.displayName),
          ...(agent.description === undefined ? {} : { detail: cleanLine(agent.description) }),
        })), { id: ADD_AGENT, label: `${AGENT_MANAGEMENT_COPY.add}…` }, { id: OTHER_PROJECT, label: "In another project or directory…" }]);
        render();
      } catch (error) {
        if (overlay?.kind === "agents") closeOverlay();
        if (!loaded && over) return;
        tell(cleanLine(errorMessage(error)), LONG_HINT_MS);
      }
    });
  }

  function addAgent(client: TuiClient): void {
    client.agentDefinitions.read();
    openDialog(agentForm(client.agentDefinitions, theme, { close: () => { closeOverlay(); settleFocus(); }, newChat: openAgents }), []);
    render();
  }

  /** Show the last page; Esc goes back to the one before it. */
  function openMenu(pages: readonly MenuPage[], query = ""): void {
    const page = pages[pages.length - 1]!;
    const all = (): readonly MenuEntry[] => (page.all ?? page.entries)();
    closeOverlay();
    const activate = (entry: MenuEntry, stay?: (thenSelect: string) => void): void => {
      if (entry.open !== undefined) openMenu([...pages, entry.open()]);
      else if (entry.ask !== undefined) openDialog(entry.ask(), pages);
      else if (entry.stays === true) {
        entry.run?.();
        if (entry.thenSelect !== undefined && stay !== undefined) {
          stay(entry.thenSelect);
          refreshMenu();
        }
      } else {
        closeOverlay();
        under = pages;
        entry.run?.();
        if (overlay === undefined) under = undefined;
        settleFocus();
      }
      render();
    };
    const toggleEntry = (entry: MenuEntry | undefined): void => {
      entry?.toggle?.();
      render();
    };
    const menuPage = (): MenuPage => pages[pages.length - 1]!;
    if (pages.length === 1 && page.panes !== undefined && page.panes() !== undefined && terminal.columns >= TWO_PANE_COLUMNS && page.at === undefined && page.dropDown !== true) {
      const paneRows = (): readonly TwoPanePane[] => (menuPage().panes?.() ?? []).map(pane => {
        const mark = pane.mark();
        return { id: pane.id, label: pane.label, ...(mark === undefined ? {} : { mark }), rows: menuRows(pane.entries()) };
      });
      const paneEntry = (paneId: string, id: string): MenuEntry | undefined =>
        menuPage().panes?.()?.find(pane => pane.id === paneId)?.entries().find(entry => entry.id === id);
      const twoPane = new TwoPaneMenu({
        theme, title: page.title, scrollbars,
        height: () => Math.max(4, terminal.rows - 6),
        panes: paneRows,
        onOpenPane: (paneId, id) => { const entry = paneEntry(paneId, id); if (entry !== undefined) activate(entry); },
        onTogglePane: (paneId, id) => toggleEntry(paneEntry(paneId, id)),
        onMenuPane: (paneId, id, at) => {
          const next = paneEntry(paneId, id)?.menu?.();
          if (next !== undefined) openMenu([...pages, { ...next, at }]);
          render();
        },
        searchRows: () => menuRows(all()),
        onSearchOpen: id => { const entry = all().find(candidate => candidate.id === id); if (entry !== undefined) activate(entry); },
        onSearchToggle: id => toggleEntry(all().find(candidate => candidate.id === id)),
        onSearchMenu: (id, at) => {
          const next = all().find(candidate => candidate.id === id)?.menu?.();
          if (next !== undefined) openMenu([...pages, { ...next, at }]);
          render();
        },
      });
      menu = { pages, view: twoPane };
      openList("menu", "Up/Down: group  Tab: entries  Enter: open  Esc: close  Letters: filter", twoPane, undefined, "90%");
      refreshMenu();
      if (query !== "") twoPane.search(query);
      return;
    }
    const list = new ListView({
      theme, scrollbars, title: page.title, empty: page.empty ?? "", filter: page.all === undefined ? true : { all: () => menuRows(all()) },
      ...(page.note === undefined ? {} : { note: width => noteLines(page.note!(), theme, width) }),
      onToggle: id => toggleEntry(all().find(candidate => candidate.id === id)),
      onMenu(id, at) {
        const next = all().find(candidate => candidate.id === id)?.menu?.();
        if (next !== undefined) openMenu([...pages, { ...next, at }]);
        render();
      },
      height: () => Math.max(3, terminal.rows - 6),
      onOpen: id => {
        const entry = all().find(candidate => candidate.id === id);
        if (entry === undefined) return;
        activate(entry, thenSelect => { list.restore({ ...list.place(), selected: thenSelect, detached: false, query: "" }); });
      },
    });
    menu = { pages, view: list };
    openList("menu", `Enter: choose  Esc: ${pages.length > 1 ? "back" : "close"}  ${page.keys ?? "Letters: filter"}`, list, page.at ?? (page.dropDown === true ? "drop-down" : undefined));
    refreshMenu();
    if (query !== "") list.search(query);
  }

  /** Show the question of a stop, or take it away once it is settled. */
  function askStop(client: TuiClient): void {
    const decision = client.stopDecision();
    if (decision === undefined) {
      if (overlay?.stops !== undefined) closeOverlay();
    } else if (overlay?.stops !== decision.chatId) {
      openDialog(() => stopQuestion(client, decision), []);
      overlay!.stops = decision.chatId;
    }
  }

  function openDialog(model: Dialog, pages: readonly MenuPage[]): void {
    closeOverlay();
    under = pages;
    const panel = new PromptPanel({ theme, model, now: nodeTimers.now, maxHeight: () => Math.max(4, terminal.rows - 6) });
    overlay = { kind: "dialog", dialog: model, handle: tui.showOverlay(new BoxedOverlay(theme, "", panel), { width: "80%", maxHeight: "90%", visible: () => !tooSmall() }) };
  }

  function copy(text: string): void {
    terminal.write(`\x1b]52;c;${Buffer.from(copyableText(text)).toString("base64")}\x07`);
    tell("Copied, if your terminal allows it.");
  }

  function openPromptSearch(client: TuiClient, composer: ComposerView): void {
    if (!composer.writable) return tell("Open a chat first: the message goes into its box.");
    const search = promptList(theme, () => Math.max(3, terminal.rows - 6), scrollbars, text => {
      closeOverlay();
      composer.add(text);
      tui.setFocus(composer);
      render();
    });
    openList("find", "Enter: put into the message box  Esc: close", search.list);
    const { handle } = overlay!;
    void client.earlierPrompts().then(found => {
      if (overlay?.handle !== handle) return;
      if (found === undefined) { closeOverlay(); settleFocus(); tell("The connection was lost."); return; }
      search.show(found);
      render();
    });
  }

  function openOwnMessages(client: TuiClient, screen: ChatScreen): void {
    const { surface, transcript } = client.feed;
    if (surface() !== "chat" && surface() !== "child") return tell("Open a chat first.");
    openList("find", "Enter: go to it  Esc: close", ownPromptList(theme, transcript.items(), () => Math.max(3, terminal.rows - 6), scrollbars, id => {
      closeOverlay();
      settleFocus();
      if (!screen.goTo(id)) tell("This message is no longer there.");
      render();
    }));
  }

  function findInChat(client: TuiClient): void {
    if (client.feed.transcript.items().length === 0) return tell("There is no text to search yet.");
    tui.toggleFind();
  }

  /** Beside the conversation, or in a window where the terminal is narrow. */
  function toggleSidebar(screen: ChatScreen): void {
    const wasOpen = overlay?.kind === "sidebar";
    closeOverlay();
    settleFocus();
    if (wasOpen) return;
    if (screen.sidebarContent() === undefined) return tell("Open a chat first.");
    if (terminal.columns < SIDEBAR_COLUMNS) {
      overlay = { kind: "sidebar", handle: tui.showOverlay(new BoxedOverlay(theme, `${SIDEBAR_COPY.title}  Enter: go to it  Left/Right: button  s: stop  Esc: close`, screen.sidebar), { width: "80%", maxHeight: "90%", visible: () => !tooSmall() }) };
      return;
    }
    if (screen.sidebarDocked()) {
      view?.set({ sidebar: "hidden" });
      settleFocus();
      return;
    }
    // Back to "when there is something to follow", as far as that shows it now.
    view?.set({ sidebar: undefined });
    if (!screen.sidebarDocked()) view?.set({ sidebar: "shown" });
  }

  /** A subagent of the open chat, or its root conversation. */
  function openConversation(client: TuiClient, childId: string | undefined): void {
    const { currentChatId } = client.feed.model.session;
    tui.setFocus(null);
    if (childId === undefined) client.openChat(currentChatId); else client.openChild(currentChatId, childId);
    settleFocus(currentChatId);
  }

  function followSidebar(client: TuiClient, action: SidebarAction): void {
    if (action.kind === "stop") { client.command("tool/cancel-item", { toolRowId: action.rowId }); return; }
    if (action.kind === "queue") {
      const { run: what } = action;
      if ("edit" in what || "manage" in what) {
        const { queuePage, scheduledPage } = createQueuePages(client, theme, menuHost(client, chat!.composer));
        openMenu([queuePage(), ...("edit" in what ? [scheduledPage(what.edit)] : [])]);
      } else {
        const { command, ...fields } = what;
        client.command(command, fields as never);
      }
      return;
    }
    closeOverlay();
    if (action.kind === "child") { openConversation(client, action.childId); return; }
    settleFocus();
    if (chat?.screen.goTo(action.rowId) !== true) tell(SIDEBAR_COPY.gone);
  }

  function writeInEditor(composer: ComposerView): void {
    const edit = options.editFile;
    if (edit === undefined) return;
    const { chat: chatId } = composer;
    if (!composer.writable || chatId === undefined) return tell("Open a chat first.");
    const before = composer.text();
    run(() => inEditor(async () => {
      const text = await editText(before, edit);
      if (chat?.composer === composer && composer.chat === chatId && composer.writable) return composer.replace(text);
      if (text.trim() === "" || text === before) return;
      kept?.keep({ project: chat?.client.project.canonicalDir ?? options.cwd, title: "Written in the editor", text });
      tell(`The chat is no longer open. The text is kept: ${keys.name("menu")}, Unsent texts.`, LONG_HINT_MS);
    }));
  }

  async function saveNew(path: string, text: string): Promise<string | undefined> {
    try {
      const file = newFilePath(path.trim());
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text, { flag: "wx", mode: 0o600 });
      return undefined;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EEXIST" ? "There is something with this name already. Choose another name." : `Not saved: ${cleanLine(errorMessage(error))}`;
    }
  }
  const newFilePath = (name: string): string => resolve(options.cwd, name.replace(/^~(?=\/|$)/, homedir()));

  function jump(screen: ChatScreen, step: 1 | -1): void {
    if (!screen.jump(step)) tell(step === -1 ? "No message of yours is further up." : "No message of yours is further down.");
  }

  /** Find a chat or subagent; the names are the ones of the chat list. */
  function openFinder(): void {
    if (chat === undefined) return;
    const { screen } = chat;
    const list = new ListView({
      theme, scrollbars, title: "Find a chat: type a part of its name, agent or directory", empty: "No chats in this project",
      height: () => Math.max(3, terminal.rows - 6), filter: screen.find, onOpen: screen.open,
    });
    openList("find", "Enter: open  Esc: close", list);
    finder = list;
    refreshMenu();
  }

  /** The chats of this project keep running meanwhile. */
  /** The projects, below the line that names the open one. */
  function openProjectMenu(client: TuiClient): void {
    const at = link;
    const saved = client.agentProjects.saved();
    closeOverlay();
    // An older server does not tell them here.
    if (at === undefined || saved.length === 0) return showOtherProjects(false);
    const { groups } = client.projects();
    openMenu([{
      title: "Projects", dropDown: true,
      current: () => client.project.projectId,
      entries: () => [
        ...client.agentProjects.saved().map(({ projectId, name, directory }): MenuEntry => {
          const chats = projectId === client.project.projectId ? client.cards().length : groups?.find(group => group.projectId === projectId)?.cards.length ?? 0;
          return {
            id: projectId, label: cleanLine(name), detail: cleanLine(directory),
            ...(chats === 0 ? {} : { mark: `${chats} open` }),
            run: () => { if (projectId !== client.project.projectId) switchProject(at, { projectId }); },
          };
        }),
        { id: ADD_PROJECT, label: "Add project…", run: () => addProject(client) },
        { id: OTHER_DIRECTORY, label: "Another directory…", run: () => showOtherProjects(false) },
      ],
    }]);
  }

  function addProject(client: TuiClient): void {
    if (chat === undefined || link === undefined) return;
    const at = link;
    cameFrom = client.project;
    newChatNext = false;
    leaveChat();
    askNewProject(at, client.project);
  }

  function showOtherProjects(newChat: boolean): void {
    if (chat === undefined || link === undefined) return;
    const at = link;
    cameFrom = chat.client.project;
    newChatNext = newChat;
    leaveChat();
    run(() => chooseProject(at));
  }

  /** Go to the next chat or subagent that waits, in any project. */
  function nextInput(client: TuiClient): void {
    if (link === undefined) return;
    const { projectId } = client.project;
    const { currentChatId: chatId, childSelection } = client.feed.model.session;
    const next = inputRound.next(waitingEntries(groupsOf(client)), chatId === "" ? undefined : { projectId, chatId, ...(childSelection === null ? {} : { childId: childSelection.childId }) });
    if (next !== undefined && next.projectId !== projectId) return switchProject(link, next);
    tui.setFocus(null);
    if (next === undefined) { settleFocus(); return tell(messageText("overview.none-need-input")); }
    if (next.childId === undefined) client.openChat(next.chatId); else client.openChild(next.chatId, next.childId);
    settleFocus(next.chatId);
  }

  /** The server's address and the chat on the screen, for a browser. */
  function linkForBrowser(client: TuiClient): BrowserLink {
    const at = link!;
    const { currentChatId } = client.feed.model.session;
    return {
      onlyHere: !insecureHost(at.origin),
      endsWithClient: own,
      urls: browserLink(at, client.project.projectId, currentChatId === "" ? undefined : currentChatId),
    };
  }

  function setDisplayMode(kind: DisplayModeKind, mode: VisibilityMode): void {
    modes.cycle(kind, mode);
    chat?.screen.modesChanged();
  }

  function menuHost(client: TuiClient, composer: ComposerView): MenuHost {
    const { canonicalDir } = client.project;
    /** For the chat displayed now. The server takes files only for the chat on
     * the screen, so a file whose chat was left meanwhile is dropped. */
    const attachHere = (): ((name: string, bytes: Buffer) => void) => {
      const { currentChatId: chatId } = client.feed.model.session;
      return (name, bytes) => {
        if (over || chat?.client !== client || client.feed.surface() !== "chat" || client.feed.model.session.currentChatId !== chatId) {
          tell("Not attached: you left the chat while the file was read.", LONG_HINT_MS);
          return;
        }
        client.command("chat/attach-client-file", { bytesBase64: bytes.toString("base64"), name });
      };
    };
    return {
      close: () => { closeOverlay(); settleFocus(); },
      back: () => { menuBack(); },
      waiting: () => groupsOf(client).waiting,
      startChat(agentKey, projectId = client.project.projectId) {
        if (projectId === client.project.projectId) client.startChat(agentKey);
        else if (link !== undefined) switchProject(link, { projectId }, agentKey);
      },
      nextInput: () => nextInput(client),
      browserLink: () => linkForBrowser(client),
      ...(own ? { keepServer: () => void quit(undefined, "keep-server") } : {}),
      ...(local && !own && options.stopServer !== undefined ? { stopServer: () => void quit(undefined, "stop-server") } : {}),
      tell: text => tell(text, LONG_HINT_MS),
      copy,
      displayMode,
      setDisplayMode,
      attachPath: path => {
        const attach = attachHere();
        void readForAttachment(path, canonicalDir).then(file => attach(file.name, file.bytes)).catch((error: unknown) => tell(`Not attached: ${cleanLine(errorMessage(error))}`, LONG_HINT_MS));
      },
      attachClipboard: () => {
        const attach = attachHere();
        void readClipboard().then(bytes => {
          if (bytes === "unsupported") tell("No desktop clipboard is available here, and this terminal does not hand over its own (OSC 5522). Attach a file by its path: see Attach files in the menu.", LONG_HINT_MS);
          else if (bytes === undefined || bytes.length === 0) tell("The clipboard holds no image.");
          else if (bytes.length > MAX_CLIENT_IMAGE_BYTES) tell("Not attached: the image is larger than 8 MB.", LONG_HINT_MS);
          else attach("clipboard.png", bytes);
        }).catch((error: unknown) => tell(`The clipboard could not be read: ${cleanLine(errorMessage(error))}.`, LONG_HINT_MS));
      },
      viewFile: path => openFile(client, path, under ?? []),
      memory: () => memoryOf(client),
      message: () => composer.text(),
      append: part => composer.append(part),
      runCommand: name => composer.runCommand(name),
      sendLater: at => composer.send("queue", at),
      newChat: openAgents,
      viewChanges: path => openChanges(client, path, under ?? []),
      keptTexts: () => kept?.list(canonicalDir) ?? [],
      removeKeptText: id => kept?.remove(id),
      insert: text => composer.insert(text),
      keys,
      searchPrompts: () => openPromptSearch(client, composer),
      ...(options.editFile === undefined ? {} : {
        writeInEditor: () => writeInEditor(composer),
        editText: (text, done) => run(() => inEditor(async () => { done(await editText(text, options.editFile!)); })),
      }),
      jump: step => { if (chat !== undefined) jump(chat.screen, step); },
      findInChat: () => findInChat(client),
      sidebar: () => { if (chat !== undefined) toggleSidebar(chat.screen); },
      ownMessages: () => { if (chat !== undefined) openOwnMessages(client, chat.screen); },
      saveNew,
      newFilePath,
      view: () => view?.current() ?? { agentsHidden: false },
      setView(change) {
        view?.set(change);
        if ("theme" in change) themes.choose(change.theme);
        refreshMenu();
        client.refresh();
      },
      themeRefused: () => themes.refused(),
      ...(options.editSettings === undefined ? {} : {
        editSettings: () => run(() => inEditor(async () => {
          const { keys: read, notice } = await options.editSettings!();
          keymap = read;
          if (notice !== undefined) tell(notice, LONG_HINT_MS);
        })),
      }),
      ...(options.changeKeys === undefined ? {} : { changeKeys: (changes: KeyChanges) => { keymap = options.changeKeys!(changes); } }),
    };
  }

  function openFile(client: TuiClient, path: string, pages: readonly MenuPage[]): void {
    void client.readFile(path).then(file => {
      if (over || chat?.client !== client || overlay !== undefined) return;
      if ("refused" in file) { tell(cleanLine(file.refused), LONG_HINT_MS); return; }
      // Only a server on this computer has the file where the editor looks.
      const edit = target.kind === "own" ? options.editFile : undefined;
      const view = createFileView({
        theme, text: file.text, height: () => Math.max(3, terminal.rows - 6), scrollbars,
        onKey: data => { if (data === "e" && edit !== undefined) run(() => inEditor(() => edit(join(client.project.canonicalDir, path)))); },
      });
      under = pages;
      const title = `${cleanLine(path)}  ${edit === undefined ? "" : "e: open in the editor  "}Esc: back`;
      overlay = { kind: "file", handle: tui.showOverlay(new BoxedOverlay(theme, title, view), { width: "95%", maxHeight: "95%", visible: () => !tooSmall() }) };
      render();
    });
  }

  /** All edits of one changed file; n and p go to its neighbours. */
  function openChanges(client: TuiClient, path: string, pages: readonly MenuPage[], step = 0): void {
    const notes = memoryOf(client).reviewNotes(client.feed.model.session.currentChatId);
    const file = shownFile(client, theme, path, notes, step);
    if (file === undefined) return tell(step > 0 ? "This is the last file." : step < 0 ? "This is the first file." : "This file has no changes any more.");
    closeOverlay();
    let picks: readonly Pickable[] = [];
    const now = (): ShownFile => shownFile(client, theme, file.path, notes) ?? file;
    const view = new LinesView({
      theme, scrollbars, height: () => Math.max(3, terminal.rows - 6),
      lines: width => { const drawn = now().draw(width); ({ picks } = drawn); return drawn.lines; },
      picker: {
        picks: () => picks,
        onPick: (first, last) => { askComment(client, now(), first, last, notes, pages); render(); },
      },
      onKey: data => { if (data === "n") openChanges(client, file.path, pages, 1); else if (data === "p") openChanges(client, file.path, pages, -1); },
    });
    under = pages;
    overlay = { kind: "file", handle: tui.showOverlay(new BoxedOverlay(theme, `${file.title}  Up/Down, Enter: comment on a line  Shift+Up/Down: on several  n/p: next, previous file  Esc: back`, view), { width: "95%", maxHeight: "95%", visible: () => !tooSmall() }) };
    render();
  }

  /** A comment on lines of a changed file; afterwards the file is shown again. */
  function askComment(client: TuiClient, file: ShownFile, first: number, last: number, notes: ReviewNotes, pages: readonly MenuPage[]): void {
    const place = { path: file.path, lines: chosenLines(file, first, last) };
    if (place.lines.length === 0) return;
    const before = notes.draft();
    let text = before !== undefined && notePlace(before) === notePlace(place) ? before.text : "";
    const shown = text;
    const back = (): void => { notes.setDraft(undefined); openChanges(client, file.path, pages); };
    openDialog(() => ({
      key: "comment", title: `Comment on ${cleanLine(notePlace(place))}`,
      rows: [
        ...place.lines.slice(0, 5).map(line => ({ kind: "text" as const, text: theme.dim(cleanLine(`${line.op} ${line.text}`)) })),
        ...(place.lines.length > 5 ? [{ kind: "text" as const, text: theme.dim(`… ${place.lines.length - 5} more lines`) }] : []),
        { kind: "input", id: "comment", value: cleanLine(shown), set: next => { text = next; notes.setDraft({ ...place, text }); } },
        { kind: "choice", label: REVIEW_NOTE_COPY.save, run: () => { notes.add({ ...place, text }); back(); } },
        { kind: "choice", label: REVIEW_NOTE_COPY.cancel, run: back },
      ],
    }), pages);
  }

  /** From this computer's desktop, or else from the terminal, wherever that runs. */
  async function readClipboard(): Promise<Buffer | "unsupported" | undefined> {
    let problem: unknown;
    if (options.readClipboardImage !== undefined) {
      try { return await options.readClipboardImage(); } catch (error) { problem = error; }
    }
    const notice = "Waiting for the terminal. It may ask you to allow reading the clipboard.";
    const waiting = setTimeout(() => tell(notice, 60_000), 500);
    try {
      const image = await terminalClipboard.readImage();
      if (image === "unsupported" && problem !== undefined) throw problem;
      return image;
    } finally {
      clearTimeout(waiting);
      if (hint === notice) tell("");
    }
  }

  /** Give the terminal to another program and take it back. */
  async function inEditor(edit: () => Promise<void>): Promise<void> {
    // Its answer would be typed into the other program.
    if (terminalClipboard.busy()) { tell("The terminal is still handing over the clipboard. Try again in a moment."); return; }
    closeOverlay();
    tui.setLayoutRoot(new Container());
    await terminal.drainInput(100, 20);
    tui.stop();
    lent = true;
    try {
      await edit();
    } catch (error) {
      tell(`The editor did not start: ${cleanLine(errorMessage(error))}`, LONG_HINT_MS);
    }
    lent = false;
    if (over) return;
    tui.setLayoutRoot(host);
    tui.start();
    settleFocus();
    tui.requestRender(true);
  }

  const menuRows = (entries: readonly MenuEntry[]) => entries.map(({ toggle, ...entry }) => ({ ...entry, toggles: toggle !== undefined }));

  function refreshMenu(): void {
    const page = menu?.pages[menu.pages.length - 1];
    if (menu !== undefined && page !== undefined) {
      if (menu.view instanceof TwoPaneMenu) menu.view.refresh();
      else menu.view.setRows(menuRows(page.entries()), page.current?.());
    }
    finder?.setRows(chat?.screen.find("") ?? []);
  }

  function menuBack(): boolean {
    if (overlay !== undefined && under !== undefined && under.length > 0) {
      openMenu(under);
      return true;
    }
    const pages = menu?.pages ?? [];
    if (pages.length < 2) return false;
    openMenu(pages.slice(0, -1));
    return true;
  }

  function openHelp(): void {
    const lines = (width: number): string[] => {
      const rows = keys.helpRows();
      const keyWidth = Math.max(...rows.map(([names]) => names.length)) + 2;
      if (width < keyWidth + 30) return rows.flatMap(([names, text]) => wrapTextWithAnsi(`${theme.bold(names)}: ${text}`, width));
      return rows.flatMap(([names, text]) => wrapTextWithAnsi(text, width - keyWidth)
        .map((line, index) => `${index === 0 ? theme.bold(names.padEnd(keyWidth)) : " ".repeat(keyWidth)}${line}`));
    };
    // The frame takes two rows of the 90 %.
    const view = new LinesView({ theme, scrollbars, lines, height: () => Math.max(3, Math.floor(terminal.rows * 0.9) - 2), onKey() {} });
    overlay = { kind: "help", handle: tui.showOverlay(new BoxedOverlay(theme, options.changeKeys === undefined || chat === undefined ? "Keys" : `Keys  (change them: ${keys.name("menu")}, Keys)`, view), { width: "80%", maxHeight: "90%", visible: () => !tooSmall() }) };
  }

  function closeOverlay(): boolean {
    // The search box is the library's own overlay.
    const { finding } = tui;
    if (finding) tui.toggleFind();
    if (overlay === undefined) return finding;
    const { handle, stops } = overlay;
    overlay = undefined;
    menu = undefined;
    finder = undefined;
    under = undefined;
    handle.hide();
    // Leaving the question unanswered keeps the chat.
    if (stops !== undefined && chat?.client.stopDecision()?.chatId === stops) chat.client.answerStop(false);
    return true;
  }

  // --- Keys --------------------------------------------------------------

  const listFocused = (): boolean => chat?.screen.list.focused === true || chat?.screen.agents.focused === true || chat?.screen.sidebar.focused === true
    || (chat?.screen.queue.focused === true && chat.screen.queue.open());

  /** Is this key the application's, and not the focused component's? */
  function perform(action: KeyAction, data: string): boolean {
    switch (action) {
      case "quit": requestQuit(); return true;
      case "help": {
        const wasHelp = overlay?.kind === "help";
        closeOverlay();
        if (!wasHelp) openHelp();
        return true;
      }
      case "close": return close();
      default:
    }
    if (chat === undefined || overlay?.kind === "help") return false;
    const { client, composer, panel, screen } = chat;
    // The completion menu of the message box owns Tab and End.
    const completing = composer.focused && composer.capturesViewportInput;
    switch (action) {
      case "chats": closeOverlay(); openChats(); return true;
      case "agents": {
        closeOverlay();
        if (!wide()) { openMenu([historyPage(client, theme, menuHost(client, composer))]); return true; }
        const hidden = view?.current().agentsHidden !== true;
        if (hidden && screen.agents.focused) tui.setFocus(null);
        view?.set({ agentsHidden: hidden });
        if (hidden) settleFocus(); else tui.setFocus(screen.agents);
        return true;
      }
      case "find": {
        const wasFind = overlay?.kind === "find";
        closeOverlay();
        if (!wasFind) openFinder();
        return true;
      }
      case "earlierMessages": closeOverlay(); openPromptSearch(client, composer); return true;
      case "ownMessages": closeOverlay(); openOwnMessages(client, screen); return true;
      case "findInChat": {
        const { finding } = tui;
        closeOverlay();
        if (finding) settleFocus(); else findInChat(client);
        return true;
      }
      case "sidebar": toggleSidebar(screen); return true;
      case "newChat": closeOverlay(); openAgents(); return true;
      case "menu": {
        const wasMenu = overlay?.kind === "menu";
        closeOverlay();
        if (!wasMenu) openMenu([chatMenu(client, theme, menuHost(client, composer))]);
        return true;
      }
      case "rowMenu": {
        const { currentChatId: chatId } = client.feed.model.session;
        const view = overlay?.kind === "menu" ? menu?.view : [screen.list, screen.agents].find(candidate => candidate.focused);
        if (view !== undefined) view.openRowMenu();
        else if (overlay === undefined && chatId !== undefined) screen.chatMenu(chatId);
        return true;
      }
      case "options":
        closeOverlay();
        if (client.feed.surface() !== "chat") tell("Open a chat first.");
        else openMenu([settingsPage(client, theme)]);
        return true;
      case "nextInput":
        if (groupsOf(client).waiting === 0) tell("No chat needs your answer.");
        else { closeOverlay(); nextInput(client); }
        return true;
      case "details":
        tell(screen.toggleDetails() ? "Details are shown." : "Details are hidden.");
        return true;
      case "toolDisplay":
      case "reasoningDisplay": {
        const kind = action === "toolDisplay" ? "tool" : "reasoning";
        const mode = nextMode(displayMode(kind));
        setDisplayMode(kind, mode);
        refreshMenu();
        tell(`${MODE_SUBJECT[kind]}: ${MODE_LABEL[mode]}`);
        return true;
      }
      case "projects": openProjectMenu(client); return true;
      default:
    }
    const covered = overlay !== undefined || tui.finding;
    if (covered || completing) {
      if (action === "focus" && overlay?.kind === "menu" && menu?.view instanceof TwoPaneMenu) return false;
      return action === "focus" && covered;
    }
    switch (action) {
      case "sendOther": composer.sendOther(); return true;
      case "previousMessage": jump(screen, -1); return true;
      case "nextMessage": jump(screen, 1); return true;
      case "writeInEditor": writeInEditor(composer); return true;
      case "pasteImage": {
        const paste = menuHost(client, composer).attachClipboard;
        if (!composer.focused) return false;
        if (client.feed.model.compose.attachSupported !== true) tell("This agent takes no files.");
        else paste();
        return true;
      }
      case "focus": {
        const stops: Component[] = [
          ...(client.feed.surface() === "chat" ? [composer] : []),
          ...(panelOpen() ? [panel] : []),
          ...(screen.queue.open() ? [screen.queue] : []),
          ...(wide() ? [screen.list] : []),
          ...(wide() && view?.current().agentsHidden !== true ? [screen.agents] : []),
          ...(screen.sidebarDocked() ? [screen.sidebar] : []),
        ];
        const at = stops.findIndex(stop => (stop as Component & { focused?: boolean }).focused === true);
        const next = stops[(at + 1) % stops.length];
        if (next === undefined) openChats(); else tui.setFocus(next);
        return true;
      }
      case "follow":
        if (listFocused() || panel.focused || (composer.focused && composer.text() !== "" && !matchesKey(data, "ctrl+end"))) return false;
        screen.scroll.scrollToEnd();
        return true;
      case "lineUp":
      case "lineDown":
        if (listFocused() || panel.focused || composer.focused) return false;
        screen.scroll.scrollBy(action === "lineUp" ? -1 : 1);
        return true;
      default: return false;
    }
  }

  /** Esc: the top window first, then the question, then the turn. */
  function close(): boolean {
    if (menuBack()) return true;
    if (closeOverlay()) { settleFocus(); return true; }
    if (goBack !== undefined) { goBack(); return true; }
    if (chat === undefined) return false;
    const { client, composer, panel } = chat;
    if (composer.focused && composer.capturesViewportInput) return false;
    if (client.feed.prompts.consent !== undefined) { client.command("consent/decline"); return true; }
    if (chat.screen.agents.focused && chat.screen.agents.clearFilter()) return true;
    if (listFocused() || panel.focused) { tui.setFocus(null); settleFocus(); return true; }
    const { session } = client.feed.model;
    if (session.childSelection !== null) { client.openChat(session.childSelection.chatId); return true; }
    if (client.feed.surface() !== "chat") return false;
    if (session.loadOverlay.up) { client.command("chat/cancel-load"); return true; }
    if (session.cancelling || !(isLivePhase(session.turnPhase) || session.turnPhase === "waiting")) return false;
    if (confirmed("stop")) { hint = ""; client.command("chat/cancel-turn", session.turnIdentity ?? {}); }
    else tell(`Press ${keys.name("close")} again to stop the agent.`);
    return true;
  }

  tui.addInputListener(data => {
    if (isKeyRelease(data)) return undefined;
    const action = keys.action(data);
    const press = overlay?.dialog?.().press;
    const key = press === undefined ? undefined : pressedKey(data);
    // Ctrl+C still quits, except where it is the answer already.
    if (press !== undefined && key !== undefined && action !== "quit") {
      if (key.id === "escape") close(); else press(key);
      render();
      return { consume: true };
    }
    if (switching && chat === undefined && action !== "quit") return { consume: true };
    if (action !== "quit" && action !== "close") { armed = undefined; hint = ""; }
    if (action === undefined || !perform(action, data)) return undefined;
    render();
    return { consume: true };
  });

  // The read receipt needs a key the user pressed while looking at the chat.
  // Wheel turns count; terminal replies and pointer moves do not.
  function readsChat(data: string): boolean {
    if (chat === undefined || overlay !== undefined || listFocused() || isKeyRelease(data)) return false;
    return parseKey(data) !== undefined || /^\x1b\[<6[45];/.test(data);
  }

  // --- Start and end -----------------------------------------------------

  /** Every asynchronous step runs here: a failure becomes a sentence. */
  function run(step: () => Promise<void>): void {
    step().catch((error: unknown) => {
      if (over) return;
      const text = cleanLine(errorMessage(error));
      if (link === undefined || own) void quit(text);
      else {
        goBack = undefined;
        const at = link;
        prompt.ask({ intro: [theme.error(`The server at ${at.origin} does not answer as expected.`), text], label: "Press Enter to try again", mayBeEmpty: true, answer: () => run(() => signIn(at)) });
        show(page("Schaltpult", prompt), prompt);
      }
    });
  }

  async function signIn(at: ServerLink): Promise<void> {
    showWait(`Connecting to ${at.origin}…`);
    if ((await checkSession(at)).signedIn) return chooseProject(at);
    return askSignIn(at);
  }

  /** Sign in to the server that already runs on this state directory, if one does. */
  async function joinRunning(serverArgs: readonly string[]): Promise<ServerLink | undefined> {
    const running = await options.findServer();
    if (over || running === undefined) return undefined;
    const at = createServerLink(running.origin);
    const answer = await signInLocally(running, at.http);
    if (over) return undefined;
    // Starting a second server could overwrite the chats of a busy first one.
    if (answer === "silent") throw new Error(`A Schaltpult server at ${running.origin} does not answer. Stop it, or try again.`);
    if (answer === "joined") {
      if (serverArgs.length > 0) throw new Error(`A Schaltpult server already runs at ${running.origin} with its own settings. Start without ${serverArgs.filter(arg => arg.startsWith("--")).join(", ")} to use it, or stop it first.`);
      return at;
    }
    return undefined;
  }

  async function begin(): Promise<void> {
    view ??= await openViewSettings(options.viewSettingsPath, error => options.log?.(`view settings: ${errorMessage(error)}`));
    if (view.current().theme !== undefined) themes.choose(view.current().theme);
    kept ??= await openKeptTexts(options.keptTextsPath, error => options.log?.(`unsent texts: ${errorMessage(error)}`));
    if (target.kind === "remote") {
      link = createServerLink(target.origin);
      if (target.token === undefined) return signIn(link);
      showWait("Signing in…");
      const result = await signInWithToken(link, target.token);
      return result.ok ? chooseProject(link) : askSignIn(link, result.reason);
    }
    showWait("Looking for a running server…");
    link = await joinRunning(target.serverArgs);
    if (over) return;
    if (link !== undefined) return chooseProject(link);
    let unlock = options.lockStart();
    while (unlock === undefined) {
      showWait("Waiting for another client that starts the server…");
      await new Promise(resolve => setTimeout(resolve, LOCK_RETRY_MS));
      if (over) return;
      unlock = options.lockStart();
    }
    try {
      // The client that had the lock may have started one meanwhile.
      link = await joinRunning(target.serverArgs);
      if (over) return;
      if (link === undefined) {
        own = true;
        showWait("Starting the server…");
        serverStart = options.startServer(target.serverArgs);
        server = await serverStart;
      }
    } finally {
      unlock();
    }
    if (link !== undefined) return chooseProject(link);
    const started = server!;
    void started.exited.then(() => { if (!over && server === started) void quit("The Schaltpult server stopped unexpectedly."); });
    if (over) return;
    link = createServerLink(started.link.origin);
    const result = await signInWithToken(link, started.link.token);
    if (!result.ok) throw new Error(result.reason);
    await chooseProject(link);
  }

  /** The server removed its settings and state and starts again. */
  async function afterReset(at: ServerLink, result: ResetResult): Promise<void> {
    leaveChat();
    kept?.clear();
    view?.clear();
    showWait("The reset is done. The server starts again…");
    if (result.failures.length > 0) {
      tell(`Not everything could be removed: ${result.failures.map(failure => cleanLine(`${failure.path}: ${failure.reason}`)).join("; ")}. Run the reset again.`, 60_000);
    }
    if (own) {
      const old = server;
      server = undefined;
      serverStart = undefined;
      await old?.stop();
      if (!over) await begin();
      return;
    }
    if (!await waitForRestart(at, result.runtime, RESTART_TIMEOUT_MS)) throw new Error("The server did not start again after the reset. Start it, then run schaltpult-tui.");
    if (over) return;
    if (target.kind === "remote") return signIn(at);
    // The new process names itself in the state directory a moment later;
    // without that this client would start a server of its own beside it.
    for (let tries = 0; tries < 20 && await options.findServer() === undefined; tries++) await new Promise(resolve => setTimeout(resolve, 250));
    if (!over) await begin();
  }

  function requestQuit(): void {
    // A subagent's view has no message box; the hidden draft of its chat stays.
    if (overlay === undefined && chat?.client.feed.surface() === "chat" && chat.composer.clear()) return tell("The message is cleared. Up brings it back.");
    if (confirmed("quit")) {
      void quit();
      return;
    }
    const again = keys.name("quit");
    const cards = own ? chat?.client.cards() ?? [] : [];
    const running = cards.filter(hasWork).length;
    const scheduled = cards.reduce((sum, card) => sum + (card.scheduled ?? 0), 0);
    tell(quitQuestion({ own, running, scheduled, multipleProjects: openedProjects.size > 1, again }));
  }

  function quit(problem?: string, how: "usual" | "keep-server" | "stop-server" = "usual"): Promise<void> {
    ending ??= (async () => {
      over = true;
      nodeTimers.cancel(hintTimer);
      closeOverlay();
      leaveChat(how !== "keep-server");
      // pi-tui prints the whole document when it leaves the alternate screen;
      // a transcript must not land in the shell's scrollback.
      tui.setLayoutRoot(new Container());
      await terminal.drainInput(200, 20);
      tui.stop();
      await kept?.saved();
      await view?.saved();
      const started = server ?? await serverStart?.catch(() => undefined);
      if (how === "keep-server" && started !== undefined && await started.release()) {
        options.ended(problem, `The Schaltpult server keeps running at ${started.link.origin}.\nStart schaltpult-tui again to use it, or to stop it from the menu.`);
        return;
      }
      await started?.stop();
      const failure = how === "keep-server" ? "The server could not be kept running. It was stopped."
        : how === "stop-server" && link !== undefined ? await options.stopServer?.(link.origin) : undefined;
      options.ended(problem ?? failure);
    })();
    return ending;
  }

  return {
    start() {
      tui.setLayoutRoot(host);
      showWait("Starting…");
      tui.start();
      if (options.notice !== undefined) tell(options.notice, 60_000);
      terminal.setTitle("Schaltpult");
      run(begin);
    },
    quit,
  };
}

/** pi-tui asks the terminal, takes the answer out of the input and keeps it to
 * itself. Without that field the bell stays. */
const knowsProgramStatus = (terminal: Terminal): boolean =>
  (terminal as { readonly programStatusSupported?: unknown }).programStatusSupported === true;

/** See every input chunk before pi-tui, which keeps focus reports to itself. */
function tapInput(terminal: Terminal, tap: (data: string, dispatch: (data: string) => void) => void): void {
  const start = terminal.start.bind(terminal);
  terminal.start = (onInput, onResize) => start(data => tap(data, onInput), onResize);
}
