// Pure outcome helpers over a live ToolItem. They mirror
// the VSIX toolActions refusal vocabulary (missing/truncated/unavailable/
// stale/child-scope-unavailable) with no disk, path or adapter access. Every
// refusal is a stable code: no body text and no agent-reported path escapes.

import type { ToolItem } from "../timeline/types.js";

export type CapturedRefusalReason =
  | "missing"
  | "truncated"
  | "unavailable"
  | "stale"
  | "child-scope-unavailable";

export type CapturedRefusal = { ok: false; reason: CapturedRefusalReason };

export type CapturedRawRequest = {
  ok: true;
  text: string;
};

/** Explicit scope argument: child items are never mounted by these helpers. */
export type CapturedScope = "root" | "child";

const refuse = (reason: CapturedRefusalReason): CapturedRefusal => ({ ok: false, reason });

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
  return { ok: true, text };
}
