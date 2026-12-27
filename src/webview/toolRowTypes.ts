// The tool row's shared type declarations, extracted from toolRow.ts so the
// split children do not import their contract back from the parent.

import type { VisibilityKey } from "./chatVisibility.js";
import type { ViewPreferences } from "./viewPreferences.js";
import type { VisibilityMode } from "../wire/visibilityMode.js";

export type ToolRowItem = Record<string, unknown> & { id?: string };

export type ToolIntent =
  | { t: "open-location"; toolCallId: string; locationIndex: number }
  | { t: "copy-raw"; toolCallId: string; field: "input" | "output" }
  | { t: "review-diff"; toolCallId: string; diffIndex: number }
  /** Show the session this call names; without a childId the root conversation. */
  | { t: "open-session"; childId?: string }
  /** v2: stop one advertised tool call or display terminal. The host
   *  re-reads the marker; this intent is a request, never a state change. */
  | { t: "cancel-item"; toolRowId: string };

export interface ToolRowEnv {
  chatId(): string;
  /** Transcript identity — "root" or the mounted child's id. */
  scope(): string;
  prefs: ViewPreferences;
  emit(intent: ToolIntent): void;
  /** The transcript's tool-call display mode. Absent means Auto-collapse,
   * so a mount without the store resolves exactly as before. */
  visibility?: { toolMode(k: VisibilityKey): VisibilityMode };
  /** Browser rows wait for a host copy outcome; VSIX
   * rows keep their immediate feedback. Absent means native. */
  hostConfirmedCopy?: boolean;
  /** The host opens a native diff editor for review-diff; the row then has the Review diff button. */
  hostDiffReview?: boolean;
}

export interface ToolRowHandle {
  readonly root: HTMLElement;
  /** In-place update from a full item snapshot; never replaces the row. */
  update(item: ToolRowItem): void;
  /** Re-resolve openness from the current display mode + explicit choice —
   * no data change, no rebuild, identity preserved. */
  reResolve(): void;
  /** Unfold the row as an explicit choice; an open row stays open. */
  open(): void;
  /** Apply a host-confirmed copy outcome to one field's control. */
  setCopyOutcome(field: "input" | "output", outcome: "copied" | "missing" | "no-adapter" | "failed"): void;
  dispose(): void;
}
