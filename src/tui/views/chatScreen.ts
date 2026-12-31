// The screen for one project: chat list, transcript, messages, status.

import { gitLine } from "../../presentation/uncommittedChanges.js";
import type { ChatRowTarget } from "../chatRowMenu.js";
import type { ScreenPlace } from "../chatMenu.js";
import { clickOf } from "./quickClick.js";
import { changesReceipts, turnReceipts, type TurnReceipt } from "../../presentation/turnReceipt.js";
import { awaySummary, awayText, changesAwaySummary } from "../../presentation/awaySummary.js";
import type { LastSeenLink } from "../../presentation/backToLastSeen.js";
import { basename } from "node:path";
import { HStack, ScrollView, type StackEntry, truncateToWidth, visibleWidth, VStack, type Component, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { CardSummary } from "../../agentOverview/contract.js";
import { chatSidebar, sidebarIsBusy, type ChatSidebar } from "../../client/chatSidebar.js";
import type { TranscriptChange } from "../../client/transcript.js";
import { counts, selectLine, TRANSIENT_MS } from "../../presentation/messagePlacement.js";
import { autoApprovalText, elicitationOutcome, permissionReceipt } from "../../presentation/interactionReceipts.js";
import { COMMAND_COPY, SHARED_TERMS } from "../../presentation/commandCopy.js";
import { queueActions, queueRowActions } from "../../presentation/queueActions.js";
import { queuedOnItsWay, queuedStateText, queuedText, queueSummary } from "../../presentation/queueText.js";
import { missingAttachmentsText } from "../../presentation/sendLater.js";
import { usageLimitText } from "../../presentation/usageLimit.js";
import { contextText } from "../../presentation/usageText.js";
import { messageText } from "../../messages/catalog.js";
import { otherProjects, type AgentGroupsModel } from "../../agentOverview/agentGroups.js";
import type { SwitchTarget } from "../../client/switchTarget.js";
import { chatLabel, headerRow, indented, otherHitRow, otherRows, spaced, stateMark, targetOf } from "./groupRows.js";
import { cardFolderLabel } from "../../agentOverview/projection.js";
import { searchOtherProjects, searchOverview } from "../../agentOverview/search.js";
import type { DisplayModeKind, VisibilityMode } from "../../wire/visibilityMode.js";
import type { ClientTimers } from "../../client/ports.js";
import type { TuiClient } from "../client.js";
import type { KeyAction, Keymap } from "../keymap.js";
import { cleanLine } from "../sanitize.js";
import type { Theme } from "../theme.js";
import { ListView, type ListRow } from "./listView.js";
import { THUMB } from "./scrollbar.js";
import { SidebarView, type SidebarAction } from "./sidebarView.js";
import { QueueView, type QueueLine, type QueueLines } from "./queueView.js";
import { TextBlock } from "./textBlock.js";
import { TranscriptView, type TranscriptAnchor } from "./transcriptView.js";
import { BackLinkView } from "./backLink.js";

const LIST_WIDTH = 32;
const MIN_LIST_WIDTH = 18;
/** A list narrower than this names the agent below the title, not before it. */
const AGENT_NAME_COLUMNS = 40;
const SIDEBAR_WIDTH = 34;
const MIN_SIDEBAR_WIDTH = 22;
/** What a dragged border leaves for the chat. */
const MIN_CHAT_WIDTH = 40;
/** A heading and one row. */
const MIN_PANE_HEIGHT = 2;
const DIVIDER_WIDTH = 3;
const QUEUE_LINES = 3;
/** Never part of a server id. */
const SEPARATOR = "\u0000";
const rowId = (chatId: string, childId: string): string => `${chatId}${SEPARATOR}${childId}`;

const CONNECTION_WORDS = {
  connecting: "Connecting",
  live: "Connected",
  reconnecting: "Reconnecting",
  superseded: "Opened elsewhere",
  stale: "Out of date",
  offline: "Offline",
} as const;


/** Undefined: the size this screen chooses. */
type PaneSizes = { readonly columnWidth?: number | undefined; readonly agentsHeight?: number | undefined; readonly sidebarWidth?: number | undefined };

type ChatScreenOptions = {
  theme: Theme;
  keys: Keymap;
  client: TuiClient;
  timers: ClientTimers;
  /** Beside the transcript, or only in the overlay when the terminal is narrow. */
  listDocked(): boolean;
  listHeight(): number;
  columns(): number;
  /** Sizes the user chose by dragging a border. */
  sizes(): PaneSizes;
  /** Which sections of "This chat" and the left panes are folded. */
  folded(): ReadonlySet<string>;
  onToggleFold(id: string): void;
  /** `done`: the border was released. */
  onResize(change: PaneSizes, done: boolean): void;
  /** "This chat" right of the conversation: whether there is room, whether the
   * user wants it (undefined: when it has something to follow), and its lines. */
  sidebarFits(): boolean;
  sidebarWanted(): boolean | undefined;
  sidebarHeight(): number;
  onSidebar(action: SidebarAction): void;
  /** The Agents pane above the chat list. */
  agentsShown(): boolean;
  agentRows(): readonly ListRow[];
  onAgentRow(id: string): void;
  /** The context menu of a row; without a place it was asked for with a key. */
  onAgentMenu(id: string, at?: ScreenPlace): void;
  onChatMenu(id: string, target: ChatRowTarget, at?: ScreenPlace): void;
  rows(): number;
  scrollbars(): boolean;
  /** The user wants few empty lines. */
  dense(): boolean;
  displayMode(kind: DisplayModeKind): VisibilityMode;
  onCopy(text: string): void;
  /** Go to a subagent of the open chat; undefined: to its root conversation. */
  onOpenSession(childId: string | undefined): void;
  onOpen(chatId: string, childId?: string): void;
  /** All projects with chats, for the list. */
  groups(): AgentGroupsModel;
  onOpenOther(target: SwitchTarget): void;
  onCollapse(projectId: string, collapsed: boolean): void;
  onNewChat(projectId: string): void;
  /** Another project is being opened, and this screen shows until then. */
  leaving(): boolean;
  /** The project line was clicked. */
  onProjects(): void;
  /** A key name in the status line was clicked. */
  onHint(action: KeyAction): void;
  /** What the search box looks for, and the line it goes on from. */
  search: { findQuery(): string; findFrom: number | undefined };
  composer: Component;
  /** Below the message box. */
  settings: Component;
  panel: Component;
  requestRender(): void;
};

export type ChatScreen = {
  readonly root: Component;
  readonly list: ListView;
  readonly agents: ListView;
  readonly scroll: ScrollView;
  readonly sidebar: SidebarView;
  /** Undefined without a chat. */
  sidebarContent(): ChatSidebar | undefined;
  /** What waits, above the message box. */
  readonly queue: QueueView;
  sidebarDocked(): boolean;
  /** Open or close all tool and thought details; answers the new state. */
  toggleDetails(): boolean;
  /** Scroll to the user's message before or after; false when there is none. */
  jump(step: 1 | -1): boolean;
  /** Whether the back-to-last-seen link is offered. */
  backToLastSeen(): boolean;
  /** Go to the remembered place; false when there is none. */
  goToLastSeen(): boolean;
  /** Scroll to a row and stay there; false when it is gone. */
  goTo(id: string): boolean;
  /** Another display mode was chosen. */
  modesChanged(): void;
  /** Dense was switched: the text the user reads stays where it is. */
  densityChanged(): void;
  /** Chats and subagents whose name, agent or directory has this text; all
   * of them without a text. */
  find(query: string): readonly ListRow[];
  /** Open a row of the chat list or of `find`. */
  open(id: string): void;
  /** The context menu of a chat, wherever the keyboard is. */
  chatMenu(chatId: string): void;
  /** Bring the mounted rows and the list up to the client's facts. */
  update(change: TranscriptChange): void;
  dispose(): void;
};

/** The line at the top that names the project. */
export const PROJECT_LINE_HEIGHT = 1;

export function createChatScreen(options: ChatScreenOptions): ChatScreen {
  const { theme, client, timers, keys } = options;
  const transcript = new TranscriptView(client.feed.transcript, { theme, mode: options.displayMode, dense: options.dense, copy: options.onCopy, openSession: options.onOpenSession }, {
    query: () => options.search.findQuery(),
    lines: () => [scroll.scrollTop, options.search.findFrom ?? scroll.scrollTop],
    shown: () => ({ from: scroll.scrollTop, to: scroll.scrollTop + scroll.viewportHeight }),
    moved([top, from]) {
      options.search.findFrom = from;
      if (!scroll.isFollowingEnd) scroll.returnTo({ ready: () => true, line: () => top, done: () => {} });
    },
  });
  // Always the thin thumb: pi-tui passes a thick one under the pointer, which the other bars do not have.
  const scroll: ReturningScroll = new ReturningScroll(transcript, { follow: "end", primary: true, scrollbar: "auto", scrollbarTrackStyle: () => " ", scrollbarThumbStyle: () => theme.accent(THUMB) }, () => {
    const chatId = client.feed.model.session.currentChatId;
    if (chatId !== "" && client.lastSeen.remembered(chatId) !== undefined) options.requestRender();
  });
  let agentRows: readonly ListRow[] = [];
  const agentsVisible = (): boolean => options.listDocked() && options.agentsShown();
  const agentsFolded = (): boolean => options.listDocked() && options.folded().has("agents");
  const chatsFolded = (): boolean => options.listDocked() && options.folded().has("chats");
  /** As many lines as it has rows, and at most half of the column. */
  const agentsHeight = (): number => {
    const column = options.listHeight();
    const automatic = Math.min(Math.max(1, agentRows.length) + 1, Math.floor(column / 2));
    return clamp(options.sizes().agentsHeight ?? automatic, MIN_PANE_HEIGHT, column - 1 - MIN_PANE_HEIGHT);
  };
  /** A folded pane is its heading line; the other pane takes the free height. */
  const agentsPaneHeight = (): number => {
    if (agentsFolded()) return 1;
    if (chatsFolded()) return Math.max(1, options.listHeight() - 1);
    return agentsHeight();
  };
  const borderShown = (): boolean => agentsVisible() && !agentsFolded() && !chatsFolded();
  const listPaneHeight = (): number => {
    if (chatsFolded()) return 1;
    const used = agentsVisible() ? agentsPaneHeight() + (borderShown() ? 1 : 0) : 0;
    return options.listHeight() - used;
  };
  const chatListLabel = (): string => `Chats (${keys.name("find")}: find)`;
  const list = new ListView({
    theme, title: () => options.listDocked() ? "" : chatListLabel(),
    heading: {
      label: chatListLabel, folded: chatsFolded, onToggle: () => options.onToggleFold("chats"),
      shown: () => options.listDocked(),
    },
    empty: SHARED_TERMS.emptyStates.noChatsInProject, scrollbars: options.scrollbars, dense: options.dense,
    height: listPaneHeight, onOpen: open,
    onToggle: id => {
      const row = targetOf(id);
      if (row?.kind === "group") options.onNewChat(row.projectId);
    },
    onMenu: (id, at) => options.onChatMenu(id, rowTarget(id), at),
  });
  const columnWidth = (): number => clamp(options.sizes().columnWidth ?? LIST_WIDTH, MIN_LIST_WIDTH, options.columns() - DIVIDER_WIDTH - MIN_CHAT_WIDTH - (sidebarDocked() ? sidebarWidth() + DIVIDER_WIDTH : 0));
  let sidebarContent: ChatSidebar | undefined;
  const sidebar = new SidebarView({
    theme, content: () => sidebarContent, height: options.sidebarHeight, scrollbars: options.scrollbars,
    folded: options.folded, onToggleFold: options.onToggleFold, onAction: options.onSidebar,
  });
  const sidebarDocked = (): boolean => sidebarContent !== undefined && options.sidebarFits() && (options.sidebarWanted() ?? sidebarIsBusy(sidebarContent));
  const sidebarWidth = (): number => clamp(options.sizes().sidebarWidth ?? SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH, options.columns() - MIN_LIST_WIDTH - 2 * DIVIDER_WIDTH - MIN_CHAT_WIDTH);
  const agents = new ListView({
    theme, title: "",
    heading: {
      label: () => "Agents (type to filter)", folded: agentsFolded, onToggle: () => options.onToggleFold("agents"),
      shown: agentsVisible,
    },
    filter: "tree", empty: SHARED_TERMS.emptyStates.noAgents, height: agentsPaneHeight, scrollbars: options.scrollbars, dense: options.dense, onOpen: options.onAgentRow, onMenu: options.onAgentMenu,
  });
  let shownChat: string | undefined;
  /** Where the user was reading, per chat; absent: at the newest text. */
  const places = new Map<string, TranscriptAnchor>();
  let expiry: unknown;

  /** Before the title; a narrow column keeps that room for the title. */
  const namesAgents = (): boolean => !options.listDocked() || columnWidth() >= AGENT_NAME_COLUMNS;
  const startsBlock = (id: string): boolean => {
    const target = rowTarget(id);
    return target.kind === "group" || (target.kind === "own" ? target.childId : target.target.childId) === undefined;
  };

  /** `find`: outside its group a row always names its folder. */
  function row(card: CardSummary, find = false): ListRow {
    const folder = cardFolderLabel(card, find ? undefined : client.project.canonicalDir);
    const before = find || namesAgents();
    const facts = [card.pinned === true ? "Pinned" : "", before ? "" : cleanLine(card.agentDisplayName), cleanLine(folder ?? "")];
    return {
      id: card.chatId,
      label: `${card.unread ? "* " : ""}${chatLabel(before ? card.agentDisplayName : "", card.title, theme)}`,
      detail: facts.filter(fact => fact !== "").join(", "),
      mark: stateMark(card.primary, theme),
    };
  }

  /** The subagents of a chat that the server lists as visible. */
  function childRows(card: CardSummary): ListRow[] {
    return (card.children ?? []).filter(child => !child.hidden).map(child => {
      const label = `${"  ".repeat(Math.min(child.depth, 4))}${child.unread ? "* " : ""}${cleanLine(child.title)}`;
      const word = child.needsInput ? SHARED_TERMS.needsInput : cleanLine(child.stateLabel ?? "");
      return {
        id: rowId(card.chatId, child.childId), label,
        ...(word === "" ? {} : { mark: child.needsInput ? theme.warning(word) : child.errorTag ? theme.error(word) : theme.dim(word) }),
      };
    });
  }

  const ownRows = (find = false): ListRow[] => client.cards().flatMap(card => [row(card, find), ...childRows(card)]);

  /** The open project alone needs no header. */
  function listRows(): ListRow[] {
    const model = options.groups();
    if (!model.showHeaders) return spaced(ownRows(), startsBlock);
    return spaced(model.groups.flatMap(group => [
      headerRow(group, model, theme),
      ...(group.collapsed ? [] : indented(group.open ? ownRows() : otherRows(group, theme, false, namesAgents()))),
    ]), startsBlock);
  }

  function find(query: string): readonly ListRow[] {
    const others = options.groups().groups.filter(group => !group.open);
    if (query.trim() === "") return [...ownRows(true), ...others.flatMap(group => otherRows(group, theme, true))];
    const own = searchOverview(client.cards(), query).map(hit => hit.kind === "root" ? row(hit.card, true) : {
      id: rowId(hit.card.chatId, hit.row.childId),
      label: cleanLine(hit.row.title),
      detail: `Subagent of ${cleanLine(hit.card.title)}: ${cleanLine(hit.ancestryLabel)}`,
    });
    const { groups } = client.projects();
    return [...own, ...searchOtherProjects(otherProjects(groups, client.project.projectId), query).map(hit => otherHitRow(hit, theme))];
  }

  function rowTarget(id: string): ChatRowTarget {
    const elsewhere = targetOf(id);
    if (elsewhere !== undefined) return elsewhere;
    const [chatId = "", childId] = id.split(SEPARATOR);
    return { kind: "own", chatId, ...(childId === undefined ? {} : { childId }) };
  }

  function open(id: string): void {
    const target = rowTarget(id);
    if (target.kind === "other") return options.onOpenOther(target.target);
    if (target.kind === "group") {
      const group = options.groups().groups.find(candidate => candidate.projectId === target.projectId);
      return options.onCollapse(target.projectId, group?.collapsed !== true);
    }
    const { chatId, childId } = target;
    if (childId === undefined) return options.onOpen(chatId);
    const group = client.cards().find(card => card.chatId === chatId)?.children?.find(child => child.childId === childId);
    if (group?.idleGroup !== undefined) { client.projectCommand({ command: "overview/toggle-idle-group", chatId, childId }); return; }
    options.onOpen(chatId, childId);
  }

  /** Where the user is: the project, its directory and its branch. */
  function projectLine(): string {
    const { projectId, canonicalDir } = client.project;
    const name = client.agentProjects.saved().find(saved => saved.projectId === projectId)?.name ?? basename(canonicalDir);
    const branch = client.branch();
    return `${theme.bold(cleanLine(name))} ${theme.accent("▾")}  ${branch === undefined ? "" : `${theme.accent(cleanLine(gitLine(branch, client.git.status())))}  `}${theme.dim(cleanLine(canonicalDir))}`;
  }

  function title(): string[] {
    const header = client.feed.header();
    const child = client.feed.child();
    if (child !== undefined) {
      const usage = child.usage === null ? "" : contextText(child.usage);
      const facts = ["Esc: back to the chat", child.cancelPending ? COMMAND_COPY["child.stop"].progress : "", usage, child.costLine ?? "", child.pinnedNotice].filter(fact => fact !== "");
      const more = [child.recovery, child.historicalBanner, ...(child.gapLines ?? [])].filter((line): line is string => line !== undefined);
      return [theme.bold(cleanLine(child.designation)), theme.dim(facts.map(cleanLine).join(" | ")), ...more.map(line => theme.warning(cleanLine(line)))];
    }
    if (header === null) return [theme.bold(cleanLine(client.project.canonicalDir))];
    const facts = [header.stateWord, header.backgroundText, header.agent, header.directoryLabel]
      .filter((fact): fact is string => fact !== undefined && fact !== "").map(cleanLine);
    const usage = client.feed.model.session.currentUsage;
    if (usage !== null && contextText(usage) !== "") facts.push(cleanLine(contextText(usage)));
    // The state goes first: a long title must not push it out of sight.
    return [`${theme.bold(cleanLine(header.title))}`, theme.dim(facts.join(" | "))];
  }

  function notices(): string[] {
    const { session } = client.feed.model;
    if (!hasTranscript()) return [];
    return [
      ...(session.loadOverlay.up ? [theme.warning(`${cleanLine(session.loadOverlay.label) || "Loading"} (Esc: cancel)`)] : []),
      ...(client.uncertain() > 0 ? [theme.warning(messageText("delivery.uncertain", { count: client.uncertain() }))] : []),
    ];
  }

  /** What waits to be sent, next to the box it was written in. */
  function queue(): QueueLines {
    const { compose: { queuedPrompts }, session } = client.feed.model;
    const { items, limit } = queuedPrompts;
    if ((items.length === 0 && limit === undefined) || client.feed.surface() !== "chat") return { lines: [], more: false };
    // The sidebar lists those that wait while its Queued section is expanded;
    // only the ones on their way are left.
    const beside = sidebarDocked() && sidebarContent?.queue !== undefined && !options.folded().has("queue");
    const { total, shown, more } = queueSummary(beside ? { count: 0, items: items.filter(queuedOnItsWay) } : queuedPrompts, QUEUE_LINES);
    const line = (text: string): QueueLine => ({ text, actions: [] });
    const lines = [
      ...(limit === undefined ? [] : [line(theme.warning(`${cleanLine(usageLimitText(limit, Date.now()))} (${keys.name("menu")}: continue later)`))]),
      ...(total === "" ? [] : [{ text: theme.dim(total), actions: queueActions(queuedPrompts) }]),
      ...shown.map(item => {
        const state = queuedStateText(item, Date.now());
        const missing = item.missingAttachments === undefined ? "" : ` (${missingAttachmentsText(item.missingAttachments)})`;
        const text = `  ${state === "" ? "" : `[${state}] `}${cleanLine(queuedText(item))}${missing}`;
        return { text: item.held === undefined ? theme.dim(text) : theme.warning(text), actions: queueRowActions(item, session) };
      }),
      ...(more > 0 ? [line(theme.dim(`  and ${more} more`))] : []),
    ];
    return { lines, more: more > 0 };
  }

  /** The answers given so far, below the row each belongs to. */
  function answers(): ReadonlyMap<string, readonly string[]> {
    const { permissionSettled, settledElicitations } = client.feed.model.interactions;
    const notes = new Map<string, string[]>();
    const items = client.feed.transcript.items();
    const add = (after: string | null | undefined, note: string): void => {
      const id = after ?? (after === null ? items[0]?.id : items[items.length - 1]?.id);
      if (id !== undefined) notes.set(id, [...(notes.get(id) ?? []), note]);
    };
    for (const card of permissionSettled) {
      const { outcome, text } = permissionReceipt(card);
      const source = cleanLine(autoApprovalText(card));
      add(card.afterItemId, `${outcome === "allowed" ? theme.success("✓") : theme.error("✗")} ${cleanLine(text)}${source === "" ? "" : theme.dim(` (${source})`)}`);
    }
    for (const card of settledElicitations) {
      add(card.afterItemId, `${card.outcome === "accept" ? theme.success("✓") : theme.error("✗")} ${elicitationOutcome(card)} · ${cleanLine(card.message)}`);
    }
    return notes;
  }

  function placeholder(): string[] {
    if (client.starting()) return ["", SHARED_TERMS.emptyStates.startChat.progress];
    if (client.feed.surface() === "setup") return client.feed.prompts.consent === undefined ? ["", "This page is not available in the terminal client. Use the web app."] : [];
    const text = client.emptyText() ?? client.overview()?.emptyBody;
    if (client.cards().length > 0) return ["", ...(text === undefined ? [] : [cleanLine(text)]), SHARED_TERMS.emptyStates.chooseChatInList({ chatsKey: keys.name("chats"), newChatKey: keys.name("newChat") })];
    return ["", ...(client.emptyText() === undefined ? [] : [cleanLine(client.emptyText()!)]), client.overview() === undefined ? "Loading…" : SHARED_TERMS.emptyStates.noChatsPressKey({ newChatKey: keys.name("newChat") })];
  }

  function messageLine(): string[] {
    const entries = client.messages();
    const chatId = client.feed.model.session.currentChatId;
    const message = selectLine(entries, Date.now(), { projectId: client.project.projectId, ...(chatId === "" ? {} : { chatId }) });
    if (message === undefined) {
      const { waitingElsewhere: count, current } = options.groups();
      return count === 0 || !current ? [] : [theme.warning(`${count} waiting in other projects`)];
    }
    if (message.lifetime === "transient" && expiry === undefined) {
      expiry = timers.schedule(Math.max(0, message.createdAt + TRANSIENT_MS - Date.now()) + 1, () => {
        expiry = undefined;
        options.requestRender();
      });
    }
    const total = counts(entries);
    const more = total.error + total.warning + total.info - 1;
    const label = message.severity === "error" ? theme.error("Error: ") : message.severity === "warning" ? theme.warning("Warning: ") : "";
    return [`${label}${cleanLine(message.text)}${more > 0 ? theme.dim(` (+${more} more)`) : ""}`];
  }

  let receipts: readonly TurnReceipt[] = [];
  let receiptsKey = "";
  /** The line after each finished turn; a streamed word changes none. */
  function turnLines(change: TranscriptChange): readonly TurnReceipt[] {
    const { session } = client.feed.model;
    // A history that still loads would be read again for each of its rows.
    if (client.feed.surface() !== "chat" || session.loadOverlay.up) { receiptsKey = ""; return []; }
    const running = session.turnPhase !== "idle";
    const key = [session.currentChatId, running].join(SEPARATOR);
    const touched = change.kind === "reset" || (change.kind !== "none" && changesReceipts(client.feed.transcript.get(change.id), running));
    if (touched || key !== receiptsKey) receipts = turnReceipts(client.feed.transcript.items(), { running });
    receiptsKey = key;
    return receipts;
  }

  let counted: { key: string; about: string } | undefined;
  /** Counted again when rows, questions or the turn change, not for each streamed word. */
  function unreadAbout(change: TranscriptChange): string {
    const row = client.unreadRow();
    if (row === undefined) { counted = undefined; return ""; }
    const items = client.feed.transcript.items();
    const { session, interactions } = client.feed.model;
    const questions = interactions.pendingElicitations.length;
    const permissions = interactions.permissionPending.length;
    const key = [session.currentChatId, row, items.length, questions, permissions, session.turnPhase].join(SEPARATOR);
    const touched = change.kind === "reset" || change.kind === "append" || change.kind === "remove"
      || (change.kind === "patch" && changesAwaySummary(client.feed.transcript.get(change.id)));
    if (touched || counted?.key !== key) {
      const summary = awaySummary(items, row, { questions, permissions }, session.turnPhase !== "idle");
      counted = { key, about: awayText(summary) };
    }
    return counted.about;
  }

  /** The link the client's rule offers with this transcript's geometry. */
  function lastSeenLink(): LastSeenLink | undefined {
    if (client.feed.surface() !== "chat") return undefined;
    const chatId = client.feed.model.session.currentChatId;
    if (chatId === "") return undefined;
    return client.lastSeen.evaluate(chatId, {
      viewportHeight: scroll.viewportHeight,
      exists: id => transcript.hasRow(id),
      shownFrom: id => transcript.shownFrom(id),
      place: id => {
        const place = transcript.placeOf(id);
        if (place === undefined || place.height <= 0) return undefined;
        const top = place.top - scroll.scrollTop;
        return { top, bottom: top + place.height, includeMarker: place.markHeight > 0 };
      },
    });
  }

  function goToLastSeen(): boolean {
    const link = lastSeenLink();
    if (link === undefined) return false;
    const place = transcript.placeOf(link.targetId);
    if (place === undefined) return false;
    client.lastSeen.used(client.feed.model.session.currentChatId);
    scroll.scrollTo(place.top, { disableFollow: true });
    options.requestRender();
    return true;
  }

  function status(): string {
    if (options.leaving()) return `${theme.warning("Opening the project…")} | `;
    const state = client.connection();
    const overview = client.overview()?.counts;
    const word = CONNECTION_WORDS[state as keyof typeof CONNECTION_WORDS] ?? cleanLine(state);
    const facts = [
      state === "live" ? theme.success(word) : theme.warning(word),
      ...(overview?.needsInput ? [theme.warning(SHARED_TERMS.counts.needsInput({ count: overview.needsInput }))] : []),
      ...(overview?.working ? [`${overview.working} working`] : []),
      ...(scroll.isFollowingEnd ? [] : ["Scrolled (End: newest)"]),
    ];
    return `${facts.join(" | ")} | `;
  }

  const queueView = new QueueView({ theme, content: queue, onAction: run => options.onSidebar({ kind: "queue", run }) });
  const hasTranscript = (): boolean => client.feed.surface() === "chat" || client.feed.surface() === "child";
  const backLink: BackLinkView = new BackLinkView({
    theme,
    label: () => lastSeenLink()?.label,
    // With the line hidden the region needs two rows; once shown, one row for
    // the transcript keeps it from flickering at the boundary.
    room: shown => scroll.viewportHeight >= (shown ? 1 : 2),
    onActivate: () => { goToLastSeen(); },
  });
  const root = new VStack([
    { component: new ProjectLine(projectLine, options.onProjects), shrink: 0 },
    {
      component: new Columns(columnWidth, sidebarWidth, [
        {
          component: new VStack([
            { component: new FixedHeight(agents, agentsPaneHeight), shrink: 0, visible: agentsVisible },
            {
              component: new Border(
                width => [theme.border("─".repeat(width))],
                // The pane starts below the project line at the top edge of the screen.
                (event, done) => options.onResize({ agentsHeight: event === undefined ? undefined : event.screenY - PROJECT_LINE_HEIGHT }, done),
              ),
              shrink: 0, visible: borderShown,
            },
            { component: new FixedHeight(list, listPaneHeight), shrink: 0, visible: options.listDocked },
          ]),
          shrink: 0, visible: options.listDocked,
        },
        {
          component: new Border(
            () => Array.from({ length: Math.max(1, options.rows()) }, () => ` ${theme.border("│")} `),
            (event, done) => options.onResize({ columnWidth: event === undefined ? undefined : event.screenX - 1 }, done),
          ),
          basis: DIVIDER_WIDTH, shrink: 0, visible: options.listDocked,
        },
        {
          component: new VStack([
            { component: new TextBlock(title), shrink: 0 },
            { component: new TextBlock(notices), shrink: 0 },
            { component: scroll, basis: 0, grow: 1, minSize: 1, visible: hasTranscript },
            { component: new TextBlock(placeholder), basis: 0, grow: 1, visible: () => !hasTranscript() },
            { component: backLink, shrink: 0 },
            { component: options.panel, shrink: 0 },
            { component: queueView, shrink: 0 },
            { component: options.composer, shrink: 0, visible: () => client.feed.surface() === "chat" },
            { component: options.settings, shrink: 0, visible: () => client.feed.surface() === "chat" },
          ]),
          basis: 0, grow: 1,
        },
        {
          component: new Border(
            () => Array.from({ length: Math.max(1, options.rows()) }, () => ` ${theme.border("│")} `),
            (event, done) => options.onResize({ sidebarWidth: event === undefined ? undefined : options.columns() - event.screenX - 2 }, done),
          ),
          basis: DIVIDER_WIDTH, shrink: 0, visible: sidebarDocked,
        },
        { component: sidebar, shrink: 0, visible: sidebarDocked },
      ]),
      basis: 0, grow: 1, minSize: 1,
    },
    { component: new TextBlock(messageLine), shrink: 0 },
    { component: new StatusBar(status, keys.statusHints, theme, options.onHint), shrink: 0 },
  ]);

  return {
    root, list, agents, scroll, sidebar, queue: queueView, sidebarDocked, find, open,
    chatMenu: chatId => options.onChatMenu(chatId, rowTarget(chatId)),
    sidebarContent: () => sidebarContent,
    modesChanged: () => transcript.modesChanged(),
    densityChanged() {
      const place = hasTranscript() && !scroll.isFollowingEnd && !scroll.returning ? transcript.anchorAt(scroll.scrollTop) : undefined;
      transcript.invalidate();
      if (place !== undefined) scroll.returnTo({ ready: () => true, line: () => transcript.lineOf(place), done: () => { timers.schedule(0, options.requestRender); } });
    },
    toggleDetails: () => transcript.toggleDetails(),
    jump(step) {
      if (!hasTranscript()) return false;
      const line = transcript.stopFrom(scroll.scrollTop, step);
      if (line !== undefined) scroll.scrollTo(line);
      else if (step === 1) scroll.scrollToEnd();
      return line !== undefined;
    },
    backToLastSeen: () => lastSeenLink() !== undefined,
    goToLastSeen,
    goTo(id) {
      const lineNow = (): number | undefined => transcript.lineOf({ id, offset: 0 });
      const line = hasTranscript() ? lineNow() : undefined;
      if (line === undefined) return false;
      // An unfolded row has its place only after the next draw.
      if (transcript.reveal(id)) scroll.returnTo({ ready: () => true, line: lineNow, done: () => { timers.schedule(0, options.requestRender); } });
      else scroll.scrollTo(line, { disableFollow: true });
      return true;
    },
    update(change) {
      const { currentChatId } = client.feed.model.session;
      const shown = `${currentChatId}${SEPARATOR}${client.feed.model.session.childSelection?.childId ?? ""}`;
      const leaves = shown !== shownChat;
      // Its rows are still the ones on the screen until the change is applied.
      if (leaves && shownChat !== undefined && !transcript.empty && !scroll.returning) {
        const place = scroll.isFollowingEnd ? undefined : transcript.anchorAt(scroll.scrollTop);
        if (place === undefined) places.delete(shownChat); else places.set(shownChat, place);
      }
      transcript.apply(change);
      transcript.setNotes(answers());
      transcript.setReceipts(turnLines(change));
      const unreadPlace = !leaves && hasTranscript() && !scroll.isFollowingEnd && !scroll.returning
        ? transcript.anchorAt(scroll.scrollTop) : undefined;
      if (transcript.setUnread(client.unreadRow(), unreadAbout(change)) && unreadPlace !== undefined) {
        scroll.returnTo({ ready: () => true, line: () => transcript.lineOf(unreadPlace), done: () => { timers.schedule(0, options.requestRender); } });
      }
      if (leaves) {
        shownChat = shown;
        scroll.scrollToEnd();
        const place = places.get(shown);
        scroll.returnTo(place === undefined ? undefined : { ready: () => !transcript.empty, line: () => transcript.lineOf(place), done: () => { timers.schedule(0, options.requestRender); } });
      }
      scroll.setScrollbar(options.scrollbars() ? "always" : "auto");
      agentRows = options.agentRows();
      agents.setRows(agentRows);
      const { childSelection } = client.feed.model.session;
      const current = childSelection !== null ? rowId(childSelection.chatId, childSelection.childId) : currentChatId === "" ? undefined : currentChatId;
      list.setRows(listRows(), current);
      sidebarContent = chatSidebar(client.feed, client.cards().find(card => card.chatId === currentChatId), client.branch(), client.git.status());
    },
    dispose() {
      if (expiry !== undefined) timers.cancel(expiry);
      scroll.setScrollbar("hidden"); // ends its hide timer
    },
  };
}

const clamp = (value: number, least: number, most: number): number => Math.max(least, Math.min(value, most));

type Return = { ready(): boolean; line(): number | undefined; done(): void };

/** Goes back to a place as soon as the rows of the chat are laid out: before
 * that there is nothing to scroll in. */
class ReturningScroll extends ScrollView {
  private target: Return | undefined;
  private overflows = false;
  constructor(component: ConstructorParameters<typeof ScrollView>[0], options: ConstructorParameters<typeof ScrollView>[1], private readonly onLayout?: () => void) {
    super(component, options);
  }
  /** The column stays reserved, so the text never wraps anew for the bar. */
  override get isScrollbarVisible(): boolean { return this.overflows && super.isScrollbarVisible; }
  get returning(): boolean { return this.target !== undefined; }
  returnTo(target: Return | undefined): void { this.target = target; }

  override scrollToEnd(): void {
    this.target = undefined;
    super.scrollToEnd();
  }

  override updateLayout(contentHeight: number, viewportHeight: number, requestRender: () => void): void {
    const beforeViewport = this.viewportHeight;
    const beforeTop = this.scrollTop;
    this.overflows = contentHeight > viewportHeight;
    super.updateLayout(contentHeight, viewportHeight, requestRender);
    if (this.viewportHeight !== beforeViewport || this.scrollTop !== beforeTop) this.onLayout?.();
    if (this.target?.ready() !== true) return;
    const { target } = this;
    const line = target.line();
    this.target = undefined;
    if (line === undefined) return;
    this.scrollTo(line, { disableFollow: true });
    // The status line of this frame was drawn before the place was known.
    target.done();
  }
}

/** Columns whose first and last one have a width that is read on every draw. */
class Columns extends HStack {
  constructor(firstWidth: () => number, lastWidth: () => number, children: StackEntry[]) {
    super(children);
    Object.defineProperty(this.entries[0]!, "basis", { get: firstWidth });
    Object.defineProperty(this.entries[this.entries.length - 1]!, "basis", { get: lastWidth });
  }
}

/** A line between two panes. Dragging it reports where the pointer is; a double
 * click, reported without a position, gives the automatic size back. */
class Border implements Component {
  private moved = false;
  constructor(private readonly draw: (width: number) => string[], private readonly onDrag: (event: TuiMouseEvent | undefined, done: boolean) => void) {}
  invalidate(): void {}
  render(width: number): string[] { return this.draw(width); }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "wheel" || event.type === "move") return undefined;
    if (event.type === "press") {
      if (event.button !== "left") return undefined;
      this.moved = false;
      return { capture: true };
    }
    if (event.type === "drag") {
      this.moved = true;
      this.onDrag(event, false);
    } else if (event.type === "release" && this.moved) this.onDrag(event, true);
    else if (event.type === "click" && event.clickCount === 2) this.onDrag(undefined, true);
    return { handled: true, render: true };
  }
}

/** Fills up to `height` lines, so that what is below keeps its place. */
class FixedHeight implements Component {
  constructor(private readonly content: Component, private readonly height: () => number) {}
  invalidate(): void { this.content.invalidate(); }
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined { return this.content.handleMouse?.(event); }
  render(width: number): string[] {
    const lines = this.content.render(width);
    return [...lines, ...Array.from({ length: Math.max(0, this.height() - lines.length) }, () => "")];
  }
}

/** The last line: facts first, then the keys, which can also be clicked. */
/** The first line of the screen; a click anywhere on it offers the projects. */
class ProjectLine implements Component {
  constructor(private readonly text: () => string, private readonly onOpen: () => void) {}
  invalidate(): void {}
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const click = clickOf(event);
    if (click === undefined) return undefined;
    if (click === "click") this.onOpen();
    return { handled: true };
  }
  render(width: number): string[] { return [truncateToWidth(this.text(), width)]; }
}

class StatusBar implements Component {
  private targets: { from: number; to: number; action: KeyAction }[] = [];
  constructor(private readonly facts: () => string, private readonly hints: Keymap["statusHints"], private readonly theme: Theme, private readonly onHint: (action: KeyAction) => void) {}
  invalidate(): void {}

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const click = clickOf(event);
    if (click === undefined) return undefined;
    if (click === "claim") return { handled: true };
    const target = this.targets.find(({ from, to }) => event.x >= from && event.x < to);
    if (target !== undefined) this.onHint(target.action);
    return { handled: true };
  }

  render(width: number): string[] {
    let line = this.facts();
    let at = visibleWidth(line);
    this.targets = [];
    for (const { action, text } of this.hints()) {
      this.targets.push({ from: at, to: Math.min(at + text.length, width), action });
      line += this.theme.dim(`${text}  `);
      at += text.length + 2;
    }
    return [truncateToWidth(line, width)];
  }
}
