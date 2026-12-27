// The tool row's diff rendering: structured and captured diffs in inline viewers.

import { type DiffLine, type LineDiffResult } from "../presentation/lineDiff.js";
import { blockDiff, structuredChanges, structuredFiles, structuredResult, type StructuredChange, type StructuredFile } from "../presentation/diffView.js";
import { h } from "./dom.js";
import { basename } from "../util/format.js";
import { fieldsOf } from "../util/guards.js";
import type { ToolRowEnv, ToolRowItem } from "./toolRowTypes.js";

/** Shown instead of an inline body when either side is over the line cap. */
const DIFF_TOO_LARGE = "Diff too large to show inline";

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

/** The raw diff entry at `index`, `undefined` when the item has no such entry. */
export function diffAt(item: ToolRowItem, index: number): unknown {
  const diffs: readonly unknown[] = Array.isArray(item.diffs) ? item.diffs : [];
  return diffs[index];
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

/** The v2 diff viewer: unified hunks from the patch, with the same
 *  side-by-side toggle as `mountInlineDiff`, its two panes built from the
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
 * view it switches *to*. */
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

export function mountDiffRow(item: ToolRowItem, index: number, env: ToolRowEnv): HTMLElement {
  const wrap = h("div", "diff-row");
  updateDiffRow(wrap, item, index, env);
  return wrap;
}

/** VS Code's Review diff for a v2 diff: one modify change with an untruncated patch. */
function canReviewStructured(changes: readonly { operation?: unknown }[], d: Record<string, unknown>): boolean {
  return changes.length === 1 && changes[0]?.operation === "modify"
    && typeof d.patchText === "string" && d.patchTruncated !== true;
}

/** The host-opened native diff editor button. */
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

function updateDiffRow(wrap: HTMLElement, item: ToolRowItem, index: number, env: ToolRowEnv): void {
  const raw = diffAt(item, index);
  if (raw === undefined) return;
  const d = fieldsOf(raw);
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
  const truncated = d.oldTruncated === true || d.newTruncated === true || typeof d.newText !== "string";
  // The inline view is the review surface, without a host round-trip; VS Code
  // adds a button for its own diff editor. Over the cap or truncated, the
  // row keeps the host's escaped excerpt plus one explicit note.
  const head = h("div", "diff-head");
  head.append(path);
  wrap.append(head);
  const result = truncated ? undefined : blockDiff(d);
  if (result === undefined) {
    const preview = h("div", "raw-detail diff-preview");
    preview.innerHTML = String(d.previewHtml ?? "");
    wrap.append(preview, diffNote(DIFF_UNAVAILABLE));
    if (env.hostDiffReview === true) wrap.append(unavailableReviewButton());
    return;
  }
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
}
