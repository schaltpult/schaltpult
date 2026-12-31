// The windows above the chat: the chat list, menus, questions, files and help,
// the state Esc returns to, and one sizing rule for the lists inside them.

import { wrapTextWithAnsi, type Component, type Focusable, type OverlayHandle, type OverlayOptions, type SizeValue, type Terminal } from "@earendil-works/pi-tui";
import { COMMAND_COPY } from "../presentation/commandCopy.js";
import type { ReviewNotes } from "../presentation/reviewNotes.js";
import type { Dialog, MenuEntry, MenuPage, ScreenPlace } from "./chatMenu.js";
import { noteLines, shownFile, type ChangesSource, type ShownFile } from "./changesPage.js";
import type { TuiClient } from "./client.js";
import type { Keymap } from "./keymap.js";
import { nodeTimers } from "./nodePorts.js";
import { stopQuestion } from "./prompts.js";
import { cleanLine } from "./sanitize.js";
import type { Theme } from "./theme.js";
import { BoxedOverlay } from "./views/box.js";
import { PROJECT_LINE_HEIGHT } from "./views/chatScreen.js";
import { createFileView } from "./views/fileView.js";
import { LinesView, type Pickable } from "./views/linesView.js";
import { ListView, type ListRow } from "./views/listView.js";
import { PromptPanel } from "./views/promptPanel.js";
import { TwoPaneMenu, type TwoPanePane } from "./views/twoPaneMenu.js";

/** The grouped menu has room for the group list beside the entries. */
const TWO_PANE_COLUMNS = 72;
/** Holds the longest label of a context menu. */
const CONTEXT_MENU_WIDTH = 48;
/** A sentence about something the user asked for, kept a little longer. */
export const LONG_HINT_MS = 12_000;

export type OverlayKind = "help" | "chats" | "agents" | "menu" | "find" | "dialog" | "file" | "sidebar";

export type Overlay = {
  readonly kind: OverlayKind;
  readonly handle: OverlayHandle;
  readonly dialog?: Dialog;
  /** The chat it asks to stop. */
  stops?: string;
};

type MenuState = { readonly pages: readonly MenuPage[]; readonly view: ListView | TwoPaneMenu };

/** The rows a list inside a 90% overlay gives its content. */
export const overlayHeight = (terminalRows: number, minimum = 3): number => Math.max(minimum, terminalRows - 6);

export type OverlayChat = {
  readonly client: TuiClient;
  readonly screen: { readonly list: ListView; find(query: string): readonly ListRow[] };
};

export type OverlayContext = {
  readonly terminal: Terminal;
  readonly theme: Theme;
  readonly tui: {
    showOverlay(component: Component, options?: OverlayOptions): OverlayHandle;
    setFocus(component: Component | null): void;
    readonly finding: boolean;
    toggleFind(): void;
  };
  readonly keys: Keymap;
  readonly scrollbars: () => boolean;
  readonly wide: () => boolean;
  readonly tooSmall: () => boolean;
  readonly chat: () => OverlayChat | undefined;
  readonly over: () => boolean;
  readonly render: () => void;
  readonly settleFocus: (opening?: string) => void;
  readonly tell: (text: string, ms?: number) => void;
  readonly run: (step: () => Promise<void>) => void;
  readonly canEditFile: () => boolean;
  readonly editFile: (client: TuiClient, path: string) => void;
  readonly notesOf: (client: TuiClient) => ReviewNotes;
  readonly askComment: (client: TuiClient, file: ShownFile, first: number, last: number, notes: ReviewNotes, pages: readonly MenuPage[]) => void;
  readonly canChangeKeys: () => boolean;
};

type ShowBoxOptions = {
  place?: ScreenPlace | "drop-down";
  width?: SizeValue;
  maxHeight?: SizeValue;
  onMouse?: () => void;
  dialog?: Dialog;
  under?: readonly MenuPage[];
};

export function createAppOverlays(ctx: OverlayContext) {
  let overlay: Overlay | undefined;
  let under: readonly MenuPage[] | undefined;
  let menu: MenuState | undefined;
  let finder: ListView | undefined;
  let pressedInside = false;

  function showBox(kind: OverlayKind, title: string, content: Component & Partial<Focusable>, options: ShowBoxOptions = {}): OverlayHandle {
    const box = new BoxedOverlay(ctx.theme, title, content, options.onMouse);
    const place = options.place;
    const handle = ctx.tui.showOverlay(box, {
      maxHeight: options.maxHeight ?? "90%",
      visible: () => !ctx.tooSmall(),
      ...(typeof place === "object" ? { width: Math.min(CONTEXT_MENU_WIDTH, ctx.terminal.columns), col: place.x, row: place.y } : {
        width: options.width ?? "80%",
        ...(place === "drop-down" ? { anchor: "top-left" as const, offsetY: PROJECT_LINE_HEIGHT } : {}),
      }),
    });
    if (options.under !== undefined) under = options.under;
    overlay = { kind, handle, ...(options.dialog === undefined ? {} : { dialog: options.dialog }) };
    return handle;
  }

  function openChats(): void {
    const chat = ctx.chat();
    if (chat === undefined) return;
    if (ctx.wide()) return ctx.tui.setFocus(chat.screen.list);
    showBox("chats", "Enter: open  Esc: close", chat.screen.list, { width: "90%" });
  }

  /** A list in a window of its own. */
  function openList(kind: "agents" | "menu" | "find", hintText: string, list: ListView | TwoPaneMenu, place?: ScreenPlace | "drop-down", width: "80%" | "90%" = "80%"): void {
    showBox(kind, hintText, list, {
      ...(place === undefined ? {} : { place }),
      width,
      onMouse: () => { pressedInside = true; },
    });
  }

  function closeOverlay(): boolean {
    // The search box is the library's own overlay.
    const { finding } = ctx.tui;
    if (finding) ctx.tui.toggleFind();
    if (overlay === undefined) return finding;
    const { handle, stops } = overlay;
    overlay = undefined;
    menu = undefined;
    finder = undefined;
    under = undefined;
    handle.hide();
    // Leaving the question unanswered keeps the chat.
    const chat = ctx.chat();
    if (stops !== undefined && chat?.client.stopDecision()?.chatId === stops) chat.client.answerStop(false);
    return true;
  }

  function openDialog(model: Dialog, pages: readonly MenuPage[]): void {
    closeOverlay();
    const panel = new PromptPanel({ theme: ctx.theme, model, now: nodeTimers.now, maxHeight: () => overlayHeight(ctx.terminal.rows, 4) });
    showBox("dialog", "", panel, { width: "80%", dialog: model, under: pages });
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
        ctx.settleFocus();
      }
      ctx.render();
    };
    const toggleEntry = (entry: MenuEntry | undefined): void => {
      entry?.toggle?.();
      ctx.render();
    };
    const menuPage = (): MenuPage => pages[pages.length - 1]!;
    if (pages.length === 1 && page.panes !== undefined && page.panes() !== undefined && ctx.terminal.columns >= TWO_PANE_COLUMNS && page.at === undefined && page.dropDown !== true) {
      const paneRows = (): readonly TwoPanePane[] => (menuPage().panes?.() ?? []).map(pane => {
        const mark = pane.mark();
        return { id: pane.id, label: pane.label, ...(mark === undefined ? {} : { mark }), rows: menuRows(pane.entries()) };
      });
      const paneEntry = (paneId: string, id: string): MenuEntry | undefined =>
        menuPage().panes?.()?.find(pane => pane.id === paneId)?.entries().find(entry => entry.id === id);
      const twoPane = new TwoPaneMenu({
        theme: ctx.theme, title: page.title, scrollbars: ctx.scrollbars,
        height: () => overlayHeight(ctx.terminal.rows, 4),
        panes: paneRows,
        onOpenPane: (paneId, id) => { const entry = paneEntry(paneId, id); if (entry !== undefined) activate(entry); },
        onTogglePane: (paneId, id) => toggleEntry(paneEntry(paneId, id)),
        onMenuPane: (paneId, id, at) => {
          const next = paneEntry(paneId, id)?.menu?.();
          if (next !== undefined) openMenu([...pages, { ...next, at }]);
          ctx.render();
        },
        searchRows: () => menuRows(all()),
        onSearchOpen: id => { const entry = all().find(candidate => candidate.id === id); if (entry !== undefined) activate(entry); },
        onSearchToggle: id => toggleEntry(all().find(candidate => candidate.id === id)),
        onSearchMenu: (id, at) => {
          const next = all().find(candidate => candidate.id === id)?.menu?.();
          if (next !== undefined) openMenu([...pages, { ...next, at }]);
          ctx.render();
        },
      });
      menu = { pages, view: twoPane };
      openList("menu", "Up/Down: group  Tab: entries  Enter: open  Esc: close  Letters: filter", twoPane, undefined, "90%");
      refreshMenu();
      if (query !== "") twoPane.search(query);
      return;
    }
    const list = new ListView({
      theme: ctx.theme, scrollbars: ctx.scrollbars, title: page.title, empty: page.empty ?? "", filter: page.all === undefined ? true : { all: () => menuRows(all()) },
      ...(page.note === undefined ? {} : { note: width => noteLines(page.note!(), ctx.theme, width) }),
      onToggle: id => toggleEntry(all().find(candidate => candidate.id === id)),
      onMenu(id, at) {
        const next = all().find(candidate => candidate.id === id)?.menu?.();
        if (next !== undefined) openMenu([...pages, { ...next, at }]);
        ctx.render();
      },
      height: () => overlayHeight(ctx.terminal.rows),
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

  function openFile(client: TuiClient, path: string, pages: readonly MenuPage[]): void {
    void client.readFile(path).then(file => {
      if (ctx.over() || ctx.chat()?.client !== client || overlay !== undefined) return;
      if ("refused" in file) { ctx.tell(cleanLine(file.refused), LONG_HINT_MS); return; }
      // Only a server on this computer has the file where the editor looks.
      const edit = ctx.canEditFile();
      const view = createFileView({
        theme: ctx.theme, text: file.text, height: () => overlayHeight(ctx.terminal.rows), scrollbars: ctx.scrollbars,
        onKey: data => { if (data === "e" && edit) ctx.editFile(client, path); },
      });
      const title = `${cleanLine(path)}  ${edit ? "e: open in the editor  " : ""}Esc: back`;
      showBox("file", title, view, { width: "95%", maxHeight: "95%", under: pages });
      ctx.render();
    });
  }

  /** All edits of one changed file; n and p go to its neighbours. */
  function openChanges(client: TuiClient, path: string, pages: readonly MenuPage[], step = 0, source: ChangesSource = "chat"): void {
    const notes = ctx.notesOf(client);
    const file = shownFile(client, ctx.theme, path, notes, step, source);
    if (file === undefined) return ctx.tell(step > 0 ? "This is the last file." : step < 0 ? "This is the first file." : "This file has no changes any more.");
    closeOverlay();
    let picks: readonly Pickable[] = [];
    const now = (): ShownFile => shownFile(client, ctx.theme, file.path, notes, 0, source) ?? file;
    const view = new LinesView({
      theme: ctx.theme, scrollbars: ctx.scrollbars, height: () => overlayHeight(ctx.terminal.rows),
      lines: width => { const drawn = now().draw(width); ({ picks } = drawn); return drawn.lines; },
      picker: {
        picks: () => picks,
        onPick: (first, last) => { ctx.askComment(client, now(), first, last, notes, pages); ctx.render(); },
      },
      onKey: data => { if (data === "n") openChanges(client, file.path, pages, 1, source); else if (data === "p") openChanges(client, file.path, pages, -1, source); },
    });
    showBox("file", `${file.title}  Up/Down, Enter: comment on a line  Shift+Up/Down: on several  n/p: next, previous file  Esc: back`, view, { width: "95%", maxHeight: "95%", under: pages });
    ctx.render();
  }

  function openHelp(): void {
    const lines = (width: number): string[] => {
      const rows = ctx.keys.helpRows();
      const keyWidth = Math.max(...rows.map(([names]) => names.length)) + 2;
      if (width < keyWidth + 30) return rows.flatMap(([names, text]) => wrapTextWithAnsi(`${ctx.theme.bold(names)}: ${text}`, width));
      return rows.flatMap(([names, text]) => wrapTextWithAnsi(text, width - keyWidth)
        .map((line, index) => `${index === 0 ? ctx.theme.bold(names.padEnd(keyWidth)) : " ".repeat(keyWidth)}${line}`));
    };
    const view = new LinesView({ theme: ctx.theme, scrollbars: ctx.scrollbars, lines, height: () => overlayHeight(ctx.terminal.rows), onKey() {} });
    const keysTitle = COMMAND_COPY["panel.keyboardShortcuts"].label;
    const title = !ctx.canChangeKeys() || ctx.chat() === undefined ? keysTitle : `${keysTitle}  (change them: ${ctx.keys.name("menu")}, ${keysTitle})`;
    showBox("help", title, view, { width: "80%" });
  }

  function menuRows(entries: readonly MenuEntry[]) {
    return entries.map(({ toggle, ...entry }) => ({ ...entry, toggles: toggle !== undefined }));
  }

  function refreshMenu(): void {
    const page = menu?.pages[menu.pages.length - 1];
    if (menu !== undefined && page !== undefined) {
      if (menu.view instanceof TwoPaneMenu) menu.view.refresh();
      else menu.view.setRows(menuRows(page.entries()), page.current?.());
    }
    finder?.setRows(ctx.chat()?.screen.find("") ?? []);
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

  return {
    get overlay(): Overlay | undefined { return overlay; },
    set overlay(next: Overlay | undefined) { overlay = next; },
    get under(): readonly MenuPage[] | undefined { return under; },
    set under(next: readonly MenuPage[] | undefined) { under = next; },
    get menu(): MenuState | undefined { return menu; },
    get finder(): ListView | undefined { return finder; },
    set finder(next: ListView | undefined) { finder = next; },
    get pressedInside(): boolean { return pressedInside; },
    set pressedInside(next: boolean) { pressedInside = next; },
    showBox, openChats, openList, openMenu, openDialog, openFile, openChanges, openHelp, closeOverlay, menuBack, refreshMenu, askStop,
  };
}

export type AppOverlays = ReturnType<typeof createAppOverlays>;
