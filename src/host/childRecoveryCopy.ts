// The one pure sentence composer
// for the browser-only child-recovery banner. The host composes the whole
// sentence from host facts — the renderer assigns it verbatim and never reads
// a reason code. Strings are literal; no brand name, apology, exclamation,
// path or raw code is ever interpolated. Host-supplied reason/source/timestamp
// are bounded and stripped of control characters here, not in the renderer.
//
// No import of vscode, node:fs, node:path or any network module: this is a
// browser-safe pure function like its siblings in src/host/.

import type { ChildRecoveryKind } from "../wire/protocol.js";


/** The exact sentence for each kind. `none` is the explicit clear state: the
 * renderer hides the banner and composes nothing. */
export type ChildRecoveryInput =
  | { kind: "failed"; reason: string; source?: string; timestamp?: string }
  | { kind: Exclude<ChildRecoveryKind, "failed"> };

/** Bounds for host-supplied text, in characters. Anything longer is cut
 * without an ellipsis so the sentence stays one deterministic line. */
export const CHILD_RECOVERY_COPY_BOUNDS = {
  reason: 200,
  source: 80,
  timestamp: 40,
} as const;

const STAGING_COPY = "Restoring this conversation. This subagent's current work is not confirmed.";
const REQUEST_ONLY_COPY =
  "This request is still available, but this subagent's earlier work was not restored. Answer it here or open an ancestor.";
const RETIRED_COPY = "This subagent is no longer available. Open an ancestor to choose another conversation.";
const UNREACHABLE_COPY = "This subagent view cannot be shown. Open an ancestor to continue.";
const UNAVAILABLE_COPY = "This subagent's transcript is unavailable.";
const READ_ONLY_SUFFIX = "This subagent view is read-only.";

/** Strip control characters and collapse whitespace, then bound. An empty
 * result is treated as absent. */
function bounded(raw: string | undefined, max: number): string | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned === "") return undefined;
  return cleaned.length > max ? cleaned.slice(0, max) : cleaned;
}

export function composeChildRecovery(input: ChildRecoveryInput): string {
  switch (input.kind) {
    case "staging":
      return STAGING_COPY;
    case "request-only":
      return REQUEST_ONLY_COPY;
    case "retired":
      return RETIRED_COPY;
    case "unreachable":
      return UNREACHABLE_COPY;
    case "unavailable":
      return UNAVAILABLE_COPY;
    case "none":
      return "";
    case "failed": {
      const reason = bounded(input.reason, CHILD_RECOVERY_COPY_BOUNDS.reason);
      const source = bounded(input.source, CHILD_RECOVERY_COPY_BOUNDS.source);
      const timestamp = bounded(input.timestamp, CHILD_RECOVERY_COPY_BOUNDS.timestamp);
      const parenthesized = [source, timestamp].filter((part): part is string => part !== undefined);
      const head = [
        ...(reason === undefined ? [] : [reason]),
        ...(parenthesized.length === 0 ? [] : [`(${parenthesized.join(", ")})`]),
      ].join(" ");
      return head === "" ? READ_ONLY_SUFFIX : `${head}. ${READ_ONLY_SUFFIX}`;
    }
    default: {
      const unreachable: never = input;
      return unreachable;
    }
  }
}
