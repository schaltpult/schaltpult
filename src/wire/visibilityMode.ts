// The display modes of the reasoning and tool-call toggles, neutral to host and view.

import { isPlainObject } from "../util/guards.js";
import type { HostMessage } from "./protocol.js";

/** The display modes both toggles cycle through. A mode decides only rows
 * WITHOUT an explicit per-row choice; the user's chevron click always wins.
 * - auto: the renderer's default per row kind (reasoning: running open,
 *   finished folded; tool calls: folded, a failure opens once);
 * - collapsed: every row mounted, every body folded;
 * - show: every row mounted, every body open;
 * - hide: no row mounted (a failed tool call keeps its failure notice). */
export type VisibilityMode = "auto" | "collapsed" | "show" | "hide";

/** Cycle order: Auto-collapse → Collapsed → Show → Hide → Auto-collapse. */
export const MODE_CYCLE: readonly VisibilityMode[] = ["auto", "collapsed", "show", "hide"];

export function nextMode(mode: VisibilityMode): VisibilityMode {
  return MODE_CYCLE[(MODE_CYCLE.indexOf(mode) + 1) % MODE_CYCLE.length]!;
}

/** True for exactly the four modes; anything else (case variants included) is not a mode. */
export function isVisibilityMode(value: unknown): value is VisibilityMode {
  return typeof value === "string" && (MODE_CYCLE as readonly string[]).includes(value);
}

/** The two independently stored slots; cycling one never writes the other. */
export const DISPLAY_MODE_KINDS = ["reasoning", "tool"] as const;
export type DisplayModeKind = (typeof DISPLAY_MODE_KINDS)[number];

/** The `{ kind, mode }` payload of a cycle; undefined for anything else (never throws). */
export function displayModeCycleOf(raw: unknown): { kind: DisplayModeKind; mode: VisibilityMode } | undefined {
  if (!isPlainObject(raw)) return undefined;
  const { kind, mode } = raw;
  if (kind !== "reasoning" && kind !== "tool") return undefined;
  if (!isVisibilityMode(mode)) return undefined;
  return { kind, mode };
}

/** The `HostMessage` members `carriesDisplayDefaults` selects. */
export type DisplayDefaultsCarrier = Extract<
  HostMessage,
  { t: "session-meta" } | { t: "view"; view: "show-chat" } | { t: "view"; view: "show-child" }
>;

/** The host→view frames that mount or re-seed a transcript scope and so carry
 * the resolved starting modes as `displayDefaults`: `view show-chat`,
 * `view show-child` and `session-meta`. Both hosts decorate exactly these
 * frames (the panel when it posts, the web shell on the way into the mount),
 * so a new scope-mounting frame is added here and nowhere else. */
export function carriesDisplayDefaults(frame: unknown): frame is DisplayDefaultsCarrier {
  if (!isPlainObject(frame)) return false;
  if (frame.t === "session-meta") return true;
  return frame.t === "view" && (frame.view === "show-chat" || frame.view === "show-child");
}
