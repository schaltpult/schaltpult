// The menu of the displayed chat: everything that is used now and then and
// would otherwise need its own key.

import { anyUnread } from "../agentOverview/cardActions.js";
import type { EmitChatCommand } from "../wire/clientCommands.js";
import { visibleWidth } from "@earendil-works/pi-tui";
import { isLivePhase } from "../client/chatModel.js";
import { buildOptionsPanel, findCategoryOption, takesFavorites } from "../presentation/sessionOptions.js";
import { queuedBadgeLabel } from "../presentation/queueText.js";
import { COMMAND_COPY, SHARED_TERMS, withEllipsis } from "../presentation/commandCopy.js";
import { continueLabel, USAGE_LIMIT_COPY, usageLimitText } from "../presentation/usageLimit.js";
import { SEND_LATER_COPY } from "../presentation/sendLater.js";
import { displayedChatActions } from "../presentation/chatActionCopy.js";
import { FORK_COPY, REWIND_COPY } from "../presentation/rowActionCopy.js";
import { WEB_RESET_COPY } from "../presentation/standaloneResetCopy.js";
import { getOwnValue } from "../storage/dictionary.js";
import { isResetPhrase } from "../wire/resetPhrase.js";
import { MODE_LABEL, MODE_SUBJECT } from "../presentation/displayModeCopy.js";
import { DISPLAY_MODE_KINDS, MODE_CYCLE, type DisplayModeKind, type VisibilityMode } from "../wire/visibilityMode.js";
import { gitCounts } from "../presentation/uncommittedChanges.js";
import { reviewSummary } from "../presentation/changeReview.js";
import { changesPage, chatReview, uncommittedPage, type ChangesSource } from "./changesPage.js";
import { permissionRulesPage } from "./permissionRulesPage.js";
import { serverSettingsPage } from "./serverSettingsPage.js";
import { signedInDevicesPage } from "./signedInDevicesPage.js";
import type { SignedInDevicesAnswer } from "../client/signedInDevices.js";
import { agentDefinitionsPage } from "./agentDefinitions.js";
import { savedPromptsPage } from "./savedPromptsPage.js";
import { SAVED_PROMPTS_COPY } from "../presentation/savedPromptsView.js";
import { WORKTREES_COPY } from "../presentation/worktrees.js";
import { worktreesPage } from "./worktreesPage.js";
import { continueWithPage } from "./continueWithPage.js";
import { CONTINUE_WITH_COPY } from "../presentation/continueWith.js";
import { CONTEXT_NOTICE_COPY } from "../presentation/contextNotice.js";
import { QUOTE_COPY, quoted } from "../presentation/messageParts.js";
import type { ChatMemory } from "../presentation/chatMemory.js";
import { copyPage, quotePage } from "./copyPage.js";
import { browserDialog, type BrowserLink } from "./browserPage.js";
import { historyPage } from "./agentRows.js";
import type { TuiClient } from "./client.js";
import type { KeptText } from "./keptText.js";
import { cleanLine, cleanText } from "./sanitize.js";
import type { KeyChanges, Keymap } from "./keymap.js";
import { KEYS_TITLE, keysPage } from "./keysPage.js";
import type { Setting } from "./views/settingsLine.js";
import type { Theme } from "./theme.js";
import type { ViewSettings } from "./viewSettings.js";
import { chatMarkdown, hasMessages, markdownFileName, SAVE_MARKDOWN_COPY } from "../presentation/chatMarkdown.js";
import { OWN_PROMPTS_COPY } from "../presentation/ownPrompts.js";
import { PROMPT_SEARCH_COPY } from "../presentation/promptSearch.js";
import { THEMES, type ThemeId } from "../presentation/themes.js";
import { createQueuePages } from "./queuePages.js";
import { choice, createQuestions, words } from "./questions.js";
import type { PromptModel } from "./views/promptPanel.js";

export const THEME_REFUSED = "This terminal did not change its background, so its own colours stay.";

/** A question in a window of its own, built again on every draw. */
export type Dialog = () => PromptModel;

export type MenuEntry = {
  /** With `stays`: without a filter, select this entry after `run`. */
  readonly thenSelect?: string;
  readonly id: string;
  readonly label: string;
  /** Extra words the filter finds without showing them. */
  readonly keywords?: string;
  readonly detail?: string;
  readonly mark?: string;
  /** Another page, a question, or an action that closes the menu. */
  open?(): MenuPage;
  ask?(): Dialog;
  run?(): void;
  /** The action changes this page, which stays open. */
  readonly stays?: boolean;
  /** The mark is a switch of its own. */
  toggle?(): void;
  /** What a right click on the entry offers. */
  menu?(): MenuPage;
  /** For the filter of the Agents pane; see `ListRow`. */
  readonly level?: number;
  readonly unlisted?: boolean;
};

export type ScreenPlace = { readonly x: number; readonly y: number };

export type MenuPage = {
  readonly title: string;
  readonly empty?: string | (() => string);
  /** More keys, for the top line of the window. */
  readonly keys?: string;
  /** A sentence below the title. */
  note?(): string;
  /** Below the first line, where the project is named. */
  readonly dropDown?: boolean;
  /** Beside the pointer, for a context menu. */
  readonly at?: ScreenPlace;
  /** Read on every change, so an open page never offers what is gone. */
  entries(): readonly MenuEntry[];
  /** With the entries that are folded away, which the filter finds, too. */
  all?(): readonly MenuEntry[];
  /** The entry in effect now. */
  current?(): string | undefined;
  /** A root page shown in two panes: the left selects a group, the right shows its entries. */
  panes?(): readonly MenuPane[] | undefined;
};

type MenuPane = {
  readonly id: string;
  readonly label: string;
  mark(): string | undefined;
  entries(): readonly MenuEntry[];
};

/** What the menu needs from the application around the client. */
export type MenuHost = {
  /** Close the open question or menu. */
  close(): void;
  /** Go back from the open question to the menu page it came from. */
  back(): void;
  attachPath(path: string): void;
  attachClipboard(): void;
  viewFile(path: string): void;
  /** What this client remembers about the displayed project's chats. */
  memory(): ChatMemory;
  /** The text of the message box. */
  message(): string;
  /** Add to the end of the message; false when the box cannot take it. */
  append(part: string): boolean;
  /** Send a command of the agent; false when a message is in the box. */
  runCommand(name: string): boolean;
  /** Let the server send the message in the box at `at`. */
  sendLater(at: number): void;
  /** Offer the agents for a new chat. */
  newChat(): void;
  /** What changed in one file. */
  viewChanges(path: string, source: ChangesSource): void;
  copy(text: string): void;
  tell(text: string): void;
  displayMode(kind: DisplayModeKind): VisibilityMode;
  setDisplayMode(kind: DisplayModeKind, mode: VisibilityMode): void;
  keptTexts(): readonly KeptText[];
  removeKeptText(id: string): void;
  /** Put a text into the message box; false when there is none to take it. */
  insert(text: string): boolean;
  readonly keys: Keymap;
  searchPrompts(): void;
  /** Absent where no editor can be started. */
  writeInEditor?(): void;
  /** Change a text in the user's editor; absent like the one above. */
  editText?(text: string, done: (text: string) => void): void;
  jump(step: 1 | -1): void;
  /** Whether the current chat offers the back-to-last-seen link. */
  backToLastSeen(): boolean;
  goToLastSeen(): void;
  /** Open the search box over the transcript. */
  findInChat(): void;
  /** Show or hide the context use, plan, running work and queued messages. */
  sidebar(): void;
  /** The list of the user's own messages in this chat. */
  ownMessages(): void;
  /** Write a new file of this computer; the reason when that is not possible. */
  saveNew(path: string, text: string): Promise<string | undefined>;
  /** Where a file with this name would go. */
  newFilePath(name: string): string;
  /** This client's own choices. */
  view(): ViewSettings;
  /** Chats and subagents that wait, in all projects. */
  waiting(): number;
  /** A new chat with this agent, in the open project or in another. */
  startChat(agentKey: string, projectId?: string): void;
  nextInput(): void;
  browserLink(): BrowserLink;
  /** Who is signed in to the server, or sign one out. */
  signedInDevices(signOutId?: string): Promise<SignedInDevicesAnswer | undefined>;
  /** Quit without stopping the server this client started. */
  keepServer?(): void;
  /** Stop a server of this computer that others may use too, and quit. */
  stopServer?(): void;
  setView(change: Partial<ViewSettings>): void;
  /** The terminal kept its own background, so the chosen theme is not used. */
  themeRefused(): boolean;
  /** Open the file with the user's keys and colours; absent without one. */
  editSettings?(): void;
  /** Save new keys and use them; throws a sentence when that is not possible. */
  changeKeys?(changes: KeyChanges): void;
};

type SearchLeaf = {
  readonly key: readonly string[];
  readonly path: readonly string[];
  readonly entry: MenuEntry;
};

type MenuGroup = {
  readonly id: string;
  readonly label: string;
  mark(): string | undefined;
  entries(): readonly MenuEntry[];
  /** Entries of chooser pages opened here, which the root filter also finds. */
  deeper?(): readonly SearchLeaf[];
};

const GROUP_LABEL = {
  chat: SHARED_TERMS.thisChat,
  write: "Write & read",
  project: "Project",
  display: "Display",
  server: "Server & agent setup",
} as const;

/** A row of another page as the root filter offers it: its path shows where it lives. */
function searchEntry({ key, path, entry }: SearchLeaf): MenuEntry {
  const { id, label, thenSelect: _thenSelect, level: _level, unlisted: _unlisted, ...rest } = entry;
  return {
    ...rest,
    id: ["search", ...key, id].join("\u001f"),
    label: [...path, label].join(" › "),
  };
}

/** "Review changes" of the displayed chat. */
const chatChanges = (client: TuiClient, theme: Theme, host: MenuHost, page = changesPage): MenuPage => page(client, theme, {
  notes: () => host.memory().reviewNotes(client.feed.model.session.currentChatId), view: host.viewChanges, add: host.append, tell: host.tell,
});

/** "Uncommitted changes" of its project. */
export const uncommittedMenu = (client: TuiClient, theme: Theme, host: MenuHost): MenuPage => chatChanges(client, theme, host, uncommittedPage);

/** One value of a session option, cleaned and without styling. */
type OptionValueRow = {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly value: string;
  readonly current: boolean;
  readonly favorite: boolean;
  select(): void;
  readonly toggle?: () => void;
};

/** One session option with its values, as the menu, the settings page and the
 * filter see it. */
type OptionRow = {
  readonly id: string;
  readonly name: string;
  readonly value: string;
  readonly changing: boolean;
  readonly starred: boolean;
  readonly currentValue: string | undefined;
  readonly values: readonly OptionValueRow[];
  readonly flip?: () => void;
};

function pickOption(client: TuiClient, id: string, value: string): void {
  if (client.command("chat/option-select", { configId: id, value })) client.feed.model.session.pendingPicks[id] = value;
}

/** As in the web app, only models can be favourites; they come first. */
function optionRow(client: TuiClient, picker: { id: string; name: string; currentValue: string; currentLabel: string; toggle?: true; values: readonly { value: string; label: string; description?: string; group?: string }[] }, category: Parameters<typeof takesFavorites>[0]): OptionRow {
  const { feed } = client;
  const id = picker.id;
  const starred = takesFavorites(category, picker);
  const favorites = (): readonly string[] => starred ? getOwnValue(feed.favorites(), id) ?? [] : [];
  const currentOf = (value: string): boolean => value === (feed.model.session.pendingPicks[id] ?? picker.currentValue);
  const pending = feed.model.session.pendingPicks[id];
  const shown = pending === undefined ? picker.currentLabel : picker.values.find(value => value.value === pending)?.label ?? pending;
  const chosen = new Set(favorites());
  const ordered = starred
    ? [...picker.values.filter(value => chosen.has(value.value)), ...picker.values.filter(value => !chosen.has(value.value))]
    : picker.values;
  return {
    id,
    name: cleanLine(picker.name),
    value: cleanLine(shown),
    changing: pending !== undefined,
    starred,
    currentValue: picker.currentValue,
    values: ordered.map(value => ({
      id: value.value,
      label: `${value.group === undefined ? "" : `${cleanLine(value.group)}: `}${cleanLine(value.label)}`,
      ...(value.description === undefined ? {} : { detail: cleanLine(value.description) }),
      value: value.value,
      current: currentOf(value.value),
      favorite: chosen.has(value.value),
      select: () => { if (!currentOf(value.value)) pickOption(client, id, value.value); },
      ...(starred ? {
        toggle: () => client.command("chat/option-favorite", { configId: id, value: value.value, favorite: !favorites().includes(value.value) }),
      } : {}),
    })),
    // An on/off option needs no list of values.
    ...(picker.toggle === true ? { flip: () => pickOption(client, id, String((pending ?? picker.currentValue) !== "true")) } : {}),
  };
}

/** Every option of the displayed chat with the value in effect or on its way. */
function optionRows(client: TuiClient): readonly OptionRow[] {
  return buildOptionsPanel(client.feed.model.session.sessionOptions).blocks.flatMap(block =>
    block.pickers.map(picker => optionRow(client, picker, block.category)));
}

function optionValueEntry(theme: Theme, row: OptionValueRow): MenuEntry {
  return {
    id: row.id,
    ...(row.toggle === undefined ? {} : { mark: row.favorite ? theme.warning("★") : "☆", toggle: row.toggle }),
    label: row.label,
    ...(row.detail === undefined ? {} : { detail: row.detail }),
    run: row.select,
  };
}

/** The values of one session option, such as the models. */
function optionPage(client: TuiClient, theme: Theme, id: string, title: string): MenuPage {
  const first = optionRows(client).find(row => row.id === id);
  const starred = first?.starred === true;
  const row = (): OptionRow | undefined => optionRows(client).find(entry => entry.id === id);
  return {
    title,
    ...(starred ? { keys: "Letters: filter  Ctrl+F or ☆: favourite" } : {}),
    empty: SHARED_TERMS.emptyStates.panelEmpty.noOptionByAgent,
    current: () => row()?.currentValue,
    entries: () => (row()?.values ?? []).map(value => optionValueEntry(theme, value)),
  };
}

/** The options of the displayed chat with the value in effect or on its way. */
export function sessionSettings(client: TuiClient): readonly (Setting & { flip?(): void })[] {
  return optionRows(client).map(row => ({
    id: row.id, name: row.name, value: row.value, changing: row.changing,
    ...(row.flip === undefined ? {} : { flip: row.flip }),
  }));
}

/** All options on one page. The values of an option unfold below it, one option
 * at a time, and fold away after a choice. */
export function settingsPage(client: TuiClient, theme: Theme): MenuPage {
  let unfolded: string | undefined;
  const rows = (shows: (id: string) => boolean): MenuEntry[] => {
    const options = optionRows(client);
    const nameWidth = Math.max(0, ...options.map(({ name }) => visibleWidth(name)));
    return options.flatMap((row): MenuEntry[] => {
      const self = `option:${row.id}`;
      const label = `${row.name}${" ".repeat(nameWidth - visibleWidth(row.name) + 3)}${row.value}`;
      const mark = row.changing ? theme.dim(" (changing)") : "";
      if (row.flip !== undefined) return [{ id: self, level: 0, stays: true, thenSelect: self, label: `${label}${mark}`, run: row.flip }];
      return [{
        id: self, level: 0, stays: true, thenSelect: self,
        label: `${label} ${unfolded === row.id ? "▴" : "▾"}${mark}`,
        run: () => { unfolded = unfolded === row.id ? undefined : row.id; },
      }, ...(shows(row.id) ? row.values.map((value): MenuEntry => ({
        ...optionValueEntry(theme, value),
        id: `${self}:${value.id}`, level: 1, stays: true, thenSelect: self,
        label: `  ${value.current ? "●" : "○"} ${value.label}${value.detail === undefined ? "" : theme.dim(`  ${value.detail}`)}`,
        run: () => { value.select(); unfolded = undefined; },
      })) : [])];
    });
  };
  return {
    title: COMMAND_COPY["panel.sessionOptions"].label,
    keys: "Letters: filter  Ctrl+F or ☆: favourite",
    empty: SHARED_TERMS.emptyStates.panelEmpty.noOptionsNamed,
    entries: () => rows(id => id === unfolded),
    all: () => rows(() => true),
  };
}

/** The values of one option; undefined when the agent no longer offers it. */
export function settingPage(client: TuiClient, theme: Theme, id: string): MenuPage | undefined {
  const setting = optionRows(client).find(row => row.id === id);
  return setting === undefined ? undefined : optionPage(client, theme, id, setting.name);
}

/** The models of the displayed chat; undefined while the agent named none. */
export function modelPage(client: TuiClient, theme: Theme): MenuPage | undefined {
  const options = client.feed.model.session.sessionOptions;
  const option = options?.source === "configOptions" ? findCategoryOption(options.options, "model") : undefined;
  return option === undefined ? undefined : optionPage(client, theme, option.id, cleanLine(option.name));
}

export function chatMenu(client: TuiClient, theme: Theme, host: MenuHost): MenuPage {
  const { feed } = client;
  const command: EmitChatCommand<() => boolean> = (name, ...fields) => () => client.command(name, ...fields);

  // --- Questions -------------------------------------------------------------

  const { answer, askFor, askTitle } = createQuestions(theme, host.close);
  const { queuePage, askWhen } = createQueuePages(client, theme, host);

  function reset(): Dialog {
    const paragraphs = WEB_RESET_COPY.body.split("\n").filter(line => line !== "");
    let typed = "";
    let problem: string | undefined;
    return () => ({
      key: "reset", title: WEB_RESET_COPY.title,
      rows: [
        ...paragraphs.map(words),
        words("Unsent texts this client kept on this computer are removed too."),
        ...(problem === undefined ? [] : [words(theme.error(cleanLine(problem)))]),
        { kind: "input", id: "phrase", value: "", set: next => { typed = next; } },
        answer("Cancel"),
        choice(COMMAND_COPY["panel.resetSettings"].label, () => {
          if (!isResetPhrase(typed)) { problem = "This is not the phrase. Nothing was reset."; return; }
          if (!client.reset(typed)) { problem = "Not connected to the server. Nothing was reset."; return; }
          host.close();
        }),
      ],
    });
  }

  // --- Forking and going back ------------------------------------------------

  function rowsPage(): MenuPage {
    return {
      title: COMMAND_COPY["chat.forkAtMessage"].label,
      empty: SHARED_TERMS.emptyStates.panelEmpty.noOfferForMessage,
      entries: () => feed.transcript.items().flatMap((item): MenuEntry[] => {
        if (item.type !== "user" && item.type !== "agent") return [];
        const about = cleanLine(item.text).slice(0, 200) || "(no text)";
        const who = item.type === "user" ? "You" : "Agent";
        const fork = item.forkAction;
        return [
          ...(fork === undefined ? [] : [{ id: `fork:${item.id}`, label: FORK_COPY[fork].label, detail: `${who}: ${about}`, run: command("chat/fork", { rowId: item.id }) }]),
          ...(item.type === "user" && item.rewind === "offered" ? [{
            id: `rewind:${item.id}`, label: withEllipsis(REWIND_COPY.label), detail: `${who}: ${about}`,
            ask: (): Dialog => () => ({
              key: `rewind:${item.id}`, title: REWIND_COPY.label,
              rows: [
                words(cleanText(item.text)), words(REWIND_COPY.question),
                ...((item.attachments?.length ?? 0) > 0 ? [words(REWIND_COPY.attachments)] : []),
                answer(REWIND_COPY.cancel), answer(REWIND_COPY.confirm, command("chat/rewind", { rowId: item.id })),
              ],
            }),
          }] : []),
        ];
      }).reverse(),
    };
  }

  const offersRows = (): boolean => feed.transcript.items().some(item =>
    (item.type === "user" || item.type === "agent") && (item.forkAction !== undefined || (item.type === "user" && item.rewind === "offered")));

  // --- Files, messages, kept texts -------------------------------------------

  function filesPage(directory: string): MenuPage {
    let entries: MenuEntry[] | undefined;
    void client.listFiles(directory).then(found => {
      entries = found.map(file => {
        const path = directory === "" ? file.name : `${directory}/${file.name}`;
        const label = cleanLine(file.name);
        return file.kind === "dir"
          ? { id: path, label: `${label}/`, open: () => filesPage(path) }
          : { id: path, label, run: () => host.viewFile(path) };
      });
      client.refresh();
    });
    return { title: directory === "" ? COMMAND_COPY["panel.files"].label : cleanLine(directory), empty: SHARED_TERMS.emptyStates.panelEmpty.nothingToShow, entries: () => entries ?? [{ id: "wait", label: "Loading…", stays: true }] };
  }

  function messagesPage(): MenuPage {
    return {
      title: COMMAND_COPY["panel.messages"].label,
      empty: SHARED_TERMS.emptyStates.panelEmpty.noMessages,
      entries: () => [...client.messages()].sort((a, b) => b.createdAt - a.createdAt).map(message => ({
        id: message.key,
        label: cleanLine(`${message.severity}: ${message.text}`),
        ask: (): Dialog => () => ({
          key: `message:${message.key}`, title: `Message: ${message.severity}`,
          rows: [
            words(cleanText(message.text)),
            ...(message.detail === undefined ? [] : [words(cleanText(message.detail))]),
            ...(message.owner === "host" ? message.actions ?? [] : []).map(action =>
              answer(cleanLine(action.label), () => client.projectCommand({ command: "message/action", key: message.key, actionId: action.id }))),
            ...(message.dismissible ? [answer("Dismiss", () => client.dismiss(message))] : []),
            answer("Close"),
          ],
        }),
      })),
    };
  }

  function keptPage(): MenuPage {
    return {
      title: COMMAND_COPY["panel.unsentTexts"].title,
      empty: SHARED_TERMS.emptyStates.panelEmpty.noUnsentText,
      entries: () => host.keptTexts().map(kept => ({
        id: kept.id, label: cleanLine(kept.text).slice(0, 200),
        detail: `${cleanLine(kept.title)}, ${new Date(kept.at).toLocaleString()}`,
        ask: (): Dialog => () => ({
          key: `kept:${kept.id}`, title: `Unsent in ${cleanLine(kept.title)}`,
          rows: [
            words(cleanText(kept.text)),
            answer("Put it into the message box", () => {
              if (host.insert(kept.text)) host.removeKeptText(kept.id);
              else host.tell("Open a chat with an empty message box first. The text is still kept.");
            }),
            answer("Copy it", () => host.copy(kept.text)),
            answer("Discard it", () => host.removeKeptText(kept.id)),
            answer("Close"),
          ],
        }),
      })),
    };
  }

  function attachmentsPage(): MenuPage {
    return {
      title: COMMAND_COPY["transcript.attachFiles"].title,
      empty: SHARED_TERMS.emptyStates.panelEmpty.noFiles,
      entries: () => [
        {
          id: "path", label: "Attach a file by its path…",
          ask: () => askFor("attach", "Attach a file", "Path (relative to the project, or starting with / or ~)", "", COMMAND_COPY["transcript.attachFiles"].short, host.attachPath),
        },
        { id: "clipboard", label: `Attach the image in the clipboard (${host.keys.name("pasteImage")})`, run: host.attachClipboard },
        ...feed.model.compose.attachments.map(file => ({
          id: `file:${file.id}`, label: `Remove: ${cleanLine(file.name)}`, stays: true,
          run: command("chat/attach-remove", { attachmentId: file.id }),
        })),
      ],
    };
  }

  function backgroundPage(): MenuPage {
    return {
      title: COMMAND_COPY["panel.backgroundTasks"].label,
      empty: SHARED_TERMS.emptyStates.panelEmpty.nothingRunningInBackground,
      entries: () => (feed.header()?.backgroundItems ?? []).map(item => ({
        id: item.key, label: cleanLine(item.label), mark: cleanLine(item.status), stays: false,
        ...(item.detail === undefined ? {} : { detail: cleanLine(item.detail) }),
        open: (): MenuPage => ({
          title: cleanLine(item.label), empty: SHARED_TERMS.emptyStates.panelEmpty.noEntryForAgent,
          entries: () => [
            ...(item.childId === undefined ? [] : [{ id: "open", label: "Open the subagent", run: () => client.openChild(feed.model.session.currentChatId, item.childId!) }]),
            ...(item.canStop === true && item.rowId !== undefined ? [{ id: "stop", label: "Stop it", run: command("tool/cancel-item", { toolRowId: item.rowId }) }] : []),
          ],
        }),
      })),
    };
  }

  function displayPage(kind: DisplayModeKind): MenuPage {
    return {
      title: `${MODE_SUBJECT[kind]} in every chat`,
      current: () => host.displayMode(kind),
      entries: () => MODE_CYCLE.map(mode => ({ id: mode, label: MODE_LABEL[mode], run: () => host.setDisplayMode(kind, mode) })),
    };
  }

  /** The conversation on the screen as a new file on this computer. */
  function saveMarkdown(): Dialog {
    const about = { title: feed.header()?.title ?? SHARED_TERMS.panels.chat, agent: feed.header()?.agent ?? "Agent" };
    let path = host.newFilePath(markdownFileName(about.title));
    let problem: string | undefined;
    let saving = false;
    return () => ({
      key: "save-markdown", title: COMMAND_COPY["transcript.saveMarkdown"].title,
      rows: [
        words(SAVE_MARKDOWN_COPY.help),
        words(theme.bold("New file on this computer")),
        { kind: "input", id: "path", value: cleanLine(path), set: next => { path = next; } },
        ...(problem === undefined ? [] : [words(theme.error(cleanLine(problem)))]),
        choice("Save", () => {
          if (saving) return;
          saving = true;
          const target = path;
          void host.saveNew(target, chatMarkdown(feed.transcript.items(), about)).then(reason => {
            saving = false;
            problem = reason;
            if (reason === undefined) { host.close(); host.tell(`Saved: ${cleanLine(target)}`); }
            client.refresh();
          });
        }),
        answer("Cancel"),
      ],
    });
  }

  function themePage(): MenuPage {
    const row = (id: ThemeId | undefined, label: string, detail: string): MenuEntry => ({
      id: id ?? "terminal", label, detail, stays: true, ...(host.view().theme === id ? { mark: "chosen" } : {}), run: () => host.setView({ theme: id }),
    });
    return {
      title: COMMAND_COPY["panel.theme"].label,
      note: () => !theme.colored ? "NO_COLOR is set for this client, so a theme has no effect."
        : host.themeRefused() ? THEME_REFUSED : "Your own colours in tui-settings.json count before a theme's.",
      current: () => host.view().theme ?? "terminal",
      entries: () => [
        row(undefined, "The terminal's own colours", "They follow your terminal's profile"),
        ...THEMES.map(({ id, label, scheme }) => row(id, label, scheme === "dark" ? "Dark" : "Light")),
      ],
    };
  }

  function clientPage(): MenuPage {
    const toggle = (id: string, label: string, on: boolean, change: Partial<ViewSettings>): MenuEntry =>
      ({ id, label, mark: on ? SHARED_TERMS.marks.on : SHARED_TERMS.marks.off, stays: true, run: () => host.setView(change) });
    return {
      title: COMMAND_COPY["panel.thisTerminalClient"].label,
      entries: () => {
        const { quiet = false, askProject = false, otherSubagents, scrollbars = true, dense = false, menuLayout } = host.view();
        return [
          { id: "theme", label: withEllipsis(COMMAND_COPY["panel.theme"].label), mark: THEMES.find(entry => entry.id === host.view().theme)?.label ?? "terminal", open: themePage },
          toggle("notify", "Bell and notification when an agent finishes or needs you, while this terminal is in the background", !quiet, { quiet: !quiet }),
          toggle("reopen", "Start with the project and chat of the last time", !askProject, { askProject: !askProject }),
          toggle("other-subagents", "List all active subagents of other projects, not only those that wait for you", otherSubagents === "all", { otherSubagents: otherSubagents === "all" ? "waiting" : "all" }),
          toggle("scrollbars", "Show scrollbars where there is more than fits", scrollbars, { scrollbars: !scrollbars }),
          toggle("dense", "Dense: fewer empty lines in the chat, one line per entry in the lists", dense, { dense: !dense }),
          toggle("menu-layout", "Group the menu by topic", menuLayout !== "flat", { menuLayout: menuLayout === "flat" ? "hierarchical" : "flat" }),
          ...(host.editSettings === undefined ? [] : [{ id: "settings", label: "Edit your keys and colours…", detail: "Colours count from the next start of this client", run: host.editSettings }]),
        ];
      },
    };
  }

  /** Add to the message, or tell why not. */
  const append = (part: string): void => { if (!host.append(part)) host.tell("The message box cannot take this now, or the message would get too long."); };

  const promptsPage = (): MenuPage => savedPromptsPage({
    ask: client.savedPrompts, message: host.message, add: append, tell: host.tell, refresh: client.refresh,
    askName: save => askFor("save-prompt", SAVED_PROMPTS_COPY.save, SAVED_PROMPTS_COPY.name, "", "Save", save),
  });

  function contextEntries(): MenuEntry[] {
    const { currentChatId: chatId, currentUsage, availableCommands } = feed.model.session;
    const notice = host.memory().contextNotices.of(chatId, currentUsage, availableCommands);
    if (notice === undefined) return [];
    const { compact } = notice;
    return [{
      id: "context", label: "The context window is nearly full…",
      open: () => ({
        title: "Context window", note: () => notice.text,
        entries: () => [
          ...(compact === undefined ? [] : [{ id: "compact", label: `Shorten the conversation (/${cleanLine(compact)})`, run: () => { if (!host.runCommand(compact)) host.tell(CONTEXT_NOTICE_COPY.boxInUse); } }]),
          { id: "new", label: withEllipsis(CONTEXT_NOTICE_COPY.newChat), keywords: "conversation", run: host.newChat },
          { id: "dismiss", label: CONTEXT_NOTICE_COPY.dismiss, run: () => { host.memory().contextNotices.dismiss(chatId); client.refresh(); } },
        ],
      }),
    }];
  }

  // --- The first page --------------------------------------------------------

  function childEntries(): MenuEntry[] {
    const child = feed.child();
    const { childSelection } = feed.model.session;
    if (child === undefined || childSelection === null) return [];
    const { chatId, childId } = childSelection;
    const stopIt = (): void => { client.projectCommand({ command: "child/cancel-work", chatId, childId }); };
    const { cancelConfirmation: question } = child;
    const stopQuestion = COMMAND_COPY["child.stop"].question;
    return [
      ...child.breadcrumb.slice(0, -1).map((crumb, index) => ({
        id: `crumb:${index}`, label: `Go to: ${cleanLine(crumb.label)}`,
        run: () => crumb.childId === undefined ? client.openChat(crumb.chatId) : client.openChild(crumb.chatId, crumb.childId),
      })),
      ...(child.cancelPermitted && !child.cancelPending ? [{
        id: "cancel-child", label: withEllipsis(COMMAND_COPY["child.stop"].label),
        ask: (): Dialog => () => ({
          key: `cancel:${childId}`, title: stopQuestion,
          rows: [
            ...(question === undefined || cleanLine(question.prompt) === stopQuestion ? [] : [words(cleanText(question.prompt))]),
            answer(cleanLine(question?.keep ?? COMMAND_COPY["child.stop"].cancel)), answer(cleanLine(question?.confirm ?? COMMAND_COPY["child.stop"].confirm), stopIt),
          ],
        }),
      }] : []),
    ];
  }

  const isChat = (): boolean => feed.surface() === "chat";
  const working = (): boolean => {
    if (!isChat()) return false;
    const { turnPhase } = feed.model.session;
    return isLivePhase(turnPhase) || turnPhase === "waiting";
  };
  const restartable = (): boolean => isChat() && isLivePhase(feed.model.session.turnPhase);
  const queuedDescription = (): string => {
    if (!isChat()) return "";
    const { compose } = feed.model;
    const scheduled = compose.queuedPrompts.items.filter(item => item.state === "scheduled").length;
    return [queuedBadgeLabel(compose.queuedPrompts.count), scheduled === 0 ? undefined : `${scheduled} scheduled`]
      .filter(part => part !== undefined).join(", ");
  };

  const optionSummary = (): string | undefined => {
    const settings = sessionSettings(client);
    return settings.length === 0 ? undefined : settings.map(({ value }) => value).join(" · ");
  };

  function sessionOptionsEntry(): MenuEntry {
    const mark = optionSummary();
    return {
      id: "options", label: COMMAND_COPY["panel.sessionOptions"].label,
      ...(mark === undefined ? {} : { mark }),
      open: () => settingsPage(client, theme),
    };
  }

  function autoApproveEntry(): MenuEntry {
    const { interactions } = feed.model;
    return {
      id: "auto-approve", label: COMMAND_COPY["turn.autoApprove"].label,
      mark: interactions.autoApprove ? theme.warning(SHARED_TERMS.marks.on) : SHARED_TERMS.marks.off,
      run: command("chat/auto-approve-toggle", { enabled: !interactions.autoApprove }),
    };
  }

  function autoContinueEntry(): MenuEntry {
    const current = (): string => feed.model.compose.queuedPrompts.autoContinue ?? "off";
    const auto = COMMAND_COPY["turn.autoContinue"];
    return {
      id: "auto-continue", label: withEllipsis(auto.label),
      mark: auto.choices.find(({ mode }) => mode === current())!.label,
      open: () => ({
        title: auto.label, note: () => auto.about, current,
        entries: () => auto.choices.map(({ mode, label, detail }) => ({ id: mode, label, detail, run: command("chat/limit-auto", { mode }) })),
      }),
    };
  }

  const sendLaterEntries = (): MenuEntry[] => isChat() ? [{
    id: "send-later", label: withEllipsis(SEND_LATER_COPY.action),
    ask: () => askWhen(SEND_LATER_COPY.action, SEND_LATER_COPY.confirm, host.sendLater),
  }] : [];

  function attachEntries(): MenuEntry[] {
    if (!isChat()) return [];
    const { compose } = feed.model;
    if (compose.attachSupported !== true) return [];
    const files = compose.attachments.length;
    return [{ id: "attach", label: withEllipsis(COMMAND_COPY["transcript.attachFiles"].label), ...(files === 0 ? {} : { mark: String(files) }), open: attachmentsPage }];
  }

  /** The agent stopped at a usage limit: go on after the reset, or not. */
  function limitEntries(): MenuEntry[] {
    const limit = isChat() ? feed.model.compose.queuedPrompts.limit : undefined;
    if (limit === undefined) return [];
    const label = continueLabel(limit, Date.now());
    return [
      limit.continueAt === undefined
        ? { id: "limit-continue", label: withEllipsis(label), ask: () => askWhen(USAGE_LIMIT_COPY.confirm, USAGE_LIMIT_COPY.confirm, at => command("chat/limit-continue", { sendAt: at })()) }
        : { id: "limit-continue", label, detail: cleanLine(usageLimitText(limit, Date.now())), run: command("chat/limit-continue") },
      { id: "limit-dismiss", label: "Do not continue after the usage limit", run: command("chat/limit-dismiss") },
    ];
  }

  function queueEntries(): MenuEntry[] {
    const queued = queuedDescription();
    return queued === "" ? [] : [{ id: "queue", label: "Queued messages", mark: queued, open: queuePage }];
  }

  function backgroundEntries(): MenuEntry[] {
    if (!isChat()) return [];
    const header = feed.header();
    return (header?.backgroundItems?.length ?? 0) === 0 ? [] : [{
      id: "background", label: COMMAND_COPY["panel.backgroundTasks"].label, mark: cleanLine(header?.backgroundText ?? ""), open: backgroundPage,
    }];
  }

  function turnEntries(): MenuEntry[] {
    if (!isChat()) return [];
    const { session } = feed.model;
    return [
      ...(working() ? [{ id: "stop-turn", label: COMMAND_COPY["turn.stop"].thisChat, run: command("chat/cancel-turn", session.turnIdentity ?? {}) }] : []),
      ...(restartable() ? [{ id: "restart", label: withEllipsis(COMMAND_COPY["chat.restart"].label), run: command("recovery/restart-request") }] : []),
    ];
  }

  function reconnectEntries(): MenuEntry[] {
    if (!isChat()) return [];
    const { session } = feed.model;
    return session.crashed && session.crashSeen ? [{ id: "reconnect", label: COMMAND_COPY["recovery.reconnect"].label, run: command("chat/reconnect") }] : [];
  }

  function forkEntries(): MenuEntry[] {
    if (!isChat()) return [];
    const header = feed.header();
    return [
      ...(header?.forkOffered === true ? [{ id: "fork", label: COMMAND_COPY["chat.fork"].thisChat, run: command("chat/fork") }] : []),
      ...(offersRows() ? [{ id: "rows", label: withEllipsis(COMMAND_COPY["chat.forkAtMessage"].label), open: rowsPage }] : []),
    ];
  }

  function accountEntries(): MenuEntry[] {
    if (!isChat()) return [];
    const account = feed.header()?.account;
    return [
      ...(account?.signIn ? [{ id: "sign-in", label: withEllipsis(COMMAND_COPY["auth.signIn"].label), mark: cleanLine(account.text), run: command("chat/auth-sign-in") }] : []),
      ...(account?.signOut ? [{ id: "sign-out", label: COMMAND_COPY["auth.signOut"].label, mark: cleanLine(account.text), run: command("chat/auth-sign-out") }] : []),
    ];
  }

  const searchPromptsEntries = (): MenuEntry[] => isChat() ? [{
    id: "search-prompts", label: withEllipsis(PROMPT_SEARCH_COPY.action), mark: host.keys.name("earlierMessages"), run: host.searchPrompts,
  }] : [];

  const savedPromptsEntries = (): MenuEntry[] => isChat() ? [{
    id: "saved-prompts", label: SAVED_PROMPTS_COPY.action, open: promptsPage,
  }] : [];

  function quoteEntries(): MenuEntry[] {
    if (!isChat()) return [];
    return feed.transcript.items().some(item => item.type === "agent") ? [{
      id: "quote", label: withEllipsis(QUOTE_COPY.action),
      open: () => quotePage(feed.transcript.items, text => append(quoted(text))),
    }] : [];
  }

  function editorEntries(): MenuEntry[] {
    return isChat() && host.writeInEditor !== undefined ? [{
      id: "editor", label: COMMAND_COPY["transcript.writeInEditor"].label, mark: host.keys.name("writeInEditor"), run: host.writeInEditor,
    }] : [];
  }

  function cardEntries(): MenuEntry[] {
    if (!isChat()) return [];
    const header = feed.header();
    const { currentChatId: chatId } = feed.model.session;
    const card = client.cards().find(entry => entry.chatId === chatId);
    return displayedChatActions(card).map(({ id, label }): MenuEntry => {
      switch (id) {
        case "rename":
          return {
            id, label, keywords: "conversation",
            ask: () => askTitle(header?.title ?? "", title => { client.projectCommand({ command: "overview/rename", chatId, title }); }),
          };
        case "mark-unread":
          return { id, label, keywords: "conversation", run: () => client.projectCommand({ command: "overview/mark-unread", chatId }) };
        case "pin":
          return {
            id, label, keywords: "conversation",
            run: () => client.projectCommand({ command: "overview/pin", chatId, pinned: card?.pinned !== true }),
          };
        case "stop-and-close":
          return { id: "close", label, keywords: "conversation", run: command("chat/stop") };
      }
    });
  }

  function sidebarEntries(): MenuEntry[] {
    return feed.surface() === "chat" || feed.surface() === "child"
      ? [{ id: "sidebar", label: COMMAND_COPY["panel.sidebar"].label, mark: host.keys.name("sidebar"), run: host.sidebar }]
      : [];
  }

  const currentReview = () => feed.transcript.items().length === 0 ? undefined : chatReview(client);

  function reviewEntries(): MenuEntry[] {
    const review = currentReview();
    return review === undefined || review.files.length === 0 ? [] : [{
      id: "review", label: COMMAND_COPY["transcript.reviewChanges"].label, mark: reviewSummary(review), open: () => chatChanges(client, theme, host),
    }];
  }

  function uncommittedEntries(): MenuEntry[] {
    if (!isChat() || !client.git.offered()) return [];
    const mark = gitCounts(client.git.status());
    return [{
      id: "uncommitted", label: COMMAND_COPY["transcript.uncommittedChanges"].label, keywords: "git diff", ...(mark === "" ? {} : { mark }),
      open: () => uncommittedMenu(client, theme, host),
    }];
  }

  const worktreeEntries = (): MenuEntry[] => !isChat() || !client.git.offered() ? []
    : [{ id: "worktrees", label: WORKTREES_COPY.title, keywords: "git branch", open: () => worktreesPage(client, theme, host) }];

  const copyEntries = (): MenuEntry[] => feed.transcript.items().length === 0 ? [] : [{
    id: "copy", label: withEllipsis(COMMAND_COPY["transcript.copy"].label), open: () => copyPage(feed.transcript.items, host.copy),
  }];

  const messageActionEntries = (): MenuEntry[] => {
    const back: MenuEntry[] = host.backToLastSeen()
      ? [{ id: "back-to-last-seen", label: COMMAND_COPY["transcript.backToLastSeen"].label, run: host.goToLastSeen }]
      : [];
    if (!hasMessages(feed.transcript.items())) return back;
    return [
      { id: "save-markdown", label: withEllipsis(SAVE_MARKDOWN_COPY.action), ask: saveMarkdown },
      {
        id: "continue-with", label: CONTINUE_WITH_COPY.action,
        open: () => continueWithPage({
          ask: () => client.continueOptions(),
          submit: (agent, scope) => { client.command("chat/continue-with", { agent, scope }); },
          tell: host.tell,
          refresh: client.refresh,
          close: host.close,
        }, theme),
      },
      { id: "find", label: withEllipsis(COMMAND_COPY["transcript.find"].label), mark: host.keys.name("findInChat"), run: host.findInChat },
      { id: "previous", label: COMMAND_COPY["transcript.previousMessage"].label, mark: host.keys.name("previousMessage"), run: () => host.jump(-1) },
      ...back,
      { id: "next", label: COMMAND_COPY["transcript.nextMessage"].label, mark: host.keys.name("nextMessage"), run: () => host.jump(1) },
      { id: "own-messages", label: OWN_PROMPTS_COPY.action, mark: host.keys.name("ownMessages"), run: host.ownMessages },
    ];
  };

  const displayEntries = (): MenuEntry[] => DISPLAY_MODE_KINDS.map(kind => ({
    id: `display:${kind}`, label: withEllipsis(COMMAND_COPY["panel.displayOf"].label({ subject: MODE_SUBJECT[kind].toLowerCase() })),
    mark: MODE_LABEL[host.displayMode(kind)], open: () => displayPage(kind),
  }));

  const historyEntries = (): MenuEntry[] => [{ id: "history", label: COMMAND_COPY["panel.savedSessions"].label, open: () => historyPage(client, theme, host) }];
  const filesEntries = (): MenuEntry[] => [{ id: "files", label: COMMAND_COPY["panel.files"].label, open: () => filesPage("") }];

  function nextInputEntries(): MenuEntry[] {
    const waiting = host.waiting();
    return waiting === 0 ? [] : [{ id: "next-input", label: COMMAND_COPY["chat.nextNeedingInput"].label, keywords: "conversation", mark: String(waiting), run: host.nextInput }];
  }

  const markAllReadEntries = (): MenuEntry[] => anyUnread(client.cards())
    ? [{ id: "mark-all-read", label: COMMAND_COPY["chat.markAllRead"].label, run: client.markAllRead }] : [];

  const messageListEntries = (): MenuEntry[] => [{ id: "messages", label: COMMAND_COPY["panel.messages"].label, mark: String(client.messages().length), open: messagesPage }];

  function keptEntries(): MenuEntry[] {
    const count = host.keptTexts().length;
    return count === 0 ? [] : [{ id: "kept", label: COMMAND_COPY["panel.unsentTexts"].label, mark: String(count), open: keptPage }];
  }

  const browserEntries = (): MenuEntry[] => [{
    id: "browser", label: COMMAND_COPY["panel.continueInBrowser"].label,
    ask: () => browserDialog(theme, host.browserLink(), { copy: host.copy, close: host.close, refresh: client.refresh }),
  }];

  const keepServerEntries = (): MenuEntry[] => host.keepServer === undefined ? [] : [{ id: "keep-server", label: COMMAND_COPY["panel.keepServer"].label, run: host.keepServer }];

  function stopServerEntries(): MenuEntry[] {
    const stop = host.stopServer;
    if (stop === undefined) return [];
    return [{
      id: "stop-server", label: withEllipsis(COMMAND_COPY["panel.stopServer"].label),
      ask: (): Dialog => () => ({
        key: "stop-server", title: COMMAND_COPY["panel.stopServer"].question,
        rows: [
          words("Running turns stop in every project, and every browser and terminal loses its connection. Saved sessions stay."),
          answer("Keep it"), answer(COMMAND_COPY["panel.stopServer"].label, stop),
        ],
      }),
    }];
  }

  const { changeKeys } = host;
  const keysEntries = (): MenuEntry[] => changeKeys === undefined ? [] : [
    { id: "keys", label: KEYS_TITLE, open: () => keysPage(theme, { ...host, changeKeys }) },
  ];

  const clientEntries = (): MenuEntry[] => [{ id: "client", label: COMMAND_COPY["panel.thisTerminalClient"].label, open: clientPage }];
  const agentEntries = (): MenuEntry[] => [{
    id: "agent-definitions", label: COMMAND_COPY["panel.agentDefinitions"].label,
    open: () => agentDefinitionsPage(client.agentDefinitions, theme, { close: host.close, newChat: host.newChat }),
  }];
  const permissionRuleEntries = (): MenuEntry[] => [{
    id: "permission-rules", label: COMMAND_COPY["panel.alwaysAllowed"].label,
    open: () => permissionRulesPage({ ask: client.permissionRules, tell: host.tell, refresh: client.refresh, close: host.close }),
  }];
  const serverSettingsEntries = (): MenuEntry[] => [{ id: "server-settings", label: COMMAND_COPY["panel.serverSettings"].label, open: () => serverSettingsPage(client, theme, host) }];
  const devicesEntries = (): MenuEntry[] => [{
    id: "signed-in-devices", label: COMMAND_COPY["panel.signedInDevices"].label,
    open: () => signedInDevicesPage({ ask: host.signedInDevices, tell: host.tell, refresh: client.refresh, close: host.close }),
  }];
  const resetEntries = (): MenuEntry[] => [{ id: "reset", label: withEllipsis(COMMAND_COPY["panel.resetSettings"].label), ask: reset }];

  function optionSearchLeaves(): SearchLeaf[] {
    if (!isChat()) return [];
    const path = [GROUP_LABEL.chat, COMMAND_COPY["panel.sessionOptions"].label];
    const key = ["chat", "options"];
    return optionRows(client).flatMap((row): SearchLeaf[] => {
      const parent: SearchLeaf = {
        key: [...key, row.id], path,
        entry: row.flip === undefined
          ? { id: `option:${row.id}`, label: withEllipsis(row.name), mark: `${row.value}${row.changing ? theme.dim(" (changing)") : ""}`, open: () => optionPage(client, theme, row.id, row.name) }
          : { id: `option:${row.id}`, label: row.name, mark: row.value, stays: true, run: row.flip },
      };
      return [parent, ...row.values.map((value): SearchLeaf => ({
        key: [...key, row.id, value.id], path: [...path, row.name], entry: optionValueEntry(theme, value),
      }))];
    });
  }

  const displaySearchLeaves = (): SearchLeaf[] => DISPLAY_MODE_KINDS.flatMap(kind => {
    const label = withEllipsis(COMMAND_COPY["panel.displayOf"].label({ subject: MODE_SUBJECT[kind].toLowerCase() }));
    return displayPage(kind).entries().map((entry): SearchLeaf => ({
      key: ["display", kind, entry.id], path: [GROUP_LABEL.display, label], entry,
    }));
  });

  function clientSearchLeaves(): SearchLeaf[] {
    const base = [GROUP_LABEL.display, COMMAND_COPY["panel.thisTerminalClient"].label];
    return clientPage().entries().flatMap((entry): SearchLeaf[] => [
      { key: ["display", "client", entry.id], path: base, entry },
      ...(entry.id === "theme" ? themePage().entries().map((themeEntry): SearchLeaf => ({
        key: ["display", "client", "theme", themeEntry.id], path: [...base, withEllipsis(COMMAND_COPY["panel.theme"].label)], entry: themeEntry,
      })) : []),
    ]);
  }

  let filesSearchPage: MenuPage | undefined;
  let promptsSearchPage: MenuPage | undefined;
  let permissionSearchPage: MenuPage | undefined;
  let agentSearchPage: MenuPage | undefined;
  let serverSettingsSearchPage: MenuPage | undefined;

  const pageLeaves = (page: MenuPage, key: readonly string[], path: readonly string[]): SearchLeaf[] =>
    (page.all?.() ?? page.entries())
      .filter(entry => entry.id !== "wait")
      .map(entry => ({ key: [...key, entry.id], path, entry }));

  const queueSearchLeaves = (): SearchLeaf[] => pageLeaves(queuePage(), ["write", "queue"], [GROUP_LABEL.write, "Queued messages"]);
  const attachmentsSearchLeaves = (): SearchLeaf[] =>
    isChat() && feed.model.compose.attachSupported === true
      ? pageLeaves(attachmentsPage(), ["write", "attach"], [GROUP_LABEL.write, withEllipsis(COMMAND_COPY["transcript.attachFiles"].label)])
      : [];
  const keptSearchLeaves = (): SearchLeaf[] => pageLeaves(keptPage(), ["write", "kept"], [GROUP_LABEL.write, COMMAND_COPY["panel.unsentTexts"].label]);
  const promptsSearchLeaves = (): SearchLeaf[] =>
    // Without a chat there is nothing to put a prompt into, and no list to ask for.
    isChat() ? pageLeaves(promptsSearchPage ??= promptsPage(), ["write", "prompts"], [GROUP_LABEL.write, SAVED_PROMPTS_COPY.action]) : [];
  const filesSearchLeaves = (): SearchLeaf[] =>
    pageLeaves(filesSearchPage ??= filesPage(""), ["project", "files"], [GROUP_LABEL.project, COMMAND_COPY["panel.files"].label]);
  const messagesSearchLeaves = (): SearchLeaf[] => pageLeaves(messagesPage(), ["project", "messages"], [GROUP_LABEL.project, COMMAND_COPY["panel.messages"].label]);
  const backgroundSearchLeaves = (): SearchLeaf[] =>
    pageLeaves(backgroundPage(), ["chat", "background"], [GROUP_LABEL.chat, COMMAND_COPY["panel.backgroundTasks"].label]);
  const permissionSearchLeaves = (): SearchLeaf[] =>
    pageLeaves(permissionSearchPage ??= permissionRulesPage({ ask: client.permissionRules, tell: host.tell, refresh: client.refresh, close: host.close }),
      ["server", "permissions"], [GROUP_LABEL.server, COMMAND_COPY["panel.alwaysAllowed"].label]);
  const agentSearchLeaves = (): SearchLeaf[] =>
    pageLeaves(agentSearchPage ??= agentDefinitionsPage(client.agentDefinitions, theme, { close: host.close, newChat: host.newChat }),
      ["server", "agents"], [GROUP_LABEL.server, COMMAND_COPY["panel.agentDefinitions"].label]);
  const serverSettingsSearchLeaves = (): SearchLeaf[] =>
    pageLeaves(serverSettingsSearchPage ??= serverSettingsPage(client, theme, host), ["server", "server-settings"], [GROUP_LABEL.server, COMMAND_COPY["panel.serverSettings"].label]);

  type MenuSource = {
    readonly id: string;
    readonly group: keyof typeof GROUP_LABEL;
    readonly build: () => MenuEntry[];
    /** Entries of a chooser page opened from this source, found by every layout's filter. */
    readonly deeper?: () => readonly SearchLeaf[];
  };

  const groupOrder: readonly (keyof typeof GROUP_LABEL)[] = ["chat", "write", "project", "display", "server"];
  const groupMarks: Record<keyof typeof GROUP_LABEL, () => string | undefined> = {
    chat: () => working() ? "Working" : undefined,
    write: () => queuedDescription() || undefined,
    project: () => {
      const review = currentReview();
      const waiting = host.waiting();
      return [
        ...(review === undefined || review.files.length === 0 ? [] : [reviewSummary(review)]),
        ...(waiting === 0 ? [] : [`${waiting} waiting`]),
      ].join(" · ") || undefined;
    },
    display: () => undefined,
    server: () => undefined,
  };

  // One declarative source: the grouped, flat and pane layouts all derive from
  // it, so a new entry cannot be added to one layout and miss another.
  const sources: readonly MenuSource[] = [
    { id: "child", group: "chat", build: childEntries },
    { id: "options", group: "chat", build: () => isChat() ? [sessionOptionsEntry()] : [], deeper: optionSearchLeaves },
    { id: "auto-approve", group: "chat", build: () => isChat() ? [autoApproveEntry()] : [] },
    { id: "auto-continue", group: "chat", build: () => isChat() ? [autoContinueEntry()] : [] },
    { id: "turn", group: "chat", build: turnEntries },
    { id: "background", group: "chat", build: backgroundEntries, deeper: backgroundSearchLeaves },
    { id: "fork", group: "chat", build: forkEntries },
    { id: "account", group: "chat", build: accountEntries },
    { id: "card-actions", group: "chat", build: cardEntries },
    { id: "limit", group: "write", build: limitEntries },
    { id: "attach", group: "write", build: attachEntries, deeper: attachmentsSearchLeaves },
    { id: "send-later", group: "write", build: sendLaterEntries },
    { id: "queue", group: "write", build: queueEntries, deeper: queueSearchLeaves },
    { id: "editor", group: "write", build: editorEntries },
    { id: "quote", group: "write", build: quoteEntries },
    { id: "copy", group: "write", build: copyEntries },
    { id: "message-actions", group: "write", build: messageActionEntries },
    { id: "search-prompts", group: "write", build: searchPromptsEntries },
    { id: "saved-prompts", group: "write", build: savedPromptsEntries, deeper: promptsSearchLeaves },
    { id: "kept", group: "write", build: keptEntries, deeper: keptSearchLeaves },
    { id: "review", group: "project", build: reviewEntries },
    { id: "uncommitted", group: "project", build: uncommittedEntries },
    { id: "worktrees", group: "project", build: worktreeEntries },
    { id: "history", group: "project", build: historyEntries },
    { id: "files", group: "project", build: filesEntries, deeper: filesSearchLeaves },
    { id: "next-input", group: "project", build: nextInputEntries },
    { id: "mark-all-read", group: "project", build: markAllReadEntries },
    { id: "messages", group: "project", build: messageListEntries, deeper: messagesSearchLeaves },
    { id: "sidebar", group: "display", build: sidebarEntries },
    { id: "display", group: "display", build: displayEntries, deeper: displaySearchLeaves },
    { id: "client", group: "display", build: clientEntries, deeper: clientSearchLeaves },
    { id: "keys", group: "display", build: keysEntries },
    { id: "browser", group: "server", build: browserEntries },
    { id: "keep-server", group: "server", build: keepServerEntries },
    { id: "stop-server", group: "server", build: stopServerEntries },
    { id: "agent-definitions", group: "server", build: agentEntries, deeper: agentSearchLeaves },
    { id: "permission-rules", group: "server", build: permissionRuleEntries, deeper: permissionSearchLeaves },
    { id: "server-settings", group: "server", build: serverSettingsEntries, deeper: serverSettingsSearchLeaves },
    { id: "signed-in-devices", group: "server", build: devicesEntries },
    { id: "reset", group: "server", build: resetEntries },
  ];

  const sourcesOf = (group: keyof typeof GROUP_LABEL): readonly MenuSource[] =>
    sources.filter(source => source.group === group);

  const groups = (): readonly MenuGroup[] => groupOrder.map(id => ({
    id, label: GROUP_LABEL[id], mark: groupMarks[id],
    entries: () => sourcesOf(id).flatMap(source => source.build()),
    deeper: () => sourcesOf(id).flatMap(source => source.deeper?.() ?? []),
  }));

  const hierarchical = (): boolean => host.view().menuLayout !== "flat";

  const attentionEntries = (): MenuEntry[] => [...contextEntries(), ...reconnectEntries()];

  /** Every grouped entry and the attention entries; the flat layout is exactly their union. */
  const flatEntries = (): MenuEntry[] => [...attentionEntries(), ...groups().flatMap(group => group.entries())];

  /** The filter reads deeper leaves of chooser pages in every layout. */
  const deeperSearchEntries = (): MenuEntry[] => groups().flatMap(group => (group.deeper?.() ?? []).map(searchEntry));

  const panes = (): readonly MenuPane[] => {
    const attention = attentionEntries();
    return [
      ...(attention.length === 0 ? [] : [{
        id: "attention", label: "Needs attention", mark: () => String(attention.length), entries: () => attention,
      }]),
      ...groups().filter(group => group.entries().length > 0).map(group => ({
        id: group.id, label: group.label, mark: group.mark, entries: group.entries,
      })),
    ];
  };

  const rootEntries = (): MenuEntry[] => {
    if (!hierarchical()) return flatEntries();
    return [
      ...attentionEntries(),
      ...groups().filter(group => group.entries().length > 0).map((group): MenuEntry => {
        const mark = group.mark();
        return {
          id: `group:${group.id}`, label: group.label,
          ...(mark === undefined ? {} : { mark }),
          open: (): MenuPage => ({ title: group.label, entries: () => group.entries() }),
        };
      }),
    ];
  };

  const searchEntries = (): MenuEntry[] => [
    ...groups().flatMap(group => group.entries().map((entry): MenuEntry =>
      searchEntry({ key: [group.id], path: [group.label], entry }))),
    ...deeperSearchEntries(),
  ];

  const allMenuEntries = (): readonly MenuEntry[] => hierarchical()
    ? [...rootEntries(), ...searchEntries()]
    : [...flatEntries(), ...deeperSearchEntries()];

  return { title: "Menu", entries: rootEntries, all: allMenuEntries, panes: () => hierarchical() ? panes() : undefined };
}
