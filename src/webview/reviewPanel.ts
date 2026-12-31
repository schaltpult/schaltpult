// "Review changes": every file the displayed transcript's tools reported as
// changed, over the transcript, in the web app and in VS Code. With a `source`
// it lists what that has instead ("Uncommitted changes"). The diffs are
// the tool rows' own (toolDiff.ts), including VS Code's "Review diff" editor.

import { editTotals, failedEditsText, fileTotals, REVIEW_COPY, reviewChanges, reviewSummary, type ChangedFile, type ChangeReview, type FileEdit } from "../presentation/changeReview.js";
import { structuredChanges } from "../presentation/diffView.js";
import { allocateDomId } from "./domId.js";
import { h } from "./dom.js";
import { mountDiffRow } from "./toolDiff.js";
import type { ToolRowEnv, ToolRowItem } from "./toolRowTypes.js";
import { insertNotesLabel, REVIEW_NOTE_COPY, reviewNotesText, type ReviewNotes } from "../presentation/reviewNotes.js";
import { createReviewComments } from "./reviewComments.js";
import { createOverlayPanel, type OverlayPanel } from "./overlayPanel.js";
import { createWaitingBanner, type WaitingBanner } from "./waitingBanner.js";

/** More files than this start folded. */
const OPEN_FILES = 5;
/** A streaming tool patches its row many times a second. */
const REFRESH_MS = 250;

/** Changes from elsewhere than the transcript. */
export type ReviewSource = {
  readonly title: string;
  readonly scope: string;
  readonly empty: string;
  review(): ChangeReview;
  /** What there is to say about the list: why it is empty, or not whole. */
  note(): string;
  /** Reads the changes again; the panel does it when it opens. */
  readonly refresh: { readonly label: string; run(): void; busy(): boolean };
};

export type ReviewPanelEnv = {
  readonly source?: ReviewSource;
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
  /** With a path: unfold that file and go to it, once it is listed. */
  open(path?: string): void;
  close(): void;
  isOpen(): boolean;
  /** A tool row changed. */
  changed(): void;
  /** The transcript behind the panel holds an unanswered question. */
  setWaiting(waiting: boolean): void;
  dispose(): void;
};

type Section = { root: HTMLElement; signature: string; isOpen(): boolean; unfold(): void };
type ReviewRefs = { summary: HTMLElement; banner: WaitingBanner; list: HTMLElement; failed: HTMLElement; insert: HTMLElement; problem: HTMLElement; empty: HTMLElement; refresh?: HTMLButtonElement };

export function createReviewPanel(container: HTMLElement, env: ReviewPanelEnv): ReviewPanel {
  let panel!: OverlayPanel<ReviewRefs>;
  let waiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** What the user chose, by file; it outlives closing the panel. */
  const choices = new Map<string, boolean>();
  let sections = new Map<string, Section>();
  /** The headings of the worktrees, by their key. */
  let groups = new Map<string, HTMLElement>();
  /** The file to go to; the list can still be on its way. */
  let wanted: string | undefined;
  const comments = env.comments === undefined ? undefined : createReviewComments(env.comments.notes, notesChanged);

  function syncComments(): void {
    const refs = panel.refs;
    if (refs === undefined) return;
    const count = env.comments?.notes.list().length ?? 0;
    refs.insert.hidden = count === 0;
    refs.insert.textContent = insertNotesLabel(count);
  }

  function notesChanged(): void {
    if (panel.refs !== undefined) panel.refs.problem.hidden = true;
    syncComments();
  }

  function insertComments(): void {
    const refs = panel.refs;
    if (env.comments === undefined || refs === undefined) return;
    refs.problem.hidden = true;
    const { notes, insert } = env.comments;
    if (!insert(reviewNotesText(notes.list()))) {
      refs.problem.hidden = false;
      return;
    }
    notes.clear();
    panel.close();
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
    const diff = mountDiffRow(item, edit.diffIndex, env.row);
    // The file's heading already says this; an old path or a file type is news.
    const changes = structuredChanges(edit.block);
    if (changes?.every(change => !change.oldPath && (change.fileType === undefined || change.fileType === "text")) === true) {
      diff.querySelector(".diff-changes")?.remove();
    }
    diff.querySelector(".diff-path")?.remove();
    if (edit.only !== true) row.append(head, diff);
    else if (edit.title === "") row.append(diff);
    else {
      const note = h("p", "review-note");
      note.textContent = edit.title;
      row.append(note, diff);
    }
    return row;
  }

  function section(file: ChangedFile, open: boolean): { node: HTMLElement; isOpen(): boolean; unfold(): void; restoreFocus(): boolean } {
    const el = h("section", "review-file");
    el.dataset.path = file.shownPath;
    const heading = h(file.group === undefined ? "h3" : "h4", "review-file-heading");
    const toggle = h("button", "review-file-toggle");
    toggle.type = "button";
    const mark = h("span", "review-file-mark");
    mark.setAttribute("aria-hidden", "true");
    const kind = h("span", "review-file-kind");
    kind.textContent = file.kind;
    const path = h("span", "mono review-file-path");
    path.textContent = file.group?.path ?? file.shownPath;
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
    const choose = (next: boolean): void => {
      choices.set(file.shownPath, next);
      apply(next);
    };
    toggle.addEventListener("click", () => choose(body.hidden !== false));
    apply(open);
    return {
      node: el,
      isOpen: () => body.hidden === false,
      unfold: () => choose(true),
      restoreFocus() {
        if (restore === undefined) return false;
        restore();
        return true;
      },
    };
  }

  /** Files that did not change keep their nodes, and so scroll and focus. */
  function render(): void {
    const refs = panel.refs;
    if (refs === undefined) return;
    const { source } = env;
    const review = source === undefined ? reviewChanges(env.toolItems(), env.directory) : source.review();
    const note = source?.note() ?? "";
    refs.summary.textContent = review.files.length === 0 ? "" : reviewSummary(review);
    refs.failed.textContent = [note, failedEditsText(review.failed)].filter(text => text !== "").join(" ");
    refs.failed.hidden = refs.failed.textContent === "";
    refs.empty.hidden = note !== "";
    if (refs.refresh !== undefined) refs.refresh.setAttribute("aria-disabled", String(source?.refresh.busy() === true));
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
      const built = section(file, choices.get(file.shownPath) ?? (known?.isOpen() === true || review.files.length <= OPEN_FILES));
      const node = built.node;
      if (known !== undefined) known.root.replaceWith(node);
      const restored = built.restoreFocus();
      if (hadFocus && !restored) node.querySelector<HTMLElement>(".review-file-toggle")?.focus();
      next.set(file.shownPath, { root: node, signature, isOpen: built.isOpen, unfold: built.unfold });
    }
    for (const [path, old] of sections) if (!next.has(path)) old.root.remove();
    sections = next;
    arrange(refs.list, review.files);
    refs.list.dataset.empty = String(review.files.length === 0);
    syncComments();
    goToWanted();
  }

  /** Puts the files in their order, below the heading of their worktree. A
   * node in its place is not touched, for moving it would lose the focus. */
  function arrange(list: HTMLElement, files: readonly ChangedFile[]): void {
    const used = new Map<string, HTMLElement>();
    const order: HTMLElement[] = [];
    for (const { group, shownPath } of files) {
      if (group !== undefined && !used.has(group.key)) {
        const heading = groups.get(group.key) ?? h("h3", "review-group");
        if (heading.textContent !== group.title) heading.textContent = group.title;
        used.set(group.key, heading);
        order.push(heading);
      }
      order.push(sections.get(shownPath)!.root);
    }
    for (const [key, heading] of groups) if (!used.has(key)) heading.remove();
    groups = used;
    order.forEach((node, at) => { if (list.children[at] !== node) list.insertBefore(node, list.children[at] ?? null); });
  }

  function goToWanted(): void {
    if (wanted === undefined) return;
    const found = sections.get(wanted);
    // Not listed any more once the answer is there.
    if (found !== undefined || env.source?.refresh.busy() !== true) wanted = undefined;
    if (found === undefined) return;
    found.unfold();
    const before = found.root.previousElementSibling;
    (before?.classList.contains("review-group") === true ? before : found.root).scrollIntoView({ block: "start" });
    found.root.querySelector<HTMLElement>(".review-file-toggle")?.focus({ preventScroll: true });
  }

  function build(close: () => void): { root: HTMLElement; refs: ReviewRefs } {
    const el = h("div", "review-panel");
    el.dataset.role = "review-panel";
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", env.source?.title ?? REVIEW_COPY.title);
    const head = h("div", "review-head");
    const title = h("h2", "review-title");
    title.textContent = env.source?.title ?? REVIEW_COPY.title;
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
    let refresh: HTMLButtonElement | undefined;
    if (env.source !== undefined) {
      const { label, run, busy } = env.source.refresh;
      refresh = h("button", "btn-secondary review-refresh");
      refresh.type = "button";
      refresh.dataset.role = "review-refresh";
      refresh.textContent = label;
      refresh.addEventListener("click", () => { if (!busy()) run(); });
    }
    head.append(title, summary, insert, ...(refresh === undefined ? [] : [refresh]), back);
    const problem = h("p", "review-note review-problem");
    problem.setAttribute("role", "alert");
    problem.textContent = REVIEW_NOTE_COPY.full;
    problem.hidden = true;
    const banner = createWaitingBanner(waiting);
    const scope = h("p", "review-note");
    const about = env.source?.scope ?? REVIEW_COPY.scope;
    scope.textContent = comments === undefined ? about : `${about} ${REVIEW_NOTE_COPY.hint}`;
    const failed = h("p", "review-note");
    failed.setAttribute("role", "status");
    const list = h("div", "review-files");
    const empty = h("p", "review-empty");
    empty.textContent = env.source?.empty ?? REVIEW_COPY.empty;
    const scroller = h("div", "review-scroll");
    scroller.append(scope, failed, empty, list);
    el.append(head, banner.el, problem, scroller);
    return { root: el, refs: { summary, banner, list, failed, insert, problem, empty, ...(refresh === undefined ? {} : { refresh }) } };
  }

  panel = createOverlayPanel<ReviewRefs>({
    container,
    inert: env.transcript,
    build,
    onOpen: () => {
      env.source?.refresh.run();
      render();
    },
    onUnmount: () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      wanted = undefined;
      sections = new Map();
    },
    restoreFocus: env.restoreFocus,
  });

  function open(path?: string): void {
    const wasOpen = panel.isOpen();
    panel.open();
    panel.element?.querySelector<HTMLElement>("[data-role='review-back']")?.focus();
    if (path === undefined) return;
    wanted = path;
    if (wasOpen) env.source?.refresh.run();
    goToWanted();
  }

  return {
    open,
    close: panel.close,
    isOpen: panel.isOpen,
    changed() {
      if (!panel.isOpen() || timer !== undefined) return;
      timer = setTimeout(() => { timer = undefined; render(); }, REFRESH_MS);
    },
    setWaiting(next) {
      waiting = next;
      panel.refs?.banner.setWaiting(waiting);
    },
    dispose: panel.dispose,
  };
}
