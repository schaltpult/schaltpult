// The ⌘K / Ctrl+K command palette. One modal surface,
// one entry model and one active-option index. Host strings (project paths,
// conversation titles) reach the DOM through textContent; matches are
// highlighted with `<mark>` nodes built by the DOM, never with markup.
//
// The composition root owns the Escape stack, so this module never listens for
// Escape: it exposes close() and asks for it through onRequestClose.

import { COMMAND_COPY, SHARED_TERMS } from "../presentation/commandCopy.js";
import { isImeComposing } from "../webview/ime.js";
import { createModal } from "./modal.js";

type PaletteKind = "project" | "conversation" | "new-conversation" | "panel" | "theme";

export type PaletteEntry = {
  /** Stable and unique; the suffix is the value the activation path consumes. */
  id: string;
  kind: PaletteKind;
  title: string;
  /** Secondary text, shown after the title and matched only when the title
   * itself does not match. */
  detail?: string;
  /** Searchable aliases that are never shown. */
  keywords?: string;
};

type FuzzyMatch = {
  score: number;
  /** UTF-16 indices covered by the matched characters (both halves of a
   * surrogate pair). */
  positions: readonly number[];
};

const WORD_BOUNDARY = /[^\p{L}\p{N}]/u;

function codePointBefore(text: string, at: number): string {
  if (at <= 0) return "";
  const unit = text.charCodeAt(at - 1);
  if (unit >= 0xdc00 && unit <= 0xdfff && at >= 2) {
    const high = text.charCodeAt(at - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(at - 2, at);
  }
  return text[at - 1]!;
}

function isWordStart(text: string, at: number): boolean {
  return at === 0 || WORD_BOUNDARY.test(codePointBefore(text, at));
}

/** Case-insensitive subsequence match. Contiguous runs, word starts and an
 * early first match rank higher; null means "not a subsequence" or a weak
 * scattered match. A multi-run match is accepted only when every run starts
 * at a word boundary (acronym style). */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const needle = query.trim().toLowerCase();
  if (needle === "") return { score: 0, positions: [] };
  const haystack = text.toLowerCase();
  const contiguousAt = haystack.indexOf(needle);
  if (contiguousAt >= 0) {
    const spans: Array<{ start: number; length: number }> = [];
    let offset = 0;
    for (const char of needle) {
      spans.push({ start: contiguousAt + offset, length: char.length });
      offset += char.length;
    }
    return scoreMatch(haystack, spans, text);
  }
  // Acronym/initial style: every run starts at a word boundary; a run grows
  // only on the adjacent character, otherwise the next character starts a
  // new run at the earliest word start after the previous one.
  const spans: Array<{ start: number; length: number }> = [];
  let from = 0;
  for (const char of needle) {
    const previous = spans.length > 0 ? spans[spans.length - 1]! : undefined;
    if (previous !== undefined && haystack.startsWith(char, previous.start + previous.length)) {
      spans.push({ start: previous.start + previous.length, length: char.length });
      from = previous.start + previous.length + char.length;
      continue;
    }
    let at = from;
    let found = -1;
    while (at < haystack.length) {
      const index = haystack.indexOf(char, at);
      if (index < 0) break;
      if (isWordStart(haystack, index)) {
        found = index;
        break;
      }
      at = index + char.length;
    }
    if (found < 0) return null;
    spans.push({ start: found, length: char.length });
    from = found + char.length;
  }
  return scoreMatch(haystack, spans, text);
}

/** Maps lower-cased UTF-16 indices back to the original text's UTF-16 units;
 * lower-casing can expand one character into several code units (İ → i̇). */
function originalPositions(text: string, positions: readonly number[]): number[] {
  if (positions.length === 0) return [];
  const sources: number[][] = [];
  let offset = 0;
  for (const char of text) {
    const units = Array.from({ length: char.length }, (_, unit) => offset + unit);
    const loweredLength = char.toLowerCase().length;
    for (let unit = 0; unit < loweredLength; unit += 1) sources.push(units);
    offset += char.length;
  }
  const marked = new Set<number>();
  for (const position of positions) {
    for (const unit of sources[position] ?? []) marked.add(unit);
  }
  return [...marked].sort((a, b) => a - b);
}

function scoreMatch(haystack: string, spans: readonly { start: number; length: number }[], text: string): FuzzyMatch {
  // Contiguity dominates: a run of adjacent characters is a stronger signal
  // than a word start, so a dashed-out pattern never beats a contiguous one.
  let score = spans.length;
  for (let index = 0; index < spans.length; index += 1) {
    const span = spans[index]!;
    if (isWordStart(haystack, span.start)) score += 3;
    const previous = spans[index - 1];
    if (previous !== undefined && previous.start + previous.length === span.start) score += 8;
  }
  const positions: number[] = [];
  for (const span of spans) {
    for (let unit = 0; unit < span.length; unit += 1) positions.push(span.start + unit);
  }
  return { score: score - spans[0]!.start, positions: originalPositions(text, positions) };
}

type RankedEntry = {
  entry: PaletteEntry;
  /** 0 = the title matched, 1 = only the secondary text did. */
  tier: 0 | 1;
  /** Which string the positions index; keywords are never shown. */
  field: "title" | "detail" | "keywords";
  score: number;
  match: FuzzyMatch;
};

/** Titles first, then secondary text (detail, then keywords). Within a tier,
 * the best score wins and the provider order breaks ties. */
export function rankEntries(entries: readonly PaletteEntry[], query: string): RankedEntry[] {
  if (query.trim() === "") {
    return entries.map(entry => ({
      entry,
      tier: 0,
      field: "title" as const,
      score: 0,
      match: { score: 0, positions: [] },
    }));
  }
  const ranked: Array<RankedEntry & { index: number }> = [];
  for (const [index, entry] of entries.entries()) {
    const title = fuzzyMatch(query, entry.title);
    if (title !== null) {
      ranked.push({ entry, tier: 0, field: "title", score: title.score, match: title, index });
      continue;
    }
    const secondary: Array<{ field: "detail" | "keywords"; match: FuzzyMatch }> = [];
    const detail = fuzzyMatch(query, entry.detail ?? "");
    if (detail !== null) secondary.push({ field: "detail", match: detail });
    const keywords = fuzzyMatch(query, entry.keywords ?? "");
    if (keywords !== null) secondary.push({ field: "keywords", match: keywords });
    const best = secondary.sort((a, b) => b.match.score - a.match.score)[0];
    if (best !== undefined) {
      ranked.push({ entry, tier: 1, field: best.field, score: best.match.score, match: best.match, index });
    }
  }
  ranked.sort((a, b) => a.tier - b.tier || b.score - a.score || a.index - b.index);
  return ranked.map(({ index: _index, ...rest }) => rest);
}

const KIND_LABELS: Readonly<Record<PaletteKind, string>> = {
  project: "Project",
  conversation: SHARED_TERMS.panels.chat,
  "new-conversation": COMMAND_COPY["chat.new"].short,
  panel: "Panel",
  theme: COMMAND_COPY["panel.theme"].label,
};

type CommandPaletteOptions = {
  /** Read on every open and after every keystroke: the caller's facts move. */
  entries: () => readonly PaletteEntry[];
  /** The caller may leave the palette open; the activation path decides. */
  onActivate: (entry: PaletteEntry) => void;
  /** Backdrop click and the palette's own close requests. */
  onRequestClose: () => void;
};

type CommandPalette = {
  /** It lives outside the shell. */
  dispose(): void;
  readonly element: HTMLElement;
  open(): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
};

const OPTION_PREFIX = "palette-option-";
const MAX_RESULTS = 50;

/** Splits `text` into plain runs and marked runs; the positions come from the
 * scorer, so a hostile title can only ever become text. */
function appendHighlighted(doc: Document, node: HTMLElement, text: string, positions: readonly number[]): void {
  if (positions.length === 0) {
    node.textContent = text;
    return;
  }
  const marked = new Set(positions);
  let start = 0;
  let inMark = marked.has(0);
  for (let index = 1; index <= text.length; index += 1) {
    const next = index < text.length && marked.has(index);
    if (index < text.length && next === inMark) continue;
    const piece = text.slice(start, index);
    if (inMark) {
      const mark = doc.createElement("mark");
      mark.textContent = piece;
      node.append(mark);
    } else {
      node.append(doc.createTextNode(piece));
    }
    start = index;
    inMark = next;
  }
}

export function createCommandPalette(options: CommandPaletteOptions): CommandPalette {
  const doc = document;
  let input: HTMLInputElement;
  const modal = createModal({
    role: "dialog",
    backdropClassName: "palette-backdrop",
    backdropRole: "palette",
    dialogClassName: "palette",
    ariaLabel: "Command palette",
    preloaded: true,
    onRequestClose: () => options.onRequestClose(),
    tabStops: () => [input],
  });

  input = doc.createElement("input");
  input.type = "text";
  input.id = "palette-input";
  input.className = "palette-input";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "palette-listbox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-label", "Search commands");
  input.placeholder = "Search commands…";
  input.autocomplete = "off";
  input.spellcheck = false;

  const list = doc.createElement("ul");
  list.id = "palette-listbox";
  list.className = "palette-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Commands");

  const empty = doc.createElement("p");
  empty.className = "palette-empty";
  empty.hidden = true;
  empty.setAttribute("role", "status");
  empty.textContent = "No matching commands.";

  modal.dialog.append(input, list, empty);

  let active = 0;
  let ranked: readonly RankedEntry[] = [];

  function optionNodes(): HTMLElement[] {
    return Array.from(list.children) as HTMLElement[];
  }

  function setActive(index: number): void {
    const nodes = optionNodes();
    if (nodes.length === 0) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    active = ((index % nodes.length) + nodes.length) % nodes.length;
    for (const [position, node] of nodes.entries()) {
      node.setAttribute("aria-selected", position === active ? "true" : "false");
    }
    const current = nodes[active]!;
    input.setAttribute("aria-activedescendant", current.id);
    if (typeof current.scrollIntoView === "function") current.scrollIntoView({ block: "nearest" });
  }

  function render(): void {
    ranked = rankEntries(options.entries(), input.value).slice(0, MAX_RESULTS);
    const nodes = ranked.map((match, index) => {
      const item = doc.createElement("li");
      item.className = "palette-option";
      item.id = `${OPTION_PREFIX}${index}`;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");
      item.dataset.kind = match.entry.kind;

      const title = doc.createElement("span");
      title.className = "palette-title";
      appendHighlighted(doc, title, match.entry.title, match.field === "title" ? match.match.positions : []);
      item.append(title);

      if (match.entry.detail !== undefined && match.entry.detail !== "") {
        const detail = doc.createElement("span");
        detail.className = "palette-detail";
        appendHighlighted(doc, detail, match.entry.detail, match.field === "detail" ? match.match.positions : []);
        item.append(detail);
      }

      const kindLabel = KIND_LABELS[match.entry.kind];
      // A title that already repeats its category ("Theme: …") needs no chip.
      const titleCarriesKind = match.entry.title.trimStart().toLowerCase().startsWith(`${kindLabel.toLowerCase()}:`);
      if (!titleCarriesKind) {
        const kind = doc.createElement("span");
        kind.className = "palette-kind";
        kind.textContent = kindLabel;
        item.append(kind);
      }

      item.addEventListener("click", () => options.onActivate(match.entry));
      return item;
    });
    list.replaceChildren(...nodes);
    empty.hidden = nodes.length > 0;
    setActive(0);
    if (nodes.length === 0) input.removeAttribute("aria-activedescendant");
  }

  function activate(index: number): void {
    const match = ranked[index];
    if (match !== undefined) options.onActivate(match.entry);
  }

  input.addEventListener("input", () => {
    active = 0;
    render();
  });

  input.addEventListener("keydown", event => {
    if (isImeComposing(event)) return;
    const key = event.key;
    if (key === "ArrowDown") {
      event.preventDefault();
      setActive(active + 1);
    } else if (key === "ArrowUp") {
      event.preventDefault();
      setActive(active - 1);
    } else if (key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (key === "End") {
      event.preventDefault();
      setActive(optionNodes().length - 1);
    } else if (key === "Enter") {
      event.preventDefault();
      activate(active);
    }
  });

  return {
    dispose: () => modal.element.remove(),
    element: modal.element,
    open() {
      if (modal.isOpen()) return;
      input.value = "";
      render();
      modal.open();
      input.focus();
    },
    close(restoreFocus = true) {
      if (!modal.isOpen()) return;
      list.replaceChildren();
      ranked = [];
      empty.hidden = true;
      input.value = "";
      input.removeAttribute("aria-activedescendant");
      modal.close(restoreFocus);
    },
    isOpen() {
      return modal.isOpen();
    },
  };
}
