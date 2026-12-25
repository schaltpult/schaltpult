// "Review changes": every file the displayed transcript's tools reported as
// changed, over the transcript, in the web app and in VS Code. The diffs are
// the tool rows' own (toolDiff.ts), including VS Code's "Review diff" editor.

import { editTotals, failedEditsText, fileTotals, REVIEW_COPY, reviewChanges, reviewSummary, type ChangedFile, type FileEdit } from "../presentation/changeReview.js";
import { structuredChanges } from "../presentation/diffView.js";
import { allocateDomId } from "./domId.js";
import { h } from "./dom.js";
import { mountDiffRow, type DiffSurface } from "./toolDiff.js";
import type { ToolRowEnv, ToolRowItem } from "./toolRowTypes.js";
import { insertNotesLabel, REVIEW_NOTE_COPY, reviewNotesText, type ReviewNotes } from "../presentation/reviewNotes.js";
import { createReviewComments } from "./reviewComments.js";
import { createWaitingBanner, type WaitingBanner } from "./waitingBanner.js";

/** More files than this start folded. */
const OPEN_FILES = 5;
/** A streaming tool patches its row many times a second. */
const REFRESH_MS = 250;

export type ReviewPanelEnv = {
  /** Every tool row in transcript order, also folded and hidden ones. */
  toolItems(): readonly object[];
  directory: string | undefined;
  /** For the diff rows; `emit` carries only "Review diff". */
  row: ToolRowEnv;
  /** Comments on lines, for the message box; absent where there is none. */
  comments?: {
    readonly notes: ReviewNotes;
    /** Put the text into the message box; false when it cannot take it. */
    insert(text: string): boolean;
  };
  /** The panel covers this and takes it out of the tab order. */
  transcript: HTMLElement;
  /** Where the focus goes when the panel closes. */
  restoreFocus(): void;
};

export type ReviewPanel = {
  open(): void;
  close(): void;
  isOpen(): boolean;
  /** A tool row changed. */
  changed(): void;
  /** The transcript behind the panel holds an unanswered question. */
  setWaiting(waiting: boolean): void;
  dispose(): void;
};

type Section = { root: HTMLElement; signature: string };

export function createReviewPanel(container: HTMLElement, env: ReviewPanelEnv): ReviewPanel {
  let root: HTMLElement | undefined;
  let waiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refs: { summary: HTMLElement; banner: WaitingBanner; list: HTMLElement; failed: HTMLElement; insert: HTMLElement; problem: HTMLElement } | undefined;
  /** What the user chose, by file; it outlives closing the panel. */
  const choices = new Map<string, boolean>();
  let sections = new Map<string, Section>();
  const comments = env.comments === undefined ? undefined : createReviewComments(env.comments.notes, syncComments);

  function syncComments(): void {
    if (refs === undefined) return;
    const count = env.comments?.notes.list().length ?? 0;
    refs.insert.hidden = count === 0;
    refs.insert.textContent = insertNotesLabel(count);
    refs.problem.hidden = true;
  }

  function insertComments(): void {
    if (env.comments === undefined || refs === undefined) return;
    const { notes, insert } = env.comments;
    if (!insert(reviewNotesText(notes.list()))) {
      refs.problem.hidden = false;
      return;
    }
    notes.clear();
    close();
  }

  /** Hidden without a counted line: a deleted or binary file has no kept diff. */
  function counts({ added, removed }: { added: number; removed: number }): HTMLElement {
    const el = h("span", "tool-diffstat");
    el.hidden = added + removed === 0;
    el.setAttribute("role", "img");
    el.setAttribute("aria-label", `${added} added, ${removed} removed`);
    const plus = h("span", "diffstat-add tnum");
    plus.textContent = `+${added}`;
    const minus = h("span", "diffstat-del tnum");
    minus.textContent = `−${removed}`;
    el.append(plus, minus);
    return el;
  }

  function editNode(edit: FileEdit): HTMLElement {
    // The class gives the diff the look it has in its tool row.
    const row = h("div", "row tool review-edit");
    const head = h("div", "review-edit-head");
    const title = h("span", "review-edit-title");
    title.textContent = edit.title;
    title.title = edit.title;
    head.append(title, counts(editTotals(edit)));
    if (edit.running) {
      const state = h("span", "acp-chip");
      state.textContent = "running";
      head.append(state);
    }
    // The host's commands name a diff by its place in the tool's list.
    const diffs: unknown[] = [];
    diffs[edit.diffIndex] = edit.block;
    const item: ToolRowItem = { id: edit.itemId, toolCallId: edit.toolCallId, diffs };
    const surface: DiffSurface = { states: new Map(), viewers: new Map(), deadlines: new Map(), apply: () => {} };
    const diff = mountDiffRow(item, edit.diffIndex, env.row, surface);
    // The file's heading already says this; an old path or a file type is news.
    const changes = structuredChanges(edit.block);
    if (changes?.every(change => !change.oldPath && (change.fileType === undefined || change.fileType === "text")) === true) {
      diff.querySelector(".diff-changes")?.remove();
    }
    diff.querySelector(".diff-path")?.remove();
    row.append(head, diff);
    return row;
  }

  function section(file: ChangedFile, open: boolean): { node: HTMLElement; restoreFocus(): boolean } {
    const el = h("section", "review-file");
    el.dataset.path = file.shownPath;
    const heading = h("h3", "review-file-heading");
    const toggle = h("button", "review-file-toggle");
    toggle.type = "button";
    const mark = h("span", "review-file-mark");
    mark.setAttribute("aria-hidden", "true");
    const kind = h("span", "review-file-kind");
    kind.textContent = file.kind;
    const path = h("span", "mono review-file-path");
    path.textContent = file.shownPath;
    path.title = file.path;
    toggle.append(mark, path, kind, counts(fileTotals(file)));
    heading.append(toggle);
    const body = h("div", "review-file-body");
    body.id = allocateDomId("review-file");
    toggle.setAttribute("aria-controls", body.id);
    el.append(heading, body);
    let mounted = false;
    let restore: (() => void) | undefined;
    const apply = (next: boolean): void => {
      toggle.setAttribute("aria-expanded", String(next));
      mark.textContent = next ? "▾" : "▸";
      body.hidden = !next;
      if (!next || mounted) return;
      mounted = true;
      for (const edit of file.edits) body.append(editNode(edit));
      restore = comments?.attach(file.shownPath, body);
    };
    toggle.addEventListener("click", () => {
      const next = body.hidden !== false;
      choices.set(file.shownPath, next);
      apply(next);
    });
    apply(open);
    return {
      node: el,
      restoreFocus() {
        if (restore === undefined) return false;
        restore();
        return true;
      },
    };
  }

  /** Files that did not change keep their nodes, and so scroll and focus. */
  function render(): void {
    if (refs === undefined) return;
    const review = reviewChanges(env.toolItems(), env.directory);
    refs.summary.textContent = review.files.length === 0 ? "" : reviewSummary(review);
    refs.failed.textContent = failedEditsText(review.failed);
    refs.failed.hidden = review.failed === 0;
    refs.banner.setWaiting(waiting);
    const next = new Map<string, Section>();
    for (const file of review.files) {
      const signature = JSON.stringify([file.kind, file.edits]);
      const known = sections.get(file.shownPath);
      if (known?.signature === signature) {
        next.set(file.shownPath, known);
        continue;
      }
      const hadFocus = known !== undefined && known.root.contains(document.activeElement);
      const built = section(file, choices.get(file.shownPath) ?? review.files.length <= OPEN_FILES);
      const node = built.node;
      if (known !== undefined) known.root.replaceWith(node);
      else refs.list.append(node);
      const restored = built.restoreFocus();
      if (hadFocus && !restored) node.querySelector<HTMLElement>(".review-file-toggle")?.focus();
      next.set(file.shownPath, { root: node, signature });
    }
    for (const [path, old] of sections) if (!next.has(path)) old.root.remove();
    sections = next;
    refs.list.dataset.empty = String(review.files.length === 0);
    syncComments();
  }

  function build(): HTMLElement {
    const el = h("div", "review-panel");
    el.dataset.role = "review-panel";
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", REVIEW_COPY.title);
    const head = h("div", "review-head");
    const title = h("h2", "review-title");
    title.textContent = REVIEW_COPY.title;
    const summary = h("span", "review-summary tnum");
    summary.dataset.role = "review-summary";
    const back = h("button", "btn-secondary review-back");
    back.type = "button";
    back.dataset.role = "review-back";
    back.textContent = REVIEW_COPY.back;
    back.addEventListener("click", close);
    const insert = h("button", "btn-primary review-insert");
    insert.type = "button";
    insert.dataset.role = "review-insert";
    insert.addEventListener("click", insertComments);
    head.append(title, summary, insert, back);
    const problem = h("p", "review-note review-problem");
    problem.setAttribute("role", "alert");
    problem.textContent = REVIEW_NOTE_COPY.full;
    problem.hidden = true;
    const banner = createWaitingBanner(waiting);
    const scope = h("p", "review-note");
    scope.textContent = comments === undefined ? REVIEW_COPY.scope : `${REVIEW_COPY.scope} ${REVIEW_NOTE_COPY.hint}`;
    const failed = h("p", "review-note");
    const list = h("div", "review-files");
    const empty = h("p", "review-empty");
    empty.textContent = REVIEW_COPY.empty;
    const scroller = h("div", "review-scroll");
    scroller.append(scope, failed, empty, list);
    el.append(head, banner.el, problem, scroller);
    el.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation(); // not also the shell's Escape
      close();
    });
    refs = { summary, banner, list, failed, insert, problem };
    return el;
  }

  function open(): void {
    if (root === undefined) {
      root = build();
      render();
      container.append(root);
      env.transcript.setAttribute("inert", "");
    }
    root.querySelector<HTMLElement>("[data-role='review-back']")?.focus();
  }

  function unmount(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    root?.remove();
    root = undefined;
    refs = undefined;
    sections = new Map();
    env.transcript.removeAttribute("inert");
  }

  function close(): void {
    if (root === undefined) return;
    unmount();
    env.restoreFocus();
  }

  return {
    open, close,
    isOpen: () => root !== undefined,
    changed() {
      if (root === undefined || timer !== undefined) return;
      timer = setTimeout(() => { timer = undefined; render(); }, REFRESH_MS);
    },
    setWaiting(next) {
      waiting = next;
      refs?.banner.setWaiting(waiting);
    },
    dispose: unmount,
  };
}
