// Keyed literal argument editor — one labeled multiline
// textarea per argv entry. Values are DATA, never shell syntax: quotes,
// spaces, newlines, backslashes and Unicode pass through verbatim. Untouched
// rows keep the exact original string (CRLF / lone CR intact); rows the user
// edited read back with browser-normalized LF (documented contract).
// Browser-safe module: no node/vscode imports; the element factory is
// injectable so the shared fake DOM mounts the same code.

type ArgumentListElement = {
  tag: string;
  /** Buttons must never submit an enclosing form. */
  type?: string;
  id: string;
  className: string;
  textContent: string;
  value: string;
  title: string;
  dataset: Record<string, string>;
  disabled: boolean;
  append(...children: ArgumentListElement[]): void;
  appendChild(child: ArgumentListElement): ArgumentListElement;
  addEventListener(type: string, listener: () => void): void;
  focus(): void;
  remove(): void;
};

export type ArgumentListEditorOptions = {
  /** Element factory — defaults to the ambient document (browser bundle). */
  createElement?: (tag: string) => ArgumentListElement;
};

/** Anything that can hold the editor's root node (real or fake DOM). */
export type ArgumentListHost = {
  appendChild(child: unknown): unknown;
};

export type ArgumentListEditor = {
  /** Build the editor's DOM inside `container`. */
  mount(container: ArgumentListHost): void;
  /** Re-sync the rows to an exact incoming vector (prefill / host re-push). */
  update(args: readonly string[]): void;
  /** The exact ordered argv as currently edited (LF contract above). */
  read(): string[];
  /** Unmount every editor node. */
  dispose(): void;
};

type Row = {
  /** Stable key — reorder moves the key with the row, never renumbers. */
  key: number;
  /** Exact prefill string — returned verbatim until the user edits the row. */
  original: string;
  dirty: boolean;
  el: ArgumentListElement;
  textarea: ArgumentListElement;
  label: ArgumentListElement;
  up: ArgumentListElement;
  down: ArgumentListElement;
};

export function createArgumentListEditor(
  opts: ArgumentListEditorOptions = {},
): ArgumentListEditor {
  const create =
    opts.createElement ??
    ((tag: string) => document.createElement(tag) as unknown as ArgumentListElement);

  const h = (tag: string, cls?: string): ArgumentListElement => {
    const el = create(tag);
    if (cls !== undefined) el.className = cls;
    return el;
  };

  let rowsHost: ArgumentListElement | undefined;
  let addButton: ArgumentListElement | undefined;
  let rootEl: ArgumentListElement | undefined;
  let keySeq = 0;
  const rows: Row[] = [];

  function appendRow(value: string): Row {
    const key = keySeq++;
    const el = h("div", "arg-row");
    el.dataset.key = String(key);

    const head = h("div", "arg-row-head");
    const label = h("div", "arg-row-label");
    const up = h("button", "btn-secondary");
    up.type = "button";
    up.dataset.action = "up";
    up.title = "Move argument up";
    up.textContent = "↑";
    const down = h("button", "btn-secondary");
    down.type = "button";
    down.dataset.action = "down";
    down.title = "Move argument down";
    down.textContent = "↓";
    const remove = h("button", "btn-secondary");
    remove.type = "button";
    remove.dataset.action = "remove";
    remove.title = "Remove argument";
    remove.textContent = "Remove";
    head.append(label, up, down, remove);

    const textarea = h("textarea", "arg-input");
    textarea.id = `arg-input-${key}`;
    textarea.value = value;

    const row: Row = { key, original: value, dirty: false, el, textarea, label, up, down };
    textarea.addEventListener("input", () => {
      row.dirty = true; // first user edit ends the pristine contract
    });
    up.addEventListener("click", () => move(rows.indexOf(row), -1));
    down.addEventListener("click", () => move(rows.indexOf(row), 1));
    remove.addEventListener("click", () => removeAt(rows.indexOf(row)));

    el.append(head, textarea);
    rowsHost!.appendChild(el);
    rows.push(row);
    relabel();
    return row;
  }

  /** Labels reflect 1-based position; move buttons disable at the edges. */
  function relabel(): void {
    for (let i = 0; i < rows.length; i++) {
      rows[i].label.textContent = `Argument ${i + 1}`;
      rows[i].up.disabled = i === 0;
      rows[i].down.disabled = i === rows.length - 1;
    }
  }

  function move(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (index < 0 || target < 0 || target >= rows.length) return;
    const initiator = rows[index];
    [rows[index], rows[target]] = [rows[target], rows[index]];
    // Re-append in the new order so DOM order matches the vector (an
    // appendChild of an existing child is a move, preserving node identity
    // and therefore focus).
    for (const row of rows) rowsHost!.appendChild(row.el);
    relabel();
    initiator.textarea.focus(); // move preserves the initiating row's focus
  }

  function removeAt(index: number): void {
    if (index < 0 || index >= rows.length) return;
    const [gone] = rows.splice(index, 1);
    gone.el.remove();
    relabel();
    if (rows.length === 0) {
      addButton!.focus();
      return;
    }
    rows[Math.min(index, rows.length - 1)].textarea.focus(); // next, else previous
  }

  return {
    mount(host: ArgumentListElement): void {
      disposeInternal();
      rowsHost = h("div", "arg-rows");
      addButton = h("button", "btn-secondary");
      addButton.type = "button";
      addButton.dataset.role = "agent-args-add";
      addButton.dataset.action = "add";
      addButton.textContent = "Add argument";
      addButton.addEventListener("click", () => {
        appendRow("");
        rows[rows.length - 1].textarea.focus();
      });
      const help = h("div", "arg-help");
      help.textContent =
        "One argument per box — each value is passed to the command exactly as written. No quoting rules apply.";
      rootEl = h("div", "arg-list");
      rootEl.append(help, rowsHost, addButton);
      host.appendChild(rootEl);
    },
    update(args: readonly string[]): void {
      const common = Math.min(rows.length, args.length);
      for (let i = 0; i < common; i++) {
        rows[i].original = args[i];
        rows[i].dirty = false;
        rows[i].textarea.value = args[i];
      }
      for (let i = rows.length - 1; i >= args.length; i--) rows.splice(i, 1)[0].el.remove();
      for (let i = common; i < args.length; i++) appendRow(args[i]);
      relabel();
    },
    read(): string[] {
      return rows.map((row) => (row.dirty ? row.textarea.value : row.original));
    },
    dispose(): void {
      disposeInternal();
    },
  };

  function disposeInternal(): void {
    rows.length = 0;
    rootEl?.remove();
    rootEl = undefined;
    rowsHost = undefined;
    addButton = undefined;
  }
}
