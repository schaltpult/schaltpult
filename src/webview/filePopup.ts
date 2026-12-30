// The files the message box offers after an `@`. It looks and works like the
// popup of the slash commands; the two never show together.

import type { FilesEntryView } from "../files/contract.js";
import { applyFileMatch, createFileMatcher, typedFilePath, type FileMatch, type FileMatcher } from "../presentation/fileReferences.js";
import { createListboxPopup, stepListboxKey } from "./composerListbox.js";
import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { h } from "./dom.js";
import { isImeComposing } from "./ime.js";

export type FilePopup = {
  readonly open: boolean;
  /** True when the key belonged to the popup. */
  handleKeydown(event: KeyboardEvent): boolean;
  /** The text or the caret changed. */
  refresh(): void;
  /** The connection is there (again): ask what could not be asked. */
  connected(): void;
  /** The host's answer to `request`. */
  listing(path: string, entries: readonly FilesEntryView[]): void;
  close(): void;
  dispose(): void;
};

let nextId = 0;

export function createFilePopup(env: {
  readonly input: HTMLTextAreaElement;
  anchor(): { parent: HTMLElement; ref: HTMLElement } | null;
  /** Ask the host for one directory; false without a connection. */
  request(path: string): boolean;
  /** The chosen file is in the text now. */
  changed(): void;
  popupOpened(): void;
  popupClosed(): void;
}): FilePopup {
  const { input } = env;
  const idPrefix = `file-opt-${++nextId}`;
  let disposed = false;
  let matches: readonly FileMatch[] = [];
  let active = 0;
  /** Only the newest question counts. */
  let turn = 0;
  let matcher: FileMatcher | undefined;
  /** Listings of the token being typed; the next token asks again. */
  let listings = new Map<string, Promise<readonly FilesEntryView[]>>();
  /** The connection was missing for the token being typed. */
  let refused = false;
  let waiting = new Map<string, (entries: readonly FilesEntryView[]) => void>();

  function list(path: string): Promise<readonly FilesEntryView[]> {
    const known = listings.get(path);
    if (known !== undefined) return known;
    const asked = new Promise<readonly FilesEntryView[]>(resolve => {
      waiting.set(path, resolve);
      if (env.request(path)) return;
      waiting.delete(path);
      resolve([]);
      refused = true;
    });
    // Without a connection there is no answer to keep.
    if (waiting.has(path)) listings.set(path, asked);
    return asked;
  }

  const typed = (): string | undefined => {
    const at = input.selectionStart ?? input.value.length;
    return at === (input.selectionEnd ?? at) ? typedFilePath(input.value.slice(0, at)) : undefined;
  };

  function hide(): void {
    if (!listbox.open) return;
    matches = [];
    listbox.hide();
  }

  /** The token is done or given up. */
  function close(): void {
    turn++;
    hide();
    matcher = undefined;
    refused = false;
    listings = new Map();
    waiting = new Map();
  }

  function render(): void {
    listbox.show(matches, active);
  }

  function refresh(): void {
    if (disposed) return;
    const path = typed();
    if (path === undefined) return close();
    const mine = ++turn;
    matcher ??= createFileMatcher(list);
    void matcher(path).then(found => {
      if (disposed || mine !== turn || typed() !== path) return;
      matches = found;
      active = 0;
      if (matches.length === 0) hide();
      else render();
    });
  }

  function choose(match: FileMatch): void {
    const path = typed();
    if (disposed || path === undefined) return close();
    const next = applyFileMatch(input.value, input.selectionStart ?? input.value.length, path, match);
    input.value = next.text;
    input.setSelectionRange(next.cursor, next.cursor);
    if (!match.directory) close();
    env.changed(); // goes on inside a chosen directory
  }

  const listbox = createListboxPopup<FileMatch>({
    role: "file-popup",
    ariaLabel: COMMAND_COPY["panel.files"].label,
    idPrefix,
    input: () => input,
    anchor: () => env.anchor(),
    ariaSelected: true,
    row: (match) => {
      const name = h("span", "slash-name");
      name.textContent = match.name;
      return [name];
    },
    choose: (match) => choose(match),
    onOpened: () => env.popupOpened(),
    onClosed: () => env.popupClosed(),
  });

  return {
    get open() { return listbox.open; },
    handleKeydown(event) {
      if (disposed || !listbox.open || isImeComposing(event)) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        active = stepListboxKey(event.key, active, matches.length) ?? active;
        render();
        return true;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !event.altKey)) {
        event.preventDefault();
        choose(matches[active]!);
        return true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        return true;
      }
      return false;
    },
    refresh,
    connected() {
      if (!refused) return;
      refused = false;
      refresh();
    },
    listing(path, entries) {
      waiting.get(path)?.(entries);
      waiting.delete(path);
    },
    close,
    dispose() {
      if (disposed) return;
      close();
      disposed = true;
    },
  };
}
