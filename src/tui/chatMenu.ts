// The menu of the displayed chat: everything that is used now and then and
// would otherwise need its own key.

import { visibleWidth } from "@earendil-works/pi-tui";
import { isLivePhase } from "../client/chatModel.js";
import { buildOptionsPanel, findCategoryOption, takesFavorites } from "../presentation/sessionOptions.js";
import { queuedBadgeLabel } from "../presentation/queueText.js";
import { missingAttachmentsText, parseWhen, scheduledText, SEND_LATER_COPY } from "../presentation/sendLater.js";
import type { QueuedPromptView } from "../wire/protocol.js";
import { FORK_COPY, REWIND_COPY } from "../presentation/rowActionCopy.js";
import { WEB_RESET_COPY } from "../presentation/standaloneResetCopy.js";
import { getOwnValue } from "../storage/dictionary.js";
import { isResetPhrase } from "../wire/resetPhrase.js";
import { MODE_LABEL, MODE_SUBJECT } from "../presentation/displayModeCopy.js";
import { DISPLAY_MODE_KINDS, MODE_CYCLE, type DisplayModeKind, type VisibilityMode } from "../wire/visibilityMode.js";
import { reviewSummary, REVIEW_COPY } from "../presentation/changeReview.js";
import { changesPage, chatReview } from "./changesPage.js";
import { permissionRulesPage } from "./permissionRulesPage.js";
import { PERMISSION_RULE_COPY } from "../presentation/permissionRulesView.js";
import { agentDefinitionsPage } from "./agentDefinitions.js";
import { AGENT_MANAGEMENT_COPY } from "../presentation/agentManagement.js";
import { savedPromptsPage } from "./savedPromptsPage.js";
import { SAVED_PROMPTS_COPY } from "../presentation/savedPromptsView.js";
import { CONTEXT_NOTICE_COPY } from "../presentation/contextNotice.js";
import { QUOTE_COPY, quoted } from "../presentation/messageParts.js";
import type { ChatMemory } from "../presentation/chatMemory.js";
import { copyPage, quotePage } from "./copyPage.js";
import { browserDialog, KEEP_SERVER, type BrowserLink } from "./browserPage.js";
import { historyPage } from "./agentRows.js";
import type { TuiClient } from "./client.js";
import type { KeptText } from "./keptText.js";
import { cleanLine, cleanText } from "./sanitize.js";
import type { Keymap } from "./keymap.js";
import type { Setting } from "./views/settingsLine.js";
import type { Theme } from "./theme.js";
import type { ViewSettings } from "./viewSettings.js";
import { chatMarkdown, hasMessages, markdownFileName, SAVE_MARKDOWN_COPY } from "../presentation/chatMarkdown.js";
import { FIND_COPY } from "../presentation/findInChat.js";
import { OWN_PROMPTS_COPY } from "../presentation/ownPrompts.js";
import { PROMPT_SEARCH_COPY } from "../presentation/promptSearch.js";
import { THEMES, type ThemeId } from "../presentation/themes.js";
import { createQuestions, words } from "./questions.js";
import type { PromptModel } from "./views/promptPanel.js";

export const THEME_REFUSED = "This terminal did not change its background, so its own colours stay.";

/** A question in a window of its own, built again on every draw. */
export type Dialog = () => PromptModel;

export type MenuEntry = {
  /** With `stays`: without a filter, select this entry after `run`. */
  readonly thenSelect?: string;
  readonly id: string;
  readonly label: string;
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
};

/** What the menu needs from the application around the client. */
export type MenuHost = {
  /** Close the open question or menu. */
  close(): void;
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
  /** All edits of a file the chat changed. */
  viewChanges(path: string): void;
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
  /** Open the search box over the transcript. */
  findInChat(): void;
  /** Show or hide the context use, plan and running work. */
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
  /** Quit without stopping the server this client started. */
  keepServer?(): void;
  /** Stop a server of this computer that others may use too, and quit. */
  stopServer?(): void;
  setView(change: Partial<ViewSettings>): void;
  /** The terminal kept its own background, so the chosen theme is not used. */
  themeRefused(): boolean;
  /** Open the file with the user's keys and colours; absent without one. */
  editSettings?(): void;
};

/** "Review changes" of the displayed chat. */
export const chatChanges = (client: TuiClient, theme: Theme, host: MenuHost): MenuPage => changesPage(client, theme, {
  notes: () => host.memory().reviewNotes(client.feed.model.session.currentChatId), view: host.viewChanges, add: host.append, tell: host.tell,
});

/** The values of one session option, such as the models. */
function optionPage(client: TuiClient, theme: Theme, id: string, title: string): MenuPage {
  const { feed } = client;
  const block = () => buildOptionsPanel(feed.model.session.sessionOptions).blocks.find(entry => entry.pickers.some(picker => picker.id === id));
  const picker = () => block()?.pickers.find(entry => entry.id === id);
  /** As in the web app, only models can be favourites; they come first. */
  const starred = takesFavorites(block()?.category, picker() ?? {});
  const favorites = (): readonly string[] => starred ? getOwnValue(feed.favorites(), id) ?? [] : [];
  const favoritesFirst = <T extends { value: string }>(values: readonly T[]): T[] => {
    const chosen = new Set(favorites());
    return [...values.filter(value => chosen.has(value.value)), ...values.filter(value => !chosen.has(value.value))];
  };
  return {
    title,
    ...(starred ? { keys: "Letters: filter  Ctrl+F or ☆: favourite" } : {}),
    empty: "The agent no longer offers this option.",
    current: () => picker()?.currentValue,
    entries: () => favoritesFirst(picker()?.values ?? []).map(value => ({
      id: value.value,
      ...(starred ? {
        mark: favorites().includes(value.value) ? theme.warning("★") : "☆",
        toggle: () => client.command("chat/option-favorite", { configId: id, value: value.value, favorite: !favorites().includes(value.value) }),
      } : {}),
      label: `${value.group === undefined ? "" : `${cleanLine(value.group)}: `}${cleanLine(value.label)}`,
      ...(value.description === undefined ? {} : { detail: cleanLine(value.description) }),
      run: () => { if (value.value !== picker()?.currentValue) pickOption(client, id, value.value); },
    })),
  };
}

function pickOption(client: TuiClient, id: string, value: string): void {
  if (client.command("chat/option-select", { configId: id, value })) client.feed.model.session.pendingPicks[id] = value;
}

/** The options of the displayed chat with the value in effect or on its way. */
export function sessionSettings(client: TuiClient): readonly (Setting & { flip?(): void })[] {
  const { session } = client.feed.model;
  return buildOptionsPanel(session.sessionOptions).blocks.flatMap(block => block.pickers).map(picker => {
    const pending = session.pendingPicks[picker.id];
    const shown = pending === undefined ? picker.currentLabel : picker.values.find(value => value.value === pending)?.label ?? pending;
    return { id: picker.id, name: cleanLine(picker.name), value: cleanLine(shown), changing: pending !== undefined,
      // An on/off option needs no list of values.
      ...(picker.toggle === true ? { flip: () => pickOption(client, picker.id, String((pending ?? picker.currentValue) !== "true")) } : {}),
    };
  });
}

const optionEntries = (client: TuiClient, theme: Theme): MenuEntry[] => sessionSettings(client).map(({ id, name, value, changing, flip }) => ({
  id: `option:${id}`,
  label: flip === undefined ? `${name}…` : name,
  mark: `${value}${changing ? theme.dim(" (changing)") : ""}`,
  ...(flip === undefined ? { open: () => optionPage(client, theme, id, name) } : { stays: true, run: flip }),
}));

/** All options on one page. The values of an option unfold below it, one option
 * at a time, and fold away after a choice. */
export function settingsPage(client: TuiClient, theme: Theme): MenuPage {
  let unfolded: string | undefined;
  const rows = (shows: (id: string) => boolean): MenuEntry[] => {
    const settings = sessionSettings(client);
    const nameWidth = Math.max(0, ...settings.map(({ name }) => visibleWidth(name)));
    return settings.flatMap(({ id, name, value, changing, flip }): MenuEntry[] => {
      const self = `option:${id}`;
      const label = `${name}${" ".repeat(nameWidth - visibleWidth(name) + 3)}${value}`;
      const mark = changing ? theme.dim(" (changing)") : "";
      if (flip !== undefined) return [{ id: self, level: 0, stays: true, thenSelect: self, label: `${label}${mark}`, run: flip }];
      const page = optionPage(client, theme, id, name);
      const current = client.feed.model.session.pendingPicks[id] ?? page.current?.();
      return [{
        id: self, level: 0, stays: true, thenSelect: self,
        label: `${label} ${unfolded === id ? "▴" : "▾"}${mark}`,
        run: () => { unfolded = unfolded === id ? undefined : id; },
      }, ...(shows(id) ? page.entries().map(({ detail, run, ...entry }): MenuEntry => ({
        ...entry, id: `${self}:${entry.id}`, level: 1, stays: true, thenSelect: self,
        label: `  ${entry.id === current ? "●" : "○"} ${entry.label}${detail === undefined ? "" : theme.dim(`  ${detail}`)}`,
        run: () => { run?.(); unfolded = undefined; },
      })) : [])];
    });
  };
  return {
    title: "Session options",
    keys: "Letters: filter  Ctrl+F or ☆: favourite",
    empty: "The agent has not named any options. Some agents do so after the first message.",
    entries: () => rows(id => id === unfolded),
    all: () => rows(() => true),
  };
}

/** The values of one option; undefined when the agent no longer offers it. */
export function settingPage(client: TuiClient, theme: Theme, id: string): MenuPage | undefined {
  const setting = sessionSettings(client).find(entry => entry.id === id);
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
  const command = (name: string, extra?: Readonly<Record<string, unknown>>) => () => client.command(name, extra);

  function queuePage(): MenuPage {
    return {
      title: "Queued messages",
      empty: "Nothing is queued.",
      entries: () => {
        const queue = feed.model.compose.queuedPrompts;
        const waiting = queue.items.filter(item => item.state === undefined || item.state === "next" || item.cancelable === true);
        const scheduled = queue.items.filter(item => item.state === "scheduled").map(item => ({
          id: `item:${item.id}`, label: cleanLine(item.preview) || `${item.attachments} files`,
          detail: [scheduledText(item, Date.now()), ...(item.missingAttachments === undefined ? [] : [missingAttachmentsText(item.missingAttachments)])].join(". "),
          open: () => scheduledPage(item.id),
        }));
        if (waiting.length === 0) return scheduled;
        return [
          ...(queue.paused === true ? [{ id: "resume", label: "Send the queue", run: command("chat/queue-resume") }] : []),
          {
            id: "clear", label: queue.paused === true ? "Discard all" : "Clear all",
            run: command("chat/queue-clear", queue.paused === true ? { includeNext: true } : {}),
          },
          ...waiting.map(item => ({
            id: `item:${item.id}`, stays: true,
            label: `Remove: ${cleanLine(item.preview) || `${item.attachments} files`}`,
            ...(item.missingAttachments === undefined ? {} : { detail: missingAttachmentsText(item.missingAttachments) }),
            run: command("chat/queue-remove", { id: item.id }),
          })),
          ...scheduled,
        ];
      },
    };
  }

  function scheduledPage(id: string): MenuPage {
    const row = (): QueuedPromptView | undefined => feed.model.compose.queuedPrompts.items.find(item => item.id === id && item.state === "scheduled");
    return {
      title: "Scheduled message",
      empty: "This message is not scheduled any more.",
      note: () => { const item = row(); return item === undefined ? "" : scheduledText(item, Date.now()); },
      entries: () => row() === undefined ? [] : [
        { id: "now", label: SEND_LATER_COPY.sendNow, run: command("chat/queue-send", { id }) },
        { id: "time", label: "Change the time…", ask: () => askWhen("Change the time", SEND_LATER_COPY.save, at => command("chat/queue-update", { id, sendAt: at })()) },
        { id: "text", label: "Change the text…", ask: () => changeText(id) },
        { id: "remove", label: "Cancel it", run: command("chat/queue-remove", { id }) },
      ],
    };
  }

  function askWhen(title: string, action: string, submit: (at: number) => void): Dialog {
    return askFor(`when:${title}`, title, SEND_LATER_COPY.when, "", action, value => {
      const moment = parseWhen(Date.now(), value);
      if ("problem" in moment) host.tell(`${title}: ${moment.problem}`);
      else submit(moment.at);
    }, [SEND_LATER_COPY.example, SEND_LATER_COPY.note]);
  }

  /** The list holds only the beginning of a text, so ask for all of it first. */
  function changeText(id: string): Dialog {
    let form: Dialog | undefined;
    const save = (text: string): void => {
      if (text.trim() === "") host.tell(SEND_LATER_COPY.empty);
      else command("chat/queue-update", { id, text })();
    };
    void client.queuedText(id).then(text => {
      const problem = text === undefined ? "This message is not scheduled any more."
        : text.includes("\n") && host.editText === undefined ? "This message has several lines, and no editor can be started here. Cancel it and write it again." : undefined;
      form = problem !== undefined || text === undefined
        ? () => ({ key: `text-problem:${id}`, title: "Change the text", rows: [words(problem ?? ""), answer("Close")] })
        : text.includes("\n")
          ? () => ({ key: `text-lines:${id}`, title: "Change the text", rows: [words(cleanText(text)), answer("Change it in your editor", () => host.editText?.(text, save)), answer("Cancel")] })
          : askFor(`text:${id}`, "Change the text", SEND_LATER_COPY.text, text, SEND_LATER_COPY.save, save);
      client.refresh();
    });
    return () => form?.() ?? { key: `text-wait:${id}`, title: "Change the text", rows: [words("Loading…"), answer("Cancel")] };
  }

  // --- Questions -------------------------------------------------------------

  const { answer, askFor, askTitle } = createQuestions(theme, host.close);

  function reset(): Dialog {
    const paragraphs = WEB_RESET_COPY.body.split("\n").filter(line => line !== "");
    let typed = "";
    let problem: string | undefined;
    return () => ({
      key: "reset", title: WEB_RESET_COPY.title,
      rows: [
        ...paragraphs.map(words),
        words("Unsent texts this client kept on this computer are removed too."),
        ...(problem === undefined ? [] : [words(theme.error(problem))]),
        { kind: "input", id: "phrase", value: "", set: next => { typed = next; } },
        answer("Cancel"),
        {
          kind: "choice", label: "Reset settings and state",
          run: () => {
            if (!isResetPhrase(typed)) { problem = "This is not the phrase. Nothing was reset."; return; }
            if (!client.reset(typed)) { problem = "Not connected to the server. Nothing was reset."; return; }
            host.close();
          },
        },
      ],
    });
  }

  // --- Forking and going back ------------------------------------------------

  function rowsPage(): MenuPage {
    return {
      title: "Fork or go back at a message",
      empty: "The agent offers this for no message now.",
      entries: () => feed.transcript.items().flatMap((item): MenuEntry[] => {
        if (item.type !== "user" && item.type !== "agent") return [];
        const about = cleanLine(item.text).slice(0, 200) || "(no text)";
        const who = item.type === "user" ? "You" : "Agent";
        const fork = item.forkAction;
        return [
          ...(fork === undefined ? [] : [{ id: `fork:${item.id}`, label: FORK_COPY[fork].label, detail: `${who}: ${about}`, run: command("chat/fork", { rowId: item.id }) }]),
          ...(item.type === "user" && item.rewind === "offered" ? [{
            id: `rewind:${item.id}`, label: `${REWIND_COPY.label}…`, detail: `${who}: ${about}`,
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
    return { title: directory === "" ? "Project files" : cleanLine(directory), empty: "Nothing to show here.", entries: () => entries ?? [{ id: "wait", label: "Loading…", stays: true }] };
  }

  function messagesPage(): MenuPage {
    return {
      title: "Messages",
      empty: "No messages.",
      entries: () => [...client.messages()].sort((a, b) => b.createdAt - a.createdAt).map(message => ({
        id: message.key,
        label: cleanLine(`${message.severity}: ${message.text}`),
        ask: (): Dialog => () => ({
          key: `message:${message.key}`, title: `Message: ${message.severity}`,
          rows: [
            words(cleanText(message.text)),
            ...(message.detail === undefined ? [] : [words(cleanText(message.detail))]),
            ...(message.owner === "host" ? message.actions ?? [] : []).map(action =>
              answer(cleanLine(action.label), () => client.projectCommand("message/action", { key: message.key, actionId: action.id }))),
            ...(message.dismissible ? [answer("Dismiss", () => client.dismiss(message))] : []),
            answer("Close"),
          ],
        }),
      })),
    };
  }

  function keptPage(): MenuPage {
    return {
      title: "Unsent texts of ended chats",
      empty: "No unsent text is kept.",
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
      title: "Files for the next message",
      empty: "No files.",
      entries: () => [
        {
          id: "path", label: "Attach a file by its path…",
          ask: () => askFor("attach", "Attach a file", "Path (relative to the project, or starting with / or ~)", "", "Attach", host.attachPath),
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
      title: "Background work",
      empty: "Nothing runs in the background.",
      entries: () => (feed.header()?.backgroundItems ?? []).map(item => ({
        id: item.key, label: cleanLine(item.label), mark: cleanLine(item.status), stays: false,
        ...(item.detail === undefined ? {} : { detail: cleanLine(item.detail) }),
        open: (): MenuPage => ({
          title: cleanLine(item.label), empty: "The agent offers nothing for this entry.",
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
    const about = { title: feed.header()?.title ?? "Chat", agent: feed.header()?.agent ?? "Agent" };
    let path = host.newFilePath(markdownFileName(about.title));
    let problem: string | undefined;
    let saving = false;
    return () => ({
      key: "save-markdown", title: "Save as Markdown",
      rows: [
        words(SAVE_MARKDOWN_COPY.help),
        words(theme.bold("New file on this computer")),
        { kind: "input", id: "path", value: cleanLine(path), set: next => { path = next; } },
        ...(problem === undefined ? [] : [words(theme.error(problem))]),
        {
          kind: "choice", label: "Save",
          run: () => {
            if (saving) return;
            saving = true;
            const target = path;
            void host.saveNew(target, chatMarkdown(feed.transcript.items(), about)).then(reason => {
              saving = false;
              problem = reason;
              if (reason === undefined) { host.close(); host.tell(`Saved: ${cleanLine(target)}`); }
              client.refresh();
            });
          },
        },
        answer("Cancel"),
      ],
    });
  }

  function themePage(): MenuPage {
    const row = (id: ThemeId | undefined, label: string, detail: string): MenuEntry => ({
      id: id ?? "terminal", label, detail, stays: true, ...(host.view().theme === id ? { mark: "chosen" } : {}), run: () => host.setView({ theme: id }),
    });
    return {
      title: "Theme",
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
      ({ id, label, mark: on ? "on" : "off", stays: true, run: () => host.setView(change) });
    return {
      title: "This terminal client",
      entries: () => {
        const { quiet = false, askProject = false, otherSubagents, scrollbars = true } = host.view();
        return [
          { id: "theme", label: "Theme…", mark: THEMES.find(entry => entry.id === host.view().theme)?.label ?? "terminal", open: themePage },
          toggle("notify", "Bell and notification when an agent finishes or needs you, while this terminal is in the background", !quiet, { quiet: !quiet }),
          toggle("reopen", "Start with the project and chat of the last time", !askProject, { askProject: !askProject }),
          toggle("other-subagents", "List all active subagents of other projects, not only those that wait for you", otherSubagents === "all", { otherSubagents: otherSubagents === "all" ? "waiting" : "all" }),
          toggle("scrollbars", "Show scrollbars where there is more than fits", scrollbars, { scrollbars: !scrollbars }),
          ...(host.editSettings === undefined ? [] : [{ id: "settings", label: "Edit your keys and colours…", detail: "They count from the next start of this client", run: host.editSettings }]),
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
          { id: "new", label: CONTEXT_NOTICE_COPY.newChat, run: host.newChat },
          { id: "dismiss", label: CONTEXT_NOTICE_COPY.dismiss, run: () => { host.memory().contextNotices.dismiss(chatId); client.refresh(); } },
        ],
      }),
    }];
  }

  function sentMessagesPage(): MenuPage {
    return {
      title: "Saving messages",
      note: () => "The server keeps the last messages you sent in each project, so that every client can search them, and your drafts and queued messages, so that they survive a restart. They can contain secrets.",
      entries: () => [
        { id: "save", label: "Save sent messages", run: () => client.saveMessages("promptHistory", true) },
        { id: "off", label: "Do not save sent messages, and remove the saved ones", run: () => client.saveMessages("promptHistory", false) },
        { id: "save-unsent", label: "Save drafts and queued messages", run: () => client.saveMessages("keepUnsent", true) },
        { id: "off-unsent", label: "Do not save drafts and queued messages, and remove the saved ones", run: () => client.saveMessages("keepUnsent", false) },
      ],
    };
  }

  // --- The first page --------------------------------------------------------

  function childEntries(): MenuEntry[] {
    const child = feed.child();
    const { childSelection } = feed.model.session;
    if (child === undefined || childSelection === null) return [];
    const { chatId, childId } = childSelection;
    const stopIt = (): void => { client.projectCommand("child/cancel-work", { chatId, childId }); };
    const { cancelConfirmation: question } = child;
    return [
      ...child.breadcrumb.slice(0, -1).map((crumb, index) => ({
        id: `crumb:${index}`, label: `Go to: ${cleanLine(crumb.label)}`,
        run: () => crumb.childId === undefined ? client.openChat(crumb.chatId) : client.openChild(crumb.chatId, crumb.childId),
      })),
      ...(child.cancelPermitted && !child.cancelPending ? [{
        id: "cancel-child", label: "Stop this subagent…",
        ask: (): Dialog => () => ({
          key: `cancel:${childId}`, title: "Stop this subagent?",
          rows: [
            ...(question === undefined ? [] : [words(cleanText(question.prompt))]),
            answer(cleanLine(question?.keep ?? "Keep it")), answer(cleanLine(question?.confirm ?? "Stop it"), stopIt),
          ],
        }),
      }] : []),
    ];
  }

  function chatEntries(): MenuEntry[] {
    if (feed.surface() !== "chat") return [];
    const { session, compose, interactions } = feed.model;
    const working = isLivePhase(session.turnPhase) || session.turnPhase === "waiting";
    const restartable = isLivePhase(session.turnPhase);
    const header = feed.header();
    const account = header?.account;
    const scheduled = compose.queuedPrompts.items.filter(item => item.state === "scheduled").length;
    const queued = [queuedBadgeLabel(compose.queuedPrompts.count), scheduled === 0 ? undefined : `${scheduled} scheduled`].filter(part => part !== undefined).join(", ");
    const files = compose.attachments.length;
    const { currentChatId: chatId } = session;
    const card = client.cards().find(entry => entry.chatId === chatId && entry.permittedActions.includes("pin"));
    const markable = card !== undefined && !card.unread && card.permittedActions.includes("mark-unread");
    return [
      ...contextEntries(),
      ...optionEntries(client, theme),
      {
        id: "auto-approve", label: "Allow every permission request in this chat",
        mark: interactions.autoApprove ? theme.warning("on") : "off",
        run: command("chat/auto-approve-toggle", { enabled: !interactions.autoApprove }),
      },
      ...(compose.attachSupported === true ? [{ id: "attach", label: "Attach files…", ...(files === 0 ? {} : { mark: String(files) }), open: attachmentsPage }] : []),
      { id: "send-later", label: `${SEND_LATER_COPY.action}…`, ask: () => askWhen(SEND_LATER_COPY.action, SEND_LATER_COPY.confirm, host.sendLater) },
      ...(queued === "" ? [] : [{ id: "queue", label: "Queued messages…", mark: queued, open: queuePage }]),
      ...((header?.backgroundItems?.length ?? 0) === 0 ? [] : [{ id: "background", label: "Background work…", mark: cleanLine(header?.backgroundText ?? ""), open: backgroundPage }]),
      ...(working ? [
        { id: "stop-turn", label: "Stop this turn", run: command("chat/cancel-turn", session.turnIdentity ?? {}) },
      ] : []),
      ...(restartable ? [
        { id: "restart", label: "Restart the agent…", run: command("recovery/restart-request") },
      ] : []),
      ...(session.crashed && session.crashSeen ? [{ id: "reconnect", label: "Reconnect the agent", run: command("chat/reconnect") }] : []),
      ...(header?.forkOffered === true ? [{ id: "fork", label: "Fork this chat", run: command("chat/fork") }] : []),
      ...(offersRows() ? [{ id: "rows", label: "Fork or go back at a message…", open: rowsPage }] : []),
      ...(account?.signIn ? [{ id: "sign-in", label: "Sign in to the agent…", mark: cleanLine(account.text), run: command("chat/auth-sign-in") }] : []),
      ...(account?.signOut ? [{ id: "sign-out", label: "Sign out of the agent", mark: cleanLine(account.text), run: command("chat/auth-sign-out") }] : []),
      { id: "search-prompts", label: PROMPT_SEARCH_COPY.action, mark: host.keys.name("earlierMessages"), run: host.searchPrompts },
      { id: "saved-prompts", label: SAVED_PROMPTS_COPY.action, open: promptsPage },
      ...(feed.transcript.items().some(item => item.type === "agent") ? [{ id: "quote", label: `${QUOTE_COPY.action}…`, open: () => quotePage(feed.transcript.items, text => append(quoted(text))) }] : []),
      ...(host.writeInEditor === undefined ? [] : [{ id: "editor", label: "Write in your editor…", mark: host.keys.name("writeInEditor"), run: host.writeInEditor }]),
      ...(card === undefined ? [] : [{
        id: "pin", label: card.pinned === true ? "Unpin this chat" : "Pin this chat to the top",
        run: () => client.projectCommand("overview/pin", { chatId, pinned: card.pinned !== true }),
      }]),
      ...(markable ? [{ id: "mark-unread", label: "Mark this chat as unread", run: () => client.projectCommand("overview/mark-unread", { chatId }) }] : []),
      {
        id: "rename", label: "Rename this chat…",
        ask: () => askTitle(header?.title ?? "", title => { client.projectCommand("overview/rename", { chatId, title }); }),
      },
      { id: "close", label: "Stop and close this chat…", run: command("chat/stop") },
    ];
  }

  return {
    title: "Menu",
    entries: () => {
      const review = feed.transcript.items().length === 0 ? undefined : chatReview(client);
      return [
      ...childEntries(),
      ...chatEntries(),
      ...(feed.surface() !== "chat" && feed.surface() !== "child" ? [] : [{ id: "sidebar", label: "Sidebar: context, plan and running work", mark: host.keys.name("sidebar"), run: host.sidebar }]),
      ...(review === undefined || review.files.length === 0 ? [] : [{ id: "review", label: `${REVIEW_COPY.action}…`, mark: reviewSummary(review), open: () => chatChanges(client, theme, host) }]),
      ...(feed.transcript.items().length === 0 ? [] : [{ id: "copy", label: "Copy from this chat…", open: () => copyPage(feed.transcript.items, host.copy) }]),
      ...(!hasMessages(feed.transcript.items()) ? [] : [
        { id: "save-markdown", label: SAVE_MARKDOWN_COPY.action, ask: saveMarkdown },
        { id: "find", label: FIND_COPY.action, mark: host.keys.name("findInChat"), run: host.findInChat },
        { id: "previous", label: "Go to your message before", mark: host.keys.name("previousMessage"), run: () => host.jump(-1) },
        { id: "next", label: "Go to your next message", mark: host.keys.name("nextMessage"), run: () => host.jump(1) },
        { id: "own-messages", label: OWN_PROMPTS_COPY.action, mark: host.keys.name("ownMessages"), run: host.ownMessages },
      ]),
      ...DISPLAY_MODE_KINDS.map(kind => ({ id: `display:${kind}`, label: `Display of ${MODE_SUBJECT[kind].toLowerCase()}…`, mark: MODE_LABEL[host.displayMode(kind)], open: () => displayPage(kind) })),
      { id: "history", label: "Saved sessions…", open: () => historyPage(client, theme, host) },
      { id: "files", label: "Project files…", open: () => filesPage("") },
      ...(host.waiting() === 0 ? [] : [{ id: "next-input", label: "Go to the next chat that needs input", mark: String(host.waiting()), run: host.nextInput }]),
      { id: "messages", label: "Messages…", mark: String(client.messages().length), open: messagesPage },
      ...(host.keptTexts().length === 0 ? [] : [{ id: "kept", label: "Unsent texts…", mark: String(host.keptTexts().length), open: keptPage }]),
      { id: "browser", label: "Continue in the browser…", ask: () => browserDialog(theme, host.browserLink(), { copy: host.copy, close: host.close, refresh: client.refresh }) },
      ...(host.keepServer === undefined ? [] : [{ id: "keep-server", label: KEEP_SERVER, run: host.keepServer }]),
      ...(host.stopServer === undefined ? [] : [{
        id: "stop-server", label: "Stop the server and quit…",
        ask: (): Dialog => () => ({
          key: "stop-server", title: "Stop the server?",
          rows: [
            words("Running turns stop in every project, and every browser and terminal loses its connection. Saved sessions stay."),
            answer("Keep it"), answer("Stop the server and quit", host.stopServer),
          ],
        }),
      }]),
      { id: "client", label: "This terminal client…", open: clientPage },
      { id: "agent-definitions", label: `${AGENT_MANAGEMENT_COPY.title}…`, open: () => agentDefinitionsPage(client.agentDefinitions, theme, { close: host.close, newChat: host.newChat }) },
      { id: "permission-rules", label: `${PERMISSION_RULE_COPY.title}…`, open: () => permissionRulesPage({ ask: client.permissionRules, tell: host.tell, refresh: client.refresh, close: host.close }) },
      { id: "sent-messages", label: "Saving messages…", open: sentMessagesPage },
      { id: "reset", label: "Reset settings and state…", ask: reset },
      ];
    },
  };
}
