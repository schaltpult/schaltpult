// Pure outcome helpers over a live ToolItem. They mirror
// the VSIX toolActions refusal vocabulary (missing/truncated/unavailable/
// stale/child-scope-unavailable) with no disk, path or adapter access. Every
// refusal is a stable code: no body text and no agent-reported path escapes.

import type { ToolItem, ToolDiffBlock } from "../timeline/types.js";

export type CapturedRefusalReason =
  | "missing"
  | "truncated"
  | "unavailable"
  | "stale"
  | "child-scope-unavailable";

export type CapturedRefusal = { ok: false; reason: CapturedRefusalReason };

export type CapturedDiffRequest = {
  ok: true;
  kind: "diff";
  oldText: string | null;
  newText: string;
  path: string;
  /** A v2 structured diff's git_patch text, same 100 KB cap. */
  patchText?: string;
};

export type CapturedRawRequest = {
  ok: true;
  kind: "raw";
  field: "input" | "output";
  text: string;
};

/** Explicit scope argument: child items are never mounted by these helpers. */
export type CapturedScope = "root" | "child";

const refuse = (reason: CapturedRefusalReason): CapturedRefusal => ({ ok: false, reason });

function isDiff(value: unknown): value is ToolDiffBlock {
  if (typeof value !== "object" || value === null) return false;
  const block = value as Partial<ToolDiffBlock>;
  return (
    typeof block.path === "string" &&
    (block.oldText === null || typeof block.oldText === "string") &&
    typeof block.newText === "string"
  );
}

export function capturedDiffRequest(
  item: ToolItem | undefined,
  diffIndex: number,
  scope: CapturedScope = "root",
): CapturedDiffRequest | CapturedRefusal {
  if (scope === "child") return refuse("child-scope-unavailable");
  const diff = item?.diffs?.[diffIndex];
  if (diff?.changes !== undefined) {
    if (diff.patchTruncated === true) return refuse("truncated");
    if (diff.patchInvalid === true || typeof diff.patchText !== "string") return refuse("missing");
    return {
      ok: true,
      kind: "diff",
      oldText: diff.oldText,
      newText: diff.newText,
      path: diff.path,
      patchText: diff.patchText.slice(0, 100_000),
    };
  }
  if (!isDiff(diff)) return refuse("missing");
  if (diff.oldTruncated === true || diff.newTruncated === true) return refuse("truncated");
  return {
    ok: true,
    kind: "diff",
    oldText: diff.oldText,
    newText: diff.newText,
    path: diff.path,
  };
}

export function capturedRawRequest(
  item: ToolItem | undefined,
  field: "input" | "output",
  scope: CapturedScope = "root",
): CapturedRawRequest | CapturedRefusal {
  if (scope === "child") return refuse("child-scope-unavailable");
  if (item === undefined || (field !== "input" && field !== "output")) return refuse("missing");
  const text = field === "input" ? item.rawInput : item.rawOutput;
  const truncated = field === "input" ? item.rawInputTruncated : item.rawOutputTruncated;
  if (truncated === true) return refuse("truncated");
  // Reducer semantics: an omitted field retains the previous value, while ""
  // is a concrete captured empty result and is a valid successful body.
  if (typeof text !== "string") return refuse("missing");
  return { ok: true, kind: "raw", field, text };
}
