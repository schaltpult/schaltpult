// The menu of the displayed chat: everything that is used now and then and
// would otherwise need its own key.

import { isLivePhase } from "../client/chatModel.js";
import { buildOptionsPanel } from "../presentation/sessionOptions.js";
import { queuedBadgeLabel } from "../presentation/queueText.js";
import { FORK_COPY, REWIND_COPY } from "../presentation/rowActionCopy.js";
import { WEB_RESET_COPY } from "../presentation/standaloneResetCopy.js";
import { getOwnValue } from "../storage/dictionary.js";
import { isResetPhrase } from "../wire/resetPhrase.js";
import { MODE_LABEL, MODE_SUBJECT } from "../presentation/displayModeCopy.js";
import { DISPLAY_MODE_KINDS, MODE_CYCLE, type DisplayModeKind, type VisibilityMode } from "../wire/visibilityMode.js";
import { reviewSummary, REVIEW_COPY } from "../presentation/changeReview.js";
import { changesPage, chatReview } from "./changesPage.js";
import { copyPage } from "./copyPage.js";
import { historyPage } from "./agentRows.js";
import type { TuiClient } from "./client.js";
import type { KeptText } from "./keptText.js";
import { cleanLine, cleanText } from "./sanitize.js";
import type { Keymap } from "./keymap.js";
import type { Theme } from "./theme.js";
import type { ViewSettings } from "./viewSettings.js";
import { chatMarkdown, hasMessages, markdownFileName, SAVE_MARKDOWN_COPY } from "../presentation/chatMarkdown.js";
import { PROMPT_SEARCH_COPY } from "../presentation/promptSearch.js";
import type { PromptModel, PromptRow } from "./views/promptPanel.js";

/** A question in a window of its own, built again on every draw. */
export type Dialog = () => PromptModel;

export type MenuEntry = {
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
  /** For the filter of the Agents pane; see `ListRow`. */
  readonly level?: number;
  readonly unlisted?: boolean;
};

export type MenuPage = {
  readonly title: string;
  readonly empty?: string | (() => string);
  /** More keys, for the top line of the window. */
  readonly keys?: string;
  /** A sentence below the title. */
  note?(): string;
  /** Below the first line, where the project is named. */
  readonly dropDown?: boolean;
  /** Read on every change, so an open page never offers what is gone. */
  entries(): readonly MenuEntry[];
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
  jump(step: 1 | -1): void;
  /** Write a new file of this computer; the reason when that is not possible. */
  saveNew(path: string, text: string): Promise<string | undefined>;
  /** Where a file with this name would go. */
  newFilePath(name: string): string;
  /** This client's own choices. */
  view(): ViewSettings;
  /** Chats and subagents that wait, in all projects. */
  waiting(): number;
  nextInput(): void;
  setView(change: Partial<ViewSettings>): void;
  /** Open the file with the user's keys and colours; absent without one. */
  editSettings?(): void;
};

export function chatMenu(client: TuiClient, theme: Theme, host: MenuHost): MenuPage {
  const { feed } = client;
  const command = (name: string, extra?: Readonly<Record<string, unknown>>) => () => client.command(name, extra);

  function options(): MenuEntry[] {
    const { session } = feed.model;
    return buildOptionsPanel(session.sessionOptions).blocks.flatMap(block => block.pickers).map(picker => {
      const pending = session.pendingPicks[picker.id];
      const shown = pending === undefined ? picker.currentLabel : picker.values.find(value => value.value === pending)?.label ?? pending;
      return {
        id: `option:${picker.id}`,
        label: `${cleanLine(picker.name)}…`,
        mark: `${cleanLine(shown)}${pending === undefined ? "" : theme.dim(" (changing)")}`,
        open: () => optionPage(picker.id, cleanLine(picker.name)),
      };
    });
  }

  function optionPage(id: string, title: string): MenuPage {
    const block = () => buildOptionsPanel(feed.model.session.sessionOptions).blocks.find(entry => entry.pickers.some(picker => picker.id === id));
    const picker = () => block()?.pickers.find(entry => entry.id === id);
    /** As in the web app, only models can be favourites; they come first. */
    const starred = block()?.category === "Model";
    const favorites = (): readonly string[] => starred ? getOwnValue(feed.favorites(), id) ?? [] : [];
    const favoritesFirst = <T extends { value: string }>(values: readonly T[]): T[] => {
      const chosen = new Set(favorites());
      return [...values.filter(value => chosen.has(value.value)), ...values.filter(value => !chosen.has(value.value))];
    };
    return {
      title,
      ...(starred ? { keys: "Ctrl+F or ☆: favourite" } : {}),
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
        run: () => {
          if (value.value === picker()?.currentValue) return;
          if (!client.command("chat/option-select", { configId: id, value: value.value })) return;
          feed.model.session.pendingPicks[id] = value.value;
        },
      })),
    };
  }

  function queuePage(): MenuPage {
    return {
      title: "Queued messages",
      empty: "Nothing is queued.",
      entries: () => {
        const queue = feed.model.compose.queuedPrompts;
        if (queue.count === 0) return [];
        return [
          ...(queue.paused === true ? [{ id: "resume", label: "Send the queue", run: command("chat/queue-resume") }] : []),
          {
            id: "clear", label: queue.paused === true ? "Discard all" : "Clear all",
            run: command("chat/queue-clear", queue.paused === true ? { includeNext: true } : {}),
          },
          ...queue.items.filter(item => item.state === undefined || item.state === "next" || item.cancelable === true).map(item => ({
            id: `item:${item.id}`, stays: true,
            label: `Remove: ${cleanLine(item.preview) || `${item.attachments} files`}`,
            run: command("chat/queue-remove", { id: item.id }),
          })),
        ];
      },
    };
  }

  // --- Questions -------------------------------------------------------------

  const words = (value: string): PromptRow => ({ kind: "text", text: value });
  /** An answer that closes the question. */
  const answer = (label: string, run: () => void = () => {}): PromptRow => ({ kind: "choice", label, run: () => { host.close(); run(); } });

  function askFor(key: string, title: string, label: string, value: string, action: string, submit: (value: string) => void, intro: readonly string[] = []): Dialog {
    let typed = value;
    return () => ({
      key, title,
      rows: [
        ...intro.map(words), words(theme.bold(label)),
        { kind: "input", id: "value", value: cleanLine(value), set: next => { typed = next; } },
        answer(action, () => submit(typed)), answer("Cancel"),
      ],
    });
  }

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

  function clientPage(): MenuPage {
    const toggle = (id: string, label: string, on: boolean, change: Partial<ViewSettings>): MenuEntry =>
      ({ id, label, mark: on ? "on" : "off", stays: true, run: () => host.setView(change) });
    return {
      title: "This terminal client",
      entries: () => {
        const { quiet = false, askProject = false, otherSubagents, scrollbars = true } = host.view();
        return [
          toggle("notify", "Bell and notification when an agent finishes or needs you, while this terminal is in the background", !quiet, { quiet: !quiet }),
          toggle("reopen", "Start with the project and chat of the last time", !askProject, { askProject: !askProject }),
          toggle("other-subagents", "List all active subagents of other projects, not only those that wait for you", otherSubagents === "all", { otherSubagents: otherSubagents === "all" ? "waiting" : "all" }),
          toggle("scrollbars", "Show scrollbars where there is more than fits", scrollbars, { scrollbars: !scrollbars }),
          ...(host.editSettings === undefined ? [] : [{ id: "settings", label: "Edit your keys and colours…", detail: "They count from the next start of this client", run: host.editSettings }]),
        ];
      },
    };
  }

  function savedPromptsPage(): MenuPage {
    return {
      title: "Saving sent messages",
      note: () => "The server keeps the last messages you sent in each project, so that every client can search them. They can contain secrets.",
      entries: () => [
        { id: "save", label: "Save them", run: () => client.savePrompts(true) },
        { id: "off", label: "Do not save them, and remove the saved ones", run: () => client.savePrompts(false) },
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
    const header = feed.header();
    const account = header?.account;
    const queued = queuedBadgeLabel(compose.queuedPrompts.count);
    const files = compose.attachments.length;
    const { currentChatId: chatId } = session;
    const card = client.cards().find(entry => entry.chatId === chatId && entry.permittedActions.includes("pin"));
    return [
      ...options(),
      {
        id: "auto-approve", label: "Allow every permission request in this chat",
        mark: interactions.autoApprove ? theme.warning("on") : "off",
        run: command("chat/auto-approve-toggle", { enabled: !interactions.autoApprove }),
      },
      ...(compose.attachSupported === true ? [{ id: "attach", label: "Attach files…", ...(files === 0 ? {} : { mark: String(files) }), open: attachmentsPage }] : []),
      ...(queued === undefined ? [] : [{ id: "queue", label: "Queued messages…", mark: queued, open: queuePage }]),
      ...((header?.backgroundItems?.length ?? 0) === 0 ? [] : [{ id: "background", label: "Background work…", mark: cleanLine(header?.backgroundText ?? ""), open: backgroundPage }]),
      ...(working ? [
        { id: "stop-turn", label: "Stop this turn", run: command("chat/cancel-turn", session.turnIdentity ?? {}) },
        { id: "restart", label: "Restart the agent…", run: command("recovery/restart-request") },
      ] : []),
      ...(session.crashed && session.crashSeen ? [{ id: "reconnect", label: "Reconnect the agent", run: command("chat/reconnect") }] : []),
      ...(header?.forkOffered === true ? [{ id: "fork", label: "Fork this chat", run: command("chat/fork") }] : []),
      ...(offersRows() ? [{ id: "rows", label: "Fork or go back at a message…", open: rowsPage }] : []),
      ...(account?.signIn ? [{ id: "sign-in", label: "Sign in to the agent…", mark: cleanLine(account.text), run: command("chat/auth-sign-in") }] : []),
      ...(account?.signOut ? [{ id: "sign-out", label: "Sign out of the agent", mark: cleanLine(account.text), run: command("chat/auth-sign-out") }] : []),
      { id: "search-prompts", label: PROMPT_SEARCH_COPY.action, mark: host.keys.name("earlierMessages"), run: host.searchPrompts },
      ...(host.writeInEditor === undefined ? [] : [{ id: "editor", label: "Write in your editor…", mark: host.keys.name("writeInEditor"), run: host.writeInEditor }]),
      ...(card === undefined ? [] : [{
        id: "pin", label: card.pinned === true ? "Unpin this chat" : "Pin this chat to the top",
        run: () => client.projectCommand("overview/pin", { chatId, pinned: card.pinned !== true }),
      }]),
      {
        id: "rename", label: "Rename this chat…",
        ask: () => askFor("rename", "Rename this chat", "Title", header?.title ?? "", "Rename", title => {
          if (title.trim() !== "") client.projectCommand("overview/rename", { chatId, title: title.trim().slice(0, 1000) });
        }),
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
      ...(review === undefined || review.files.length === 0 ? [] : [{ id: "review", label: `${REVIEW_COPY.action}…`, mark: reviewSummary(review), open: () => changesPage(client, theme, host.viewChanges) }]),
      ...(feed.transcript.items().length === 0 ? [] : [{ id: "copy", label: "Copy from this chat…", open: () => copyPage(feed.transcript.items, host.copy) }]),
      ...(!hasMessages(feed.transcript.items()) ? [] : [
        { id: "save-markdown", label: SAVE_MARKDOWN_COPY.action, ask: saveMarkdown },
        { id: "previous", label: "Go to your message before", mark: host.keys.name("previousMessage"), run: () => host.jump(-1) },
        { id: "next", label: "Go to your next message", mark: host.keys.name("nextMessage"), run: () => host.jump(1) },
      ]),
      ...DISPLAY_MODE_KINDS.map(kind => ({ id: `display:${kind}`, label: `Display of ${MODE_SUBJECT[kind].toLowerCase()}…`, mark: MODE_LABEL[host.displayMode(kind)], open: () => displayPage(kind) })),
      { id: "history", label: "Saved sessions…", open: () => historyPage(client, theme, host) },
      { id: "files", label: "Project files…", open: () => filesPage("") },
      ...(host.waiting() === 0 ? [] : [{ id: "next-input", label: "Go to the next chat that needs input", mark: String(host.waiting()), run: host.nextInput }]),
      { id: "messages", label: "Messages…", mark: String(client.messages().length), open: messagesPage },
      ...(host.keptTexts().length === 0 ? [] : [{ id: "kept", label: "Unsent texts…", mark: String(host.keptTexts().length), open: keptPage }]),
      { id: "client", label: "This terminal client…", open: clientPage },
      { id: "saved-prompts", label: "Saving sent messages…", open: savedPromptsPage },
      { id: "reset", label: "Reset settings and state…", ask: reset },
      ];
    },
  };
}
