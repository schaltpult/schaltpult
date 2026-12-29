// v2 structured diff items: known operations stay validated; custom/future
// operations are preserved verbatim for generic display.

import type { NormalizedDiff, NormalizedDiffChange, NormalizedDiffPatch } from "../../diff.js";
import { isPlainObject, nonEmptyString } from "../../../util/guards.js";

function diffChangeOf(raw: unknown): NormalizedDiffChange | undefined {
  if (!isPlainObject(raw) || !nonEmptyString(raw.operation)) return undefined;
  const operation = raw.operation;
  const path = nonEmptyString(raw.path) ? raw.path : undefined;
  const oldPath = nonEmptyString(raw.oldPath) ? raw.oldPath : undefined;
  const fileType = nonEmptyString(raw.fileType) ? raw.fileType : undefined;
  const mimeType = nonEmptyString(raw.mimeType) ? raw.mimeType : undefined;
  const known = operation === "add" || operation === "delete" || operation === "modify"
    || operation === "move" || operation === "copy";
  if (known) {
    if (path === undefined) return undefined;
    if ((operation === "move" || operation === "copy") && oldPath === undefined) return undefined;
    return {
      operation,
      path,
      ...(oldPath !== undefined ? { oldPath } : {}),
      ...(fileType !== undefined ? { fileType } : {}),
      ...(mimeType !== undefined ? { mimeType } : {}),
    };
  }
  // Custom/future operation: preserve the whole change (spec: show generically,
  // using path/oldPath when present).
  return {
    operation,
    ...(path !== undefined ? { path } : {}),
    ...(oldPath !== undefined ? { oldPath } : {}),
    ...(fileType !== undefined ? { fileType } : {}),
    ...(mimeType !== undefined ? { mimeType } : {}),
    raw,
  };
}

function diffPatchOf(raw: unknown): NormalizedDiffPatch | undefined {
  if (!isPlainObject(raw) || !nonEmptyString(raw.format) || typeof raw.text !== "string") return undefined;
  return { format: raw.format, text: raw.text };
}

/** A v2 diff item; undefined when `changes` has no usable entry. */
export function structuredDiffOf(raw: Record<string, unknown>): NormalizedDiff | undefined {
  if (!Array.isArray(raw.changes)) return undefined;
  const changes = raw.changes.map(diffChangeOf).filter((c): c is NormalizedDiffChange => c !== undefined);
  if (changes.length === 0) return undefined;
  const patch = diffPatchOf(raw.patch);
  return { kind: "structured", changes, ...(patch !== undefined ? { patch } : {}) };
}
