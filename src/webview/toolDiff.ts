// The tool row's diff rendering: structured and captured diffs, the inline
// viewers and the keyed host-driven viewer state. Split from toolRow.ts
// unchanged.

import { type DisclosureKey } from "./viewPreferences.js";
import { lineDiff, type DiffLine, type LineDiffResult } from "./lineDiff.js";
import { h } from "./dom.js";
import { basename } from "../util/format.js";
import { fieldsOf, isObjectLike, isPlainObject } from "../util/guards.js";
import { mountDisclosure } from "./toolDisclosure.js";
import type { DiffViewState, ToolRowEnv, ToolRowItem } from "./toolRowTypes.js";

// Only the viewer's own states; refusal sentences come from the catalog (4F).
const DIFF_STATUS: Record<string, string> = {
  loading: "Loading captured diff…",
  ready: "Captured diff shown. Content is from the time of the tool call.",
};

/** Shown instead of an inline body when either side is over the line cap. */
const DIFF_TOO_LARGE = "Diff too large to show inline";

/** The reason of a refusal the row decided itself (the host never answered). */
export const DIFF_LOCAL_TIMEOUT = "timeout";

/** The viewer's own state text. A host refusal is a chat message in the bar (4F):
 * the row keeps its retryable state and shows no second copy of the sentence.
 * A timeout has no host message, so the row says it itself. */
function diffStatusText(state: DiffViewState): string {
  if (state.state === "refused") {
    return state.reason === DIFF_LOCAL_TIMEOUT ? "Captured diff unavailable. Try Review diff again." : "";
  }
  return DIFF_STATUS[state.state] ?? "";
}

/** One text-only line row: old number | new number | op | text. The op column
 * keeps the sign visible in forced colors, where the tint is dropped. */
function diffLineNode(line: DiffLine): HTMLElement {
  const row = h("div", "diff-line");
  row.dataset.op = line.op;
  const oldNo = h("span", "diff-ln tnum");
  oldNo.textContent = line.oldNo === undefined ? "" : String(line.oldNo);
  const newNo = h("span", "diff-ln tnum");
  newNo.textContent = line.newNo === undefined ? "" : String(line.newNo);
  const op = h("span", "diff-op");
  op.textContent = line.op;
  const text = h("span", "diff-text");
  text.textContent = line.text;
  row.append(oldNo, newNo, op, text);
  return row;
}

function appendUnified(pre: HTMLElement, result: LineDiffResult): void {
  for (const [i, hunk] of result.hunks.entries()) {
    if (i > 0) {
      const sep = h("div", "diff-hunk-sep");
      sep.textContent = "⋯";
      sep.setAttribute("aria-hidden", "true");
      pre.appendChild(sep);
    }
    for (const line of hunk.lines) pre.appendChild(diffLineNode(line));
  }
}

function mountUnified(): HTMLPreElement {
  return h("pre", "diff-unified");
}

type StructuredHunkLine = { op: " " | "+" | "-"; text: string; oldNo?: number; newNo?: number };
type StructuredHunk = { header?: string; lines: StructuredHunkLine[] };
type StructuredFile = { path?: string; oldPath?: string; operation?: string; hunks: StructuredHunk[] };
type StructuredChange = { operation?: string; label?: string; path?: string; oldPath?: string; fileType?: string };

/** The raw diff entry at `index`, `undefined` when the item has no such entry. */
export function diffAt(item: ToolRowItem, index: number): unknown {
  const diffs: readonly unknown[] = Array.isArray(item.diffs) ? item.diffs : [];
  return diffs[index];
}

function structuredChanges(d: Record<string, unknown>): StructuredChange[] | undefined {
  if (!Array.isArray(d.changes)) return undefined;
  return d.changes.filter((entry): entry is StructuredChange =>
    isPlainObject(entry));
}

function structuredFiles(d: Record<string, unknown>): StructuredFile[] {
  if (!Array.isArray(d.files)) return [];
  const out: StructuredFile[] = [];
  for (const entry of d.files) {
    if (!isPlainObject(entry)) continue;
    const file = entry;
    const hunks: StructuredHunk[] = [];
    if (Array.isArray(file.hunks)) {
      for (const rawHunk of file.hunks) {
        if (!isPlainObject(rawHunk)) continue;
        const hunk = rawHunk;
        const lines: StructuredHunkLine[] = [];
        if (Array.isArray(hunk.lines)) {
          for (const rawLine of hunk.lines) {
            if (!isPlainObject(rawLine)) continue;
            const line = rawLine;
            if ((line.op !== " " && line.op !== "+" && line.op !== "-") || typeof line.text !== "string") continue;
            lines.push({
              op: line.op,
              text: line.text,
              ...(typeof line.oldNo === "number" ? { oldNo: line.oldNo } : {}),
              ...(typeof line.newNo === "number" ? { newNo: line.newNo } : {}),
            });
          }
        }
        hunks.push({
          ...(typeof hunk.header === "string" ? { header: hunk.header } : {}),
          lines,
        });
      }
    }
    out.push({
      ...(typeof file.path === "string" ? { path: file.path } : {}),
      ...(typeof file.oldPath === "string" ? { oldPath: file.oldPath } : {}),
      ...(typeof file.operation === "string" ? { operation: file.operation } : {}),
      hunks,
    });
  }
  return out;
}

function structuredResult(files: readonly StructuredFile[]): LineDiffResult {
  const hunks = files.flatMap((file) => file.hunks.map((hunk) => ({ lines: hunk.lines })));
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.op === "+") added++;
      else if (line.op === "-") removed++;
    }
  }
  return { hunks, added, removed };
}

function hunkSideText(files: readonly StructuredFile[], side: "old" | "new"): string {
  const lines: string[] = [];
  for (const file of files) {
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (side === "old" ? line.op !== "+" : line.op !== "-") lines.push(line.text);
      }
    }
  }
  return lines.join("\n");
}

function hasOldSide(files: readonly StructuredFile[]): boolean {
  return files.some((file) => file.hunks.some((hunk) => hunk.lines.some((line) => line.op !== "+")));
}

/** One `changes` line: operation word, path(s), and a non-text file type. */
function changeNode(change: StructuredChange): HTMLElement {
  const row = h("div", "diff-change");
  const op = h("span", "diff-change-op");
  op.textContent = String(change.label ?? change.operation ?? "");
  const path = h("span", "mono diff-change-path");
  if (typeof change.oldPath === "string" && change.oldPath.length > 0) {
    path.textContent = `${change.oldPath} → ${String(change.path ?? "")}`;
    path.title = `${change.oldPath} → ${String(change.path ?? "")}`;
  } else {
    path.textContent = String(change.path ?? "");
    path.title = path.textContent;
  }
  row.append(op, path);
  if (typeof change.fileType === "string" && change.fileType.length > 0 && change.fileType !== "text") {
    const type = h("span", "diff-change-type");
    type.textContent = `(${change.fileType})`;
    row.append(type);
  }
  return row;
}

/** The refreshed v2 diff viewer: unified hunks from the patch, with the same
 *  side-by-side toggle as the captured viewer, its two panes built from the
 *  hunks (there is no full old/new file text for a patch). */
function mountHunkInlineDiff(files: readonly StructuredFile[], result: LineDiffResult): InlineDiff {
  const path = files[0]?.path ?? "";
  const root = h("div", "diff-viewer");
  root.dataset.role = "diff-viewer";
  root.dataset.state = "ready";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", `Diff for ${basename(path)}`);
  const unified = mountUnified();
  unified.dataset.role = "diff-unified";
  appendUnified(unified, result);
  const older = mountDiffSide("old", "Previous content");
  older.body.textContent = hunkSideText(files, "old");
  const fresh = mountDiffSide("new", "New content");
  fresh.body.textContent = hunkSideText(files, "new");
  root.append(unified, older.side, fresh.side);
  const toggle = h("button", "diff-view-mode");
  toggle.type = "button";
  const oldVisible = hasOldSide(files);
  let mode: "unified" | "split" = "unified";
  const sync = (): void => {
    const unifiedView = mode === "unified";
    root.dataset.view = mode;
    toggle.textContent = unifiedView ? "Side by side" : "Unified";
    toggle.setAttribute("aria-label", unifiedView ? "Show side by side" : "Show unified");
    unified.hidden = !unifiedView;
    older.side.hidden = unifiedView || !oldVisible;
    fresh.side.hidden = unifiedView;
  };
  toggle.addEventListener("click", () => {
    mode = mode === "unified" ? "split" : "unified";
    sync();
  });
  sync();
  return { root, toggle };
}

function diffNote(text: string): HTMLElement {
  const note = h("div", "diff-note");
  note.textContent = text;
  return note;
}

/** Summed added/removed over the item's comparable diffs — the same numbers
 * the inline blocks show. A truncated side is skipped: its text is partial. */
export function diffTotals(item: ToolRowItem): { added: number; removed: number } {
  const diffs = Array.isArray(item.diffs) ? (item.diffs as unknown[]) : [];
  let added = 0;
  let removed = 0;
  for (const entry of diffs) {
    if (!isObjectLike(entry)) continue;
    const d = entry;
    const structured = structuredChanges(d);
    if (structured !== undefined) {
      const result = structuredResult(structuredFiles(d));
      added += result.added;
      removed += result.removed;
      continue;
    }
    if (typeof d.newText !== "string") continue;
    if (d.oldTruncated === true || d.newTruncated === true) continue;
    const out = lineDiff(typeof d.oldText === "string" ? d.oldText : null, d.newText);
    added += out.added;
    removed += out.removed;
  }
  return { added, removed };
}

export interface DiffViewer {
  root: HTMLElement;
  status: HTMLElement;
  old: HTMLElement;
  oldBody: HTMLElement;
  fresh: HTMLElement;
  newBody: HTMLElement;
  apply(state: DiffViewState, path: string): void;
}

/** A truncated side cannot be laid out as a diff; the note is the
 * explicit refusal, and the tool row offers no host round-trip for it. */
const DIFF_UNAVAILABLE = "Captured diff unavailable. The stored diff content is missing or truncated.";

function mountDiffSide(role: "old" | "new", label: string): { side: HTMLElement; body: HTMLElement } {
  const side = h("div", `diff-side diff-side-${role}`);
  side.dataset.role = `diff-side-${role}`;
  side.setAttribute("hidden", "");
  const caption = h("div", "diff-side-label");
  caption.textContent = label;
  const body = h("pre", "diff-side-body");
  side.append(caption, body);
  return { side, body };
}

interface InlineDiff {
  root: HTMLElement;
  toggle: HTMLButtonElement;
}

/** The inline diff is the review surface. The toggle names the
 * view it switches *to*; the side panes reuse the captured viewer's markup. */
function mountInlineDiff(path: string, oldText: string | null, newText: string, result: LineDiffResult): InlineDiff {
  const root = h("div", "diff-viewer");
  root.dataset.role = "diff-viewer";
  root.dataset.state = "ready";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", `Captured diff for ${basename(path)}`);
  const unified = mountUnified();
  unified.dataset.role = "diff-unified";
  appendUnified(unified, result);
  const older = mountDiffSide("old", "Previous content");
  older.body.textContent = oldText ?? "";
  const fresh = mountDiffSide("new", "New content");
  fresh.body.textContent = newText;
  root.append(unified, older.side, fresh.side);
  const toggle = h("button", "diff-view-mode");
  toggle.type = "button";
  let mode: "unified" | "split" = "unified";
  const sync = (): void => {
    const unifiedView = mode === "unified";
    root.dataset.view = mode;
    toggle.textContent = unifiedView ? "Side by side" : "Unified";
    toggle.setAttribute("aria-label", unifiedView ? "Show side by side" : "Show unified");
    unified.hidden = !unifiedView;
    older.side.hidden = unifiedView || oldText === null;
    fresh.side.hidden = unifiedView;
  };
  toggle.addEventListener("click", () => {
    mode = mode === "unified" ? "split" : "unified";
    sync();
  });
  sync();
  return { root, toggle };
}

/** One inert, read-only viewer (native). Every dynamic value is
 * text-only; there is no innerHTML sink, focus call, tab stop or Escape entry
 * here. The refreshed row's inline diff is the review surface, so
 * this host-driven viewer stays native-only. */
function mountDiffViewer(path: string): DiffViewer {
  const root = h("div", "diff-viewer");
  root.dataset.role = "diff-viewer";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", `Captured diff for ${basename(path)}`);
  const status = h("p", "diff-status");
  status.dataset.role = "diff-status";
  status.setAttribute("hidden", "");
  const older = mountDiffSide("old", "Previous content");
  const fresh = mountDiffSide("new", "New content");
  const old = older.side;
  const oldBody = older.body;
  const newBody = fresh.body;
  root.append(status, old, fresh.side);
  const apply = (state: DiffViewState, nextPath: string): void => {
    root.dataset.state = state.state;
    root.setAttribute("aria-label", `Captured diff for ${basename(nextPath)}`);
    status.textContent = diffStatusText(state);
    status.hidden = false;
    const ready = state.state === "ready";
    const oldVisible = ready && state.oldText !== null;
    old.hidden = !oldVisible;
    fresh.side.hidden = !ready;
    if (state.state === "loading" || state.state === "refused") {
      status.removeAttribute("hidden");
      oldBody.textContent = "";
      newBody.textContent = "";
      return;
    }
    status.hidden = true;
    oldBody.textContent = state.oldText ?? "";
    newBody.textContent = state.newText;
  };
  apply({ state: "loading" }, path);
  return { root, status, old, oldBody, fresh: fresh.side, newBody, apply };
}

/** One diff entry inside the dynamic zone. */
export interface DiffSurface {
  states: Map<number, DiffViewState>;
  viewers: Map<number, DiffViewer>;
  /** One deadline per index while the viewer is `loading`; any other
   * state ends it, and `dispose` clears every entry. */
  deadlines: Map<number, ReturnType<typeof setTimeout>>;
  /** The one writer for a keyed viewer state; it resyncs the stored
   * dynamic-zone signature so streaming patches never rebuild the row. */
  apply(index: number, state: DiffViewState): void;
}

export function mountDiffRow(item: ToolRowItem, index: number, env: ToolRowEnv, diff: DiffSurface): HTMLElement {
  const wrap = h("div", "diff-row");
  updateDiffRow(wrap, item, index, env, diff);
  return wrap;
}

/** Native Review diff for a v2 diff: one modify change with an untruncated patch. */
function canReviewStructured(changes: readonly { operation?: unknown }[], d: Record<string, unknown>): boolean {
  return changes.length === 1 && changes[0]?.operation === "modify"
    && typeof d.patchText === "string" && d.patchTruncated !== true;
}

/** The host-opened native diff editor button (no inline loading state). */
function reviewButton(env: ToolRowEnv, toolCallId: string, index: number): HTMLElement {
  const review = h("button", "review-diff");
  review.textContent = "Review diff";
  review.addEventListener("click", () => {
    env.emit({ t: "review-diff", toolCallId, diffIndex: index });
  });
  return review;
}

function unavailableReviewButton(): HTMLElement {
  const review = h("button", "review-diff");
  review.textContent = "Review diff — unavailable (content missing or truncated)";
  review.disabled = true;
  review.setAttribute("aria-disabled", "true");
  review.title = "The captured diff content is missing or truncated";
  return review;
}

function updateDiffRow(wrap: HTMLElement, item: ToolRowItem, index: number, env: ToolRowEnv, diff: DiffSurface): void {
  const raw = diffAt(item, index);
  if (raw === undefined) return;
  const d = fieldsOf(raw);
  const refreshed = env.presentation === "refreshed";
  const toolCallId = String(item.toolCallId ?? "");
  wrap.dataset.diffIndex = String(index);
  const path = h("div", "mono diff-path");
  path.textContent = String(d.path ?? "");
  path.title = String(d.path ?? "");
  wrap.textContent = "";
  const changes = structuredChanges(d);
  if (changes !== undefined) {
    // v2 structured diff: `changes` is authoritative, the patch is the
    // optional renderable text. This branch never runs for v1's
    // path/oldText/newText blocks.
    const changeRows = h("div", "diff-changes");
    for (const change of changes) changeRows.appendChild(changeNode(change));
    wrap.append(changeRows);
    if (d.patchInvalid === true && typeof d.patchHtml === "string") {
      // Malformed/custom/truncated patch: the raw text is host-escaped.
      const raw = h("div", "raw-detail diff-preview");
      raw.innerHTML = d.patchHtml;
      wrap.append(raw);
      return;
    }
    const files = structuredFiles(d);
    const result = structuredResult(files);
    if (result.hunks.length === 0) return; // no patch: change lines only
    if (refreshed) {
      const head = h("div", "diff-head");
      const headPath = h("div", "mono diff-path");
      headPath.textContent = files[0]?.path ?? String(d.path ?? "");
      headPath.title = headPath.textContent;
      const viewer = mountHunkInlineDiff(files, result);
      head.append(headPath, viewer.toggle);
      wrap.append(head, viewer.root);
      if (env.hostDiffReview === true && canReviewStructured(changes, d)) wrap.append(reviewButton(env, toolCallId, index));
      return;
    }
    const unified = mountUnified();
    unified.dataset.role = "diff-unified";
    appendUnified(unified, result);
    wrap.append(unified);
    // Native Review diff is offered for one modify patch only; the host still
    // refuses it unless the hunks reverse-apply to the file exactly.
    if (canReviewStructured(changes, d)) wrap.append(reviewButton(env, toolCallId, index));
    return;
  }
  const truncated = d.oldTruncated === true || d.newTruncated === true || typeof d.newText !== "string";
  // The refreshed inline view is the review surface — no
  // Review button and no host round-trip. Over the cap or truncated, the
  // row keeps the host's escaped excerpt plus one explicit note.
  if (refreshed) {
    const head = h("div", "diff-head");
    head.append(path);
    wrap.append(head);
    if (truncated) {
      const preview = h("div", "raw-detail diff-preview");
      preview.innerHTML = String(d.previewHtml ?? "");
      wrap.append(preview, diffNote(DIFF_UNAVAILABLE));
      if (env.hostDiffReview === true) wrap.append(unavailableReviewButton());
      return;
    }
    const result = lineDiff(typeof d.oldText === "string" ? d.oldText : null, d.newText as string);
    if ("tooLarge" in result) {
      const preview = h("div", "raw-detail diff-preview");
      preview.innerHTML = String(d.previewHtml ?? "");
      wrap.append(preview, diffNote(DIFF_TOO_LARGE));
      if (env.hostDiffReview === true) wrap.append(reviewButton(env, toolCallId, index));
      return;
    }
    const viewer = mountInlineDiff(
      String(d.path ?? ""),
      typeof d.oldText === "string" ? d.oldText : null,
      d.newText as string,
      result,
    );
    head.appendChild(viewer.toggle);
    wrap.append(viewer.root);
    if (env.hostDiffReview === true) wrap.append(reviewButton(env, toolCallId, index));
    return;
  }
  wrap.append(path);
  const preview = h("div", "raw-detail diff-preview");
  preview.innerHTML = String(d.previewHtml ?? ""); // host-escaped excerpt
  wrap.appendChild(preview);
  // The old lines are already in the unified view, so the browser drops the
  // duplicate disclosure; the native path keeps it.
  if (typeof d.oldHtml === "string" && d.oldHtml.length > 0) {
    const id = String(item.id ?? "");
    const key: DisclosureKey = { chatId: env.chatId(), scope: env.scope(), itemId: id, kind: "prev" };
    const prev = mountDisclosure("Details — previous content", d.oldHtml, key, env, null, () => String(item.toolCallId ?? ""));
    prev.setOpen(env.prefs.isOpen(key));
    wrap.appendChild(prev.wrap);
  }
  const review = h("button", "review-diff");
  if (truncated) {
    review.textContent = "Review diff — unavailable (content missing or truncated)";
    review.disabled = true;
    review.setAttribute("aria-disabled", "true");
    review.title = "The captured diff content is missing or truncated";
  } else {
    review.textContent = "Review diff";
    review.addEventListener("click", () => {
      // A refused diff is retryable; only a live
      // non-refused state suppresses duplicates. State lands before the
      // emit so a synchronous local outcome cannot be overwritten.
      const existing = diff.states.get(index);
      if (env.enableDiffViewer === true && existing !== undefined && existing.state !== "refused") return;
      if (env.enableDiffViewer === true) diff.apply(index, { state: "loading" });
      env.emit({ t: "review-diff", toolCallId, diffIndex: index });
    });
  }
  wrap.appendChild(review);
  const existingState = diff.states.get(index);
  if (env.enableDiffViewer === true && existingState !== undefined) {
    applyDiffState(wrap, index, d, existingState, diff);
  }
}

/** Creates or patches the keyed viewer in place; a later answer reuses the
 * same nodes, preserving the Review button's identity and focus. */
export function applyDiffState(wrap: HTMLElement, index: number, d: Record<string, unknown>, state: DiffViewState, diff: DiffSurface): void {
  diff.states.set(index, state);
  const path = String(d.path ?? "");
  let viewer = diff.viewers.get(index);
  if (viewer === undefined) {
    viewer = mountDiffViewer(path);
    diff.viewers.set(index, viewer);
  }
  viewer.apply(state, path);
  if (viewer.root.parentElement !== wrap) wrap.appendChild(viewer.root);
}
