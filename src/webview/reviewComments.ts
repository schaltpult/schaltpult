// Comments on the lines of "Review changes". The panel builds a file's nodes
// again when it changes, so the comments are in `ReviewNotes`, and this puts
// them back at their lines.

import { notePlace, REVIEW_NOTE_COPY, type NoteDraft, type NotedLine, type ReviewNote, type ReviewNotes } from "../presentation/reviewNotes.js";
import { h } from "./dom.js";
import { isImeComposing } from "./ime.js";
import { pressed } from "./shortcuts.js";

export type ReviewComments = {
  /** The nodes of this file are new. Returns a focus restore to run once the body is in the document. */
  attach(path: string, body: HTMLElement): (() => void) | undefined;
};

type Row = { readonly el: HTMLElement; readonly line: NotedLine };

const number = (el: Element | undefined): number | undefined => {
  const text = el?.textContent ?? "";
  return text === "" ? undefined : Number(text);
};

function rowsOf(diff: Element): Row[] {
  return [...diff.querySelectorAll<HTMLElement>(".diff-line")].map(el => {
    const [oldNo, newNo] = [...el.querySelectorAll(".diff-ln")].map(number);
    return {
      el,
      line: {
        op: el.dataset.op === "+" || el.dataset.op === "-" ? el.dataset.op : " ",
        text: el.querySelector(".diff-text")?.textContent ?? "",
        ...(oldNo === undefined ? {} : { oldNo }), ...(newNo === undefined ? {} : { newNo }),
      },
    };
  });
}

const sameLine = (a: NotedLine, b: NotedLine): boolean => a.op === b.op && a.text === b.text && a.oldNo === b.oldNo && a.newNo === b.newNo;

/** Where these lines stand in one of the diffs now. */
function find(diffs: readonly Row[][], lines: readonly NotedLine[]): readonly Row[] | undefined {
  for (const rows of diffs) {
    const at = rows.findIndex((_, start) => lines.every((line, i) => rows[start + i] !== undefined && sameLine(rows[start + i]!.line, line)));
    if (at !== -1) return rows.slice(at, at + lines.length);
  }
  return undefined;
}

export function createReviewComments(notes: ReviewNotes, changed: () => void): ReviewComments {
  /** The one open form. */
  let form: { el: HTMLElement; close(): void } | undefined;

  function noteNode(note: ReviewNote, placed: boolean): HTMLElement {
    const el = h("div", "review-comment");
    el.dataset.role = "review-comment";
    const text = h("p", "review-comment-text");
    text.textContent = placed ? note.text : `${notePlace(note)}: ${note.text}`;
    const remove = h("button", "btn-secondary");
    remove.type = "button";
    remove.textContent = REVIEW_NOTE_COPY.remove;
    remove.addEventListener("click", () => { notes.remove(note.id); el.remove(); changed(); });
    el.append(text, remove);
    return el;
  }

  /** Behind the last line and the comments that stand there already. */
  function putBelow(row: HTMLElement, el: HTMLElement): void {
    let last: Element = row;
    while (last.nextElementSibling?.classList.contains("review-comment") === true) last = last.nextElementSibling;
    last.after(el);
  }

  function openForm(draft: NoteDraft, rows: readonly Row[], place: (el: HTMLElement) => void, focus: boolean): void {
    form?.close();
    for (const { el } of rows) el.dataset.selected = "true";
    const el = h("div", "review-comment review-comment-form");
    el.dataset.role = "review-comment-form";
    const input = h("textarea") as HTMLTextAreaElement;
    input.placeholder = REVIEW_NOTE_COPY.placeholder;
    input.setAttribute("aria-label", REVIEW_NOTE_COPY.label);
    input.value = draft.text;
    const button = (label: string, className: string, run: () => void): HTMLElement => {
      const made = h("button", className);
      made.type = "button";
      made.textContent = label;
      made.addEventListener("click", run);
      return made;
    };
    const diff = rows[0]?.el.parentElement;
    const mine = {
      el,
      close() {
        el.remove();
        for (const row of rows) delete row.el.dataset.selected;
        if (form === mine) form = undefined;
      },
    };
    const done = (): void => { notes.setDraft(undefined); mine.close(); diff?.focus(); };
    const save = (): void => {
      const note = notes.add({ ...draft, text: input.value });
      if (note === undefined) return input.focus();
      const last = rows[rows.length - 1];
      if (last !== undefined) putBelow(last.el, noteNode(note, true));
      else el.before(noteNode(note, false));
      done();
      changed();
    };
    input.addEventListener("input", () => notes.setDraft({ ...draft, text: input.value }));
    el.addEventListener("keydown", (event: KeyboardEvent) => {
      event.stopPropagation(); // the keys of the diff and the panel's Escape
      if (isImeComposing(event)) return;
      if (event.key === "Escape") { event.preventDefault(); done(); }
      else if (pressed("saveComment", event)) { event.preventDefault(); save(); }
    });
    const actions = h("div", "review-comment-actions");
    actions.append(button(REVIEW_NOTE_COPY.save, "btn-primary", save), button(REVIEW_NOTE_COPY.cancel, "btn-secondary", done));
    el.append(input, actions);
    notes.setDraft(draft);
    form = mine;
    place(el);
    if (focus) input.focus();
  }

  function wire(path: string, diff: HTMLElement, rows: readonly Row[]): void {
    let from = -1;
    let to = -1;
    diff.tabIndex = 0;
    diff.setAttribute("aria-label", REVIEW_NOTE_COPY.hint);
    const chosen = (): readonly Row[] => rows.slice(Math.min(from, to), Math.max(from, to) + 1);
    const show = (): void => {
      form?.close();
      notes.setDraft(undefined);
      for (const row of rows) delete row.el.dataset.selected;
      for (const row of chosen()) row.el.dataset.selected = "true";
      rows[to]?.el.scrollIntoView?.({ block: "nearest" });
    };
    const moveForm = (): boolean => {
      const text = notes.draft()?.text ?? "";
      const picked = chosen();
      const last = picked[picked.length - 1];
      if (text === "" || last === undefined) return false;
      for (const row of rows) delete row.el.dataset.selected;
      rows[to]?.el.scrollIntoView?.({ block: "nearest" });
      openForm({ path, lines: picked.map(row => row.line), text }, picked, el => putBelow(last.el, el), false);
      return true;
    };
    const write = (): void => {
      const picked = chosen();
      const last = picked[picked.length - 1];
      if (last === undefined) return;
      const text = notes.draft()?.text ?? "";
      openForm({ path, lines: picked.map(row => row.line), text }, picked, el => putBelow(last.el, el), true);
    };
    diff.addEventListener("click", (event: MouseEvent) => {
      const target = event.target as Element | null;
      const row = target?.closest?.(".diff-line");
      const at = rows.findIndex(({ el }) => el === row);
      // A drag over the text selects it, for copying.
      if (at === -1 || (!event.shiftKey && document.getSelection?.()?.isCollapsed === false)) return;
      if (event.shiftKey) document.getSelection?.()?.removeAllRanges();
      if (!event.shiftKey || from === -1) from = at;
      to = at;
      for (const { el } of rows) delete el.dataset.selected;
      write();
    });
    diff.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.target !== diff || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        to = Math.max(0, Math.min(rows.length - 1, to + (event.key === "ArrowDown" ? 1 : -1)));
        if (!event.shiftKey || from === -1) from = to;
        if (!moveForm()) show();
      } else if (pressed("commentLines", event) && to !== -1) {
        event.preventDefault();
        write();
      }
    });
  }

  return {
    attach(path, body) {
      const diffs = [...body.querySelectorAll<HTMLElement>(".diff-unified")].map(diff => {
        const rows = rowsOf(diff);
        wire(path, diff, rows);
        return rows;
      });
      for (const note of notes.list()) {
        if (note.path !== path) continue;
        const last = find(diffs, note.lines)?.at(-1);
        if (last === undefined) body.prepend(noteNode(note, false)); // the agent changed these lines meanwhile
        else putBelow(last.el, noteNode(note, true));
      }
      const draft = notes.draft();
      if (draft?.path !== path) return;
      const rows = find(diffs, draft.lines) ?? [];
      const last = rows[rows.length - 1];
      const oldForm = form;
      const active: Element | null = oldForm !== undefined && oldForm.el.contains(document.activeElement) ? document.activeElement : null;
      const oldInput = oldForm?.el.querySelector<HTMLTextAreaElement>("textarea") ?? null;
      const selection = active !== null && oldInput !== null && active === oldInput
        ? [oldInput.selectionStart ?? oldInput.value.length, oldInput.selectionEnd ?? oldInput.value.length] as const
        : undefined;
      const activeText = active === null || active === oldInput ? undefined : active.textContent ?? undefined;
      openForm(draft, rows, el => { if (last === undefined) body.prepend(el); else putBelow(last.el, el); }, false);
      if (active === null || form === undefined) return;
      const next = form;
      return () => {
        const input = next.el.querySelector<HTMLTextAreaElement>("textarea");
        if (selection !== undefined && input !== null) {
          input.focus();
          input.setSelectionRange(selection[0], selection[1]);
          return;
        }
        const button = activeText === undefined
          ? undefined
          : [...next.el.querySelectorAll<HTMLElement>("button")].find(candidate => candidate.textContent === activeText);
        if (button !== undefined) button.focus();
        else input?.focus();
      };
    },
  };
}
