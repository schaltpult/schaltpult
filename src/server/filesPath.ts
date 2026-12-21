// Lexical relative-path validation and the
// portable containment compare. Pure string/path work — no filesystem access.

import path from "node:path";

import type { FilesRefusal } from "../files/contract.js";

/** Step 1: reject anything longer than this before splitting. */
const MAX_REL_PATH = 1_024;

export type RelPathResult =
  | { ok: true; segments: string[] }
  | { ok: false; reason: FilesRefusal };

/**
 * Step 1: refuse traversal and host-qualified forms with zero fs calls.
 * "" and "." are the project root. Both separators are accepted on the wire.
 */
export function validateRelPath(raw: unknown): RelPathResult {
  if (typeof raw !== "string") return { ok: false, reason: "malformed" };
  if (raw.includes("\0")) return { ok: false, reason: "malformed" };
  if (raw.length > MAX_REL_PATH) return { ok: false, reason: "malformed" };
  // Absolute POSIX, drive-relative/absolute and UNC forms are never relative.
  if (raw.startsWith("/") || raw.startsWith("\\\\") || /^[A-Za-z]:/.test(raw)) {
    return { ok: false, reason: "malformed" };
  }
  if (raw !== "" && /[\\/]$/.test(raw)) return { ok: false, reason: "malformed" };
  const segments = raw.split(/[\\/]/).filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) return { ok: false, reason: "outside-project" };
  return { ok: true, segments };
}

/**
 * Step 8: containment by `path.relative`, never `startsWith`.
 * The root itself is not a file target, so `""` is refused.
 */
export function isContained(root: string, canonical: string, platform: path.PlatformPath = path): boolean {
  if (root === "" || canonical === "") return false;
  const rel = platform.relative(root, canonical);
  if (rel === "") return false;
  if (platform.isAbsolute(rel)) return false;
  return rel.split(/[\\/]/)[0] !== "..";
}
