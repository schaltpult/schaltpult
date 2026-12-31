// The timeline's contract types, extracted from timelineView.ts so the row
// builders and the composition root share one contract without a type-only
// cycle. No behaviour lives here.

import type { EmitCommand } from "../wire/clientCommands.js";
import type { BackToLastSeen } from "../presentation/backToLastSeen.js";
import type { UnseenLinks } from "./unseenMarker.js";
import type { ViewPreferences } from "./viewPreferences.js";
import type { VisibilityReader } from "./chatVisibility.js";

export type Item = Record<string, unknown> & { type?: string; id?: string };

/** The item's id when it has one — the row identity rule shared by every builder. */
export function rowId(item: { id?: unknown }): string {
  return typeof item.id === "string" ? item.id : "";
}

export interface ScrollTarget {
  firstUnseenItemId?: string | null;
  anchorItemId?: string | null;
  pinned?: boolean;
}

/** The one geometry projection the control renders from. */
export interface ViewportState {
  /** Exactly `!nearBottom()` — the single AUTOSCROLL_PIN_PX threshold. */
  detached: boolean;
  /** One-shot: content landed below the viewport during this emission only.
   * Never latched here — the control owns the cue latch. */
  grewBelow: boolean;
  /** Whether the back-to-last-seen link is offered. */
  backToLastSeen?: boolean;
}

export interface TimelineEnv {
  chatId(): string;
  /** Transcript identity — "root" or the mounted child's id. */
  scope(): string;
  prefs: ViewPreferences;
  /** The banner-backed visibility store — optional so older
   * test mounts keep the default resolution unchanged. */
  visibility?: VisibilityReader;
  readonly emit: EmitCommand;
  /** Forward the browser/native copy capability to tool rows. */
  hostConfirmedCopy?: boolean;
  /** Forward the host native diff review capability to tool rows. */
  hostDiffReview?: boolean;
  /** The client-local remembered place and link rule. */
  lastSeen?: BackToLastSeen;
  /** Where the counts on the first-unseen marker lead. */
  unseenLinks?: UnseenLinks;
  /** A line after each finished turn; absent in a subagent's transcript. */
  receipts?: boolean;
  /** The empty transcript names the agent and its state. Absent in a
   * subagent's transcript, which reads as ready. */
  sessionState?(): { agentName: string; ready: boolean };
  /** 3d.7: the browser copy bridge for the code-block chrome. Absent means no
   * Copy button; the renderer owns no clipboard fallback. */
  copyText?(text: string): Promise<"copied" | "copy-failed">;
  /** Crash-row side effects (composer state) stay with the coordinator. */
  onCrashSeen(): void;
  /** Optional viewport-state seam — absent mounts behave
   * exactly as before. */
  onViewport?(state: ViewportState): void;
  /** A tool row arrived, changed or went. */
  onToolsChanged?(): void;
}

/** What each row builder declares it needs from the timeline environment. */
export type AgentRowEnv = Pick<TimelineEnv, "chatId" | "emit" | "copyText">;
export type CompactionRowEnv = Pick<TimelineEnv, "chatId" | "scope" | "prefs" | "copyText">;
export type DirectedRowEnv = Pick<TimelineEnv, "chatId" | "scope" | "emit" | "copyText">;
export type ThoughtRowEnv = Pick<TimelineEnv, "chatId" | "scope" | "prefs" | "visibility" | "copyText">;
export type StderrRowEnv = Pick<TimelineEnv, "chatId" | "scope" | "prefs">;
export type CrashRowEnv = Pick<TimelineEnv, "chatId" | "emit">;
export type RowActionEnv = Pick<TimelineEnv, "chatId" | "emit">;

/** One mounted row. A row without `update` is built again when its item changes. */
export interface RowHandle {
  readonly el: HTMLElement;
  /** Takes the whole item; identity, disclosure and focus survive. */
  update?(next: Item): void;
  /** Openness again from the display mode and the user's choices. */
  reResolve?(): void;
  /** Stops what outlives the element. */
  dispose?(): void;
  /** Clear the crash row's single-shot reconnect state after the host fact moved. */
  resetReconnect?(): void;
  /** 3d.5: a stderr row inside a consecutive run. The head owns the run
   * disclosure; members only render their own text while the run is open. */
  readonly stderr?: {
    readonly textId: string;
    applyRun(
      role: "head" | "member",
      open: boolean,
      count: number,
      controls: string[],
      startup: boolean,
      tail: boolean,
    ): void;
  };
}

export interface NoticeRowInput {
  id: string;
  tone: "error" | "warning";
  text: string;
  /** Client-created row; never present in a host snapshot, so not an anchor. */
  local?: boolean;
}

export interface TimelineView {
  readonly el: HTMLElement;
  append(item: Item): void;
  /** Append a toned chat notice as a real timeline row. */
  appendNoticeRow(notice: NoticeRowInput): void;
  patch(id: string, patch: Item): void;
  /** Withdraw a row (unclaimed prompt echo) — removal only. */
  remove(id: string): void;
  /** One op's DOM mutation inside the batched scroll-compensation burst. */
  apply(mutate: () => void): void;
  replaceSnapshot(items: Item[], target: ScrollTarget): void;
  /** The browser-only first-unseen marker, placed before the
   * named row (re-applied on every re-render) or removed on null. */
  setUnseenMarker(itemId: string | null): void;
  /** Open requests now: questions and permission requests, for that marker. */
  setQuestionsWaiting(questions: number, permissions?: number): void;
  /** Every tool row's data in transcript order, whatever is displayed. */
  toolItems(): readonly Item[];
  /** Every row's data in transcript order, whatever is displayed. */
  items(): readonly object[];
  /** Scroll to the user's message before or after the top of the view. */
  jumpToMessage(direction: "previous" | "next"): void;
  /** Scroll to a row and put the reading focus on it; false when it is not shown. */
  goTo(id: string): boolean;
  /** Whether a turn is running, for the line after each finished one. */
  setTurnRunning(running: boolean): void;
  /** Unfold a row and the tool run holding it; undefined when the row is not shown. */
  revealRow(id: string): HTMLElement | undefined;
  /** Re-render the guidance from the current session facts. */
  refreshEmpty(): void;
  /** First row at/under the viewport top, for anchor reporting. */
  anchorFromViewport(): string | undefined;
  nearBottom(): boolean;
  /** One-shot bottom assignment for the host visibility reveal. */
  scrollToBottom(): void;
  /** Scroll to the remembered first-unseen place; true when there was one. */
  goToLastSeen(focus: boolean): boolean;
  /** The user sent a message in this chat: forget the remembered place. */
  messageSent(): void;
  /** Re-derive the viewport state from live geometry and emit it. */
  refreshViewport(): void;
  /** Programmatic reading target — newest row, else the
   * timeline itself; false when there is no row to focus. */
  focusNewest(): boolean;
  /** Clear the crash-row single-shot after the host fact moved. */
  resetReconnect(): void;
  /** Bring back row actions hidden by a rewind confirmation the host refused. */
  restoreRewindActions(): void;
  /** Route a chat-scoped host copy outcome to the keyed row. */
  copyOutcome(chatId: string, toolCallId: string, field: "input" | "output", outcome: "copied" | "missing" | "no-adapter" | "failed"): boolean;
  dispose(): void;
}

/** The row-building state the timeline's builders and snapshot paths share,
 * owned by createTimelineView (one record, not scattered closure lets). */
export interface RowCacheState {
  /** One Reconnect activation at a time; host facts clear it. */
  reconnectInFlight: boolean;
  /** Transient played GIF ids — view-local only, cleared on
   * replaceSnapshot so replay deterministically shows the unplayed row. */
  played: Set<string>;
  /** Item id → host-computed image hash of its last built
   * `.row.image` — the harvest key. Owner decision 2026-10-28: ONE targeted
   * switch-path optimization under the retained Option A transport. */
  rowHashById: Map<string, string>;
  /** Id → the reducedMotion() value the row was BUILT under — a row
   * harvested after a mid-lifetime motion flip must never be re-served as if
   * it matched the new shape. */
  rowMotionById: Map<string, boolean>;
  /** Hash → harvested row node + the motion shape it was
   * built under. Reuse skips re-parsing the data: URI; the cached shape is
   * never served across a reducedMotion() transition. */
  imageRowCache: Map<string, { row: HTMLElement; reducedMotion: boolean }>;
}
