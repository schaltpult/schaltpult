// Tool content parsing: status, locations, raw detail, diff blocks, patch
// file views and the content accumulator with its caps. Split from
// reducer.ts unchanged.

import {
  RAW_DETAIL_CAP,
  renderEscapedExcerpt,
  renderEscapedText,
} from "./markdown";
import type { EscapedText } from "./markdown";
import { parseGitPatch, type GitPatchFile } from "./gitPatch.js";
import type { NormalizedDiff } from "../protocol/diff.js";
import type { NormalizedContentBlock, NormalizedToolContent } from "../protocol/normalized.js";
import { isObjectLike } from "../util/guards.js";
import type {
  ToolBlockView,
  ToolDiffBlock,
  ToolDiffChangeView,
  ToolLocationView,
  ToolPatchFileView,
  ToolRowStatus,
} from "./types.js";

/** Cap for tool text content — plain character-count cap on UTF-16 code units. */
export const TOOL_TEXT_CAP = 20_000;
/** Per-tool bound on stored locations. */
const TOOL_LOCATION_CAP = 100;

export function toolStatus(status: string | undefined): ToolRowStatus {
  switch (status) {
    case "completed": return "done";
    case "failed": return "failed";
    case "cancelled": return "cancelled";
    case "paused": return "paused";
    case "in_progress":
    case "pending":
    default: return "running";
  }
}

/** The call is not over: neither ended by the agent nor asked to stop here. */
export function isLiveToolStatus(status: ToolRowStatus): boolean {
  return status === "running" || status === "paused";
}

function safeJsonStringify(value: unknown): string {
  try { return JSON.stringify(value) ?? "null"; } catch { return String(value); }
}

/** Omitted/null retain (protocol nullable semantics); concrete replaces. */
export function parseRawDetail(value: unknown): { text: string; html: string; truncated: boolean } | undefined {
  if (value === undefined || value === null) return undefined;
  const full = typeof value === "string" ? value : safeJsonStringify(value);
  const escaped: EscapedText = renderEscapedText(full);
  return {
    text: escaped.truncated ? full.slice(0, RAW_DETAIL_CAP) : full,
    html: escaped.html,
    truncated: escaped.truncated,
  };
}

/** Locations parse: path verbatim,
 * optional positive-integer line, malformed entries dropped, count bounded. */
export function parseLocations(value: unknown): ToolLocationView[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: ToolLocationView[] = [];
  for (const entry of value) {
    if (out.length >= TOOL_LOCATION_CAP) break;
    if (!isObjectLike(entry)) continue;
    const p = entry;
    if (typeof p.path !== "string" || p.path.length === 0) continue;
    const line = typeof p.line === "number" && Number.isInteger(p.line) && p.line > 0 ? p.line : undefined;
    out.push({ path: p.path, ...(line !== undefined ? { line } : {}) });
  }
  return out;
}

/** "{Kind} content" labels; resource_link is a text label, not a link. */
function placeholderLabelFor(type: string, block: Record<string, unknown>): string {
  if (type === "resource_link") {
    const name = block.name;
    return typeof name === "string" && name.length > 0 ? `Resource link: ${name}` : "Resource link";
  }
  const known: Record<string, string> = {
    image: "Image content", audio: "Audio content", resource: "Resource content", terminal: "Terminal content",
  };
  return known[type] ?? `${type} content`;
}

function parseDiffBlock(block: Record<string, unknown>): ToolDiffBlock | null {
  if (typeof block.path !== "string" || block.path.length === 0) return null;
  if (typeof block.newText !== "string") return null; // protocol-required body
  const oldText = typeof block.oldText === "string" ? block.oldText : null; // null = new file
  const old = oldText === null ? null : renderEscapedText(oldText);
  const neu = renderEscapedText(block.newText);
  return {
    path: block.path,
    oldText: oldText !== null && old!.truncated ? oldText.slice(0, RAW_DETAIL_CAP) : oldText,
    newText: neu.truncated ? block.newText.slice(0, RAW_DETAIL_CAP) : block.newText,
    oldTruncated: old?.truncated ?? false,
    newTruncated: neu.truncated,
    oldHtml: old?.html ?? null,
    newHtml: neu.html,
    previewHtml: renderEscapedExcerpt(block.newText, 2000),
  };
}

const DIFF_OPERATION_LABELS: Record<string, string> = {
  add: "Added",
  delete: "Deleted",
  modify: "Modified",
  move: "Moved",
  copy: "Copied",
};

/** v2 `changes` entries → host-built display rows (text only in the webview). */
function diffChangeViews(diff: Extract<NormalizedDiff, { kind: "structured" }>): ToolDiffChangeView[] {
  return diff.changes.map((change) => ({
    operation: change.operation,
    label: DIFF_OPERATION_LABELS[change.operation] ?? change.operation,
    path: change.path ?? "",
    ...(change.oldPath !== undefined ? { oldPath: change.oldPath } : {}),
    ...(change.fileType !== undefined ? { fileType: change.fileType } : {}),
  }));
}

function patchFileView(file: GitPatchFile): ToolPatchFileView {
  return {
    path: file.path,
    ...(file.oldPath !== undefined ? { oldPath: file.oldPath } : {}),
    operation: file.operation,
    hunks: file.hunks.map((hunk) => ({
      header: `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@${hunk.section !== undefined ? ` ${hunk.section}` : ""}`,
      lines: hunk.lines.map((line) => ({
        op: line.op,
        // Strip only the CR of a CRLF file for display; the parsed file keeps
        // the raw text for reverse application.
        text: line.text.endsWith("\r") ? line.text.slice(0, -1) : line.text,
        ...(line.oldNo !== undefined ? { oldNo: line.oldNo } : {}),
        ...(line.newNo !== undefined ? { newNo: line.newNo } : {}),
      })),
    })),
  };
}

/** v2 structured diff → one ToolDiffBlock. A malformed or truncated patch is
 *  kept as escaped raw text; `changes` stays authoritative for the paths. */
function structuredDiffBlock(diff: Extract<NormalizedDiff, { kind: "structured" }>): ToolDiffBlock {
  const changes = diffChangeViews(diff);
  const path = changes.find((change) => change.path.length > 0)?.path ?? "";
  let files: ToolPatchFileView[] | undefined;
  let patchText: string | undefined;
  let patchHtml: string | undefined;
  let patchTruncated = false;
  let patchInvalid = false;
  if (diff.patch !== undefined && diff.patch.format === "git_patch") {
    patchTruncated = diff.patch.text.length > RAW_DETAIL_CAP;
    patchText = patchTruncated ? diff.patch.text.slice(0, RAW_DETAIL_CAP) : diff.patch.text;
    if (!patchTruncated) {
      try {
        const parsed = parseGitPatch(patchText);
        if (parsed.ok) files = parsed.files.map(patchFileView);
        else {
          patchInvalid = true;
          patchHtml = renderEscapedText(patchText).html;
        }
      } catch {
        patchInvalid = true;
        patchHtml = renderEscapedText(patchText).html;
      }
    } else {
      // A truncated patch is not applicable; show the bounded raw text.
      patchInvalid = true;
      patchHtml = renderEscapedText(patchText).html;
    }
  }
  // An unrecognized custom format is ignored, exactly as the protocol says a
  // patch with an unknown format is treated as omitted (changes still render).
  // The old/new bodies are a fallback for consumers that still ask for them
  // (captured bodies); v2 rendering uses `changes` + `files`.
  const firstFile = diff.patch !== undefined && files !== undefined ? files[0] : undefined;
  const firstChange = changes[0];
  const oldText = firstFile !== undefined && firstChange?.operation !== "add"
    ? firstFile.hunks.flatMap((hunk) => hunk.lines.filter((line) => line.op !== "+").map((line) => line.text)).join("\n")
    : null;
  const newText = firstFile !== undefined
    ? firstFile.hunks.flatMap((hunk) => hunk.lines.filter((line) => line.op !== "-").map((line) => line.text)).join("\n")
    : "";
  return {
    path: path.length > 0 ? path : (firstFile?.path ?? ""),
    oldText,
    newText,
    oldTruncated: false,
    newTruncated: false,
    oldHtml: oldText === null ? null : renderEscapedText(oldText).html,
    newHtml: renderEscapedText(newText).html,
    previewHtml: renderEscapedExcerpt(newText, 2000),
    changes,
    ...(files !== undefined ? { files } : {}),
    ...(patchText !== undefined ? { patchText } : {}),
    ...(patchHtml !== undefined ? { patchHtml } : {}),
    ...(patchTruncated ? { patchTruncated: true } : {}),
    ...(patchInvalid ? { patchInvalid: true } : {}),
  };
}

export type ToolContentAccumulator = {
  text: string;
  blocks: ToolBlockView[];
  diffs: ToolDiffBlock[];
  /** v2 terminal references in content order. */
  terminalRefs: string[];
};

/** Append one normalized content item; shared by full snapshots and chunks. */
export function accumulateToolContent(out: ToolContentAccumulator, block: NormalizedToolContent, v2Semantics: boolean): void {
  if (block.type === "diff" && block.diff?.kind === "structured") {
    out.diffs.push(structuredDiffBlock(block.diff));
    out.blocks.push({ kind: "diff", index: out.diffs.length - 1 });
    return;
  }
  if (block.type === "terminal") {
    // v1's terminal content referenced a CLIENT-owned terminal (a different
    // ownership model entirely); it keeps its existing label.
    const terminalId = block.terminalId;
    if (v2Semantics && typeof terminalId === "string" && terminalId.length > 0) {
      if (!out.terminalRefs.includes(terminalId)) out.terminalRefs.push(terminalId);
    } else {
      out.blocks.push({ kind: "label", label: "Terminal content" });
    }
    return;
  }
  if (block.type === "session") {
    const { sessionId } = block;
    out.blocks.push(typeof sessionId === "string" && sessionId.length > 0
      ? { kind: "session", sessionId, label: `Session ${sessionId}` }
      : { kind: "label", label: "Session content" });
    return;
  }
  const inner = block.type === "content" ? block.content : (block as NormalizedContentBlock);
  if (!inner || typeof inner !== "object" || typeof inner.type !== "string") return;
  if (inner.type === "text" && typeof inner.text === "string") {
    out.text += inner.text;
  } else if (inner.type === "diff") {
    const diff = parseDiffBlock(inner);
    if (diff) {
      out.diffs.push(diff);
      out.blocks.push({ kind: "diff", index: out.diffs.length - 1 });
    } else {
      out.blocks.push({ kind: "label", label: "Diff content" }); // malformed — still visible
    }
  } else {
    out.blocks.push({ kind: "label", label: placeholderLabelFor(inner.type, inner) });
  }
}

export function capToolText(text: string): string {
  return text.length > TOOL_TEXT_CAP ? text.slice(0, TOOL_TEXT_CAP) : text;
}

/** Flatten tool content blocks to capped text; nested per protocol ({type:"content",content}). */
export function toolContent(
  content: readonly NormalizedToolContent[],
  v2Semantics: boolean,
): { text: string; blocks: ToolBlockView[]; diffs: ToolDiffBlock[]; terminalRefs: string[] } {
  const out: ToolContentAccumulator = { text: "", blocks: [], diffs: [], terminalRefs: [] };
  for (const block of content) accumulateToolContent(out, block, v2Semantics);
  out.text = capToolText(out.text);
  return out;
}

