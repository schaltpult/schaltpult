// The timeline as a self-contained view component —
// mount/append/patch/replaceSnapshot/dispose over the sole conversation
// scroll region. Owns the keyed tool-row handles, the batched
// growth-compensated autoscroll burst (one per drawn frame), the anchor/first-unseen
// ordering, and the item-count-derived empty state. Settled
// interaction cards stay with the coordinator and render separately.

import { createToolRowHost, isSuccessStatus } from "./toolRow.js";
import type { ToolRowItem } from "./toolRowTypes.js";
import {
  createToolRunGroup,
  isToolRunContainer,
  registerTimelineToolRunSync,
  resolveAnchorRow,
  setToolRunOpen,
  toolRunBody,
  updateToolRunSummary,
  type ToolRunGroup,
} from "./toolRun.js";
import { icon } from "./icons.js";
import { createTranscript, type Transcript } from "../client/transcript.js";
import { awaySummary } from "../presentation/awaySummary.js";
import { changesReceipts, turnReceipts } from "../presentation/turnReceipt.js";
import { createTurnReceiptRows } from "./turnReceiptRows.js";
import { createUnseenMarker, type UnseenLinks } from "./unseenMarker.js";
import { ViewPreferences } from "./viewPreferences.js";
import type { VisibilityKey, VisibilityState } from "./chatVisibility.js";
import type { VisibilityMode } from "../wire/visibilityMode.js";
import { childElements, h, offsetHeight } from "./dom.js";
import { cssEscape } from "./cssEscape.js";
import { buildStderrRow } from "./timelineRows/stderr.js";
import { buildPlanRow } from "./timelineRows/plan.js";
import { buildThoughtRow } from "./timelineRows/thought.js";
import { buildDirectedRow } from "./timelineRows/directed.js";
import { buildUserRow } from "./timelineRows/user.js";
import { buildAgentRow } from "./timelineRows/agent.js";
import { buildPlaceholderRow } from "./timelineRows/placeholder.js";
import { buildImageRow } from "./timelineRows/image.js";
import { buildCrashRow } from "./timelineRows/crash.js";
import { buildNoticeRow } from "./timelineRows/notice.js";

type TranscriptOp = Parameters<Transcript["apply"]>[0];
/** Reading every unseen row for each streamed word would cost too much. */
const UNSEEN_SUMMARY_MS = 1_000;
/** The same for the receipts while a history streams in. */
const RECEIPT_MS = 300;
/** Space above a message that was jumped to. */
const MESSAGE_JUMP_GAP_PX = 8;

export type Item = Record<string, unknown> & { type?: string; id?: string };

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
}

export interface TimelineEnv {
  chatId(): string;
  /** Transcript identity — "root" or the mounted child's id. */
  scope(): string;
  prefs: ViewPreferences;
  /** The banner-backed visibility store — optional so older
   * test mounts keep the default resolution unchanged. */
  visibility?: {
    reasoningMode(k: VisibilityKey): VisibilityMode;
    /** The tool-call display mode — same seam, same scope. */
    toolMode(k: VisibilityKey): VisibilityMode;
    subscribe(k: VisibilityKey, listener: (state: VisibilityState) => void): () => void;
  };
  emit(command: string, extra?: Record<string, unknown>): void;
  /** Forward the browser/native copy capability to tool rows. */
  hostConfirmedCopy?: boolean;
  /** Forward the browser-only inline captured diff viewer. */
  enableDiffViewer?: boolean;
  /** Forward the host native diff review capability to tool rows. */
  hostDiffReview?: boolean;
  /** Where the counts on the first-unseen marker lead. */
  unseenLinks?: UnseenLinks;
  /** A line after each finished turn; absent in a subagent's transcript. */
  receipts?: boolean;
  /** Absent means native VSIX. */
  presentation?: "refreshed";
  /** The refreshed empty state's session facts. Absent keeps the
   * shipped sentence (native and child mounts). */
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

export interface ThoughtRowHandle {
  update(next: Item): void;
  /** Re-resolve openness from the current mode + explicit
   * choices — no data change, no rebuild, identity preserved. */
  reResolve(): void;
  /** The current item view — the copy Hide retains for a
   * truthful re-mount on unhide. */
  item(): Item;
  dispose(): void;
}

/** 3d.5: a refreshed stderr row inside a consecutive run. The head owns the
 * run disclosure; members only render their own text while the run is open. */
export interface StderrRunRow {
  row: HTMLElement;
  textId: string;
  applyRun(
    role: "head" | "member",
    open: boolean,
    count: number,
    controls: string[],
    startup: boolean,
    tail: boolean,
  ): void;
}

export interface TimelineView {
  readonly el: HTMLElement;
  append(item: Item): void;
  patch(id: string, patch: Item): void;
  /** Withdraw a row (unclaimed prompt echo) — removal only. */
  remove(id: string): void;
  /** One op's DOM mutation inside the batched scroll-compensation burst. */
  apply(mutate: () => void): void;
  replaceSnapshot(items: Item[], target: ScrollTarget): void;
  /** The browser-only first-unseen marker, placed before the
   * named row (re-applied on every re-render) or removed on null. */
  setUnseenMarker(itemId: string | null): void;
  /** How many questions wait now, for that marker. */
  setQuestionsWaiting(count: number): void;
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
  /** Re-derive the viewport state from live geometry and emit it. */
  refreshViewport(): void;
  /** Programmatic reading target — newest row, else the
   * timeline itself; false when there is no row to focus. */
  focusNewest(): boolean;
  /** Clear the crash-row single-shot after the host fact moved. */
  resetReconnect(): void;
  /** Route a chat-scoped host copy outcome to the keyed row. */
  copyOutcome(chatId: string, toolCallId: string, field: "input" | "output", outcome: "copied" | "missing" | "no-adapter" | "failed"): boolean;
  /** Route a chat-scoped captured diff state to the keyed row. */
  diffState(chatId: string, toolCallId: string, diffIndex: number, state: import("./toolRowTypes.js").DiffViewState): boolean;
  dispose(): void;
}

const AUTOSCROLL_PIN_PX = 40;
/** 3d.7: the Copied state's life before the button returns to "Copy". */
const COPY_FEEDBACK_MS = 1500;
/** Hard cap on cached image rows — insertion-order LRU, the
 * bound that keeps the heap budget row true with the cache live. */
const IMAGE_ROW_CACHE_CAP = 256;

/** Additive reduced-motion signal — OS-level matchMedia OR
 * the VS Code body class. Evaluated at render time only; no listener. */
function reducedMotion(): boolean {
  // Optional-chained: the production webview always has both, but partial
  // test contexts mount the timeline without them (the call is
  // unconditional in replaceSnapshot).
  return (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)
    || (document.body?.classList.contains("vscode-reduce-motion") ?? false);
}

/** An elapsed duration, not a date — the one renderer-side
 * format in the timeline (mm:ss, zero-padded, minutes may pass 59). */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/** 3d.7: the fence info string marked writes as `language-*` on `<code>`.
 * Host-sanitized class text only — the label is rendered via textContent. */
function codeLanguage(className: string): string | null {
  for (const part of className.split(/\s+/)) {
    if (part.startsWith("language-") && part.length > "language-".length) {
      return part.slice("language-".length);
    }
  }
  return null;
}

/** 3d.7: browser-only code-block chrome for a host-sanitized markdown body —
 * a language label and a Copy action around each `pre`, never around the row.
 * Idempotent per `pre` (`data-decorated`), and a no-op without either
 * affordance, so the native mount keeps marked's own markup untouched. */
export type DecorateCodeBlocks = (
  body: HTMLElement,
  copyText?: (text: string) => Promise<"copied" | "copy-failed">,
) => void;

export function decorateCodeBlocks(
  body: HTMLElement,
  copyText?: (text: string) => Promise<"copied" | "copy-failed">,
): void {
  for (const pre of Array.from(body.querySelectorAll("pre"))) {
    if (pre.dataset.decorated === "1") continue;
    pre.dataset.decorated = "1";
    const language = codeLanguage(pre.querySelector("code")?.className ?? "");
    const wrapper = h("div", "code-block");
    const head = h("div", "code-head");
    if (language !== null) {
      const label = h("span", "code-lang");
      label.textContent = language;
      head.appendChild(label);
    }
    if (copyText !== undefined) {
      const button = h("button", "code-copy acp-btn");
      button.setAttribute("type", "button");
      button.setAttribute("data-variant", "ghost");
      button.textContent = "Copy";
      button.addEventListener("click", () => {
        // The body is read at click time: a streaming re-render may have
        // replaced the code since this button was built.
        const text = pre.textContent ?? "";
        try {
          void copyText(text).then((outcome) => {
            if (outcome !== "copied") return;
            button.textContent = "Copied";
            if (typeof setTimeout !== "function") return;
            setTimeout(() => { button.textContent = "Copy"; }, COPY_FEEDBACK_MS);
          }, () => undefined);
        } catch {
          /* a bridge that throws instead of rejecting is a failed copy */
        }
      });
      head.appendChild(button);
    }
    if (head.children.length === 0) continue;
    pre.replaceWith(wrapper);
    wrapper.append(head, pre);
  }
}

interface ScrollBurst {
  preScrollTop: number;
  preScrollHeight: number;
  /** At the bottom before the first mutation; the 40px edge is inclusive. */
  pinned: boolean;
  /** By item id: where a patched row was, and how high, before its first patch. */
  patches: Map<string, { row: HTMLElement; top: number; oldHeight: number }>;
  cancel(): void;
}

/** The longest a burst waits where no frame is drawn (a page in the background). */
const FRAME_FALLBACK_MS = 200;

/** Run once before the next drawn frame. Without frames (tests): after this message. */
function beforeNextFrame(run: () => void): () => void {
  let done = false;
  const once = (): void => {
    if (done) return;
    cancel();
    run();
  };
  let frame: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (): void => {
    done = true;
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
  if (typeof requestAnimationFrame === "function") {
    frame = requestAnimationFrame(once);
    timer = setTimeout(once, FRAME_FALLBACK_MS);
    return cancel;
  }
  void Promise.resolve().then(once);
  return () => { done = true; };
}

/** The row-building state the timeline's builders and snapshot paths share,
 * owned by createTimelineView (one record, not scattered closure lets). */
export interface RowCacheState {
  /** One Reconnect activation at a time; host facts clear it. */
  reconnectInFlight: boolean;
  /** Every timeline item's arrival order — what lets a re-mounted frozen
   * thought return to its true position instead of at the end. */
  seqById: Map<string, number>;
  arrivalSeq: number;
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

export function createTimelineView(el: HTMLElement, env: TimelineEnv): TimelineView {
  /** 3d: the browser presentation. Every refreshed transcript rule (and every
   * refreshed DOM addition) is scoped on this; the native mount never sets it. */
  const refreshed = env.presentation === "refreshed";
  if (refreshed) el.dataset.presentation = "refreshed";
  const toolRows = createToolRowHost({
    chatId: env.chatId,
    scope: env.scope,
    prefs: env.prefs,
    visibility: env.visibility,
    hostConfirmedCopy: env.hostConfirmedCopy,
    enableDiffViewer: env.enableDiffViewer,
    hostDiffReview: env.hostDiffReview,
    presentation: env.presentation,
    emit(intent) {
      switch (intent.t) {
        case "open-location":
          env.emit("tool/open-location", { chatId: env.chatId(), toolCallId: intent.toolCallId, locationIndex: intent.locationIndex });
          break;
        case "copy-raw":
          env.emit("tool/copy-raw", { chatId: env.chatId(), toolCallId: intent.toolCallId, field: intent.field });
          break;
        case "review-diff":
          env.emit("tool/review-diff", { chatId: env.chatId(), toolCallId: intent.toolCallId, diffIndex: intent.diffIndex });
          break;
        case "cancel-item":
          env.emit("tool/cancel-item", { chatId: env.chatId(), toolRowId: intent.toolRowId });
          break;
      }
    },
  });

  let burst: ScrollBurst | null = null;
  /** Inside apply(): the burst is not complete yet. */
  let mutating = false;
  let disposed = false;
  /** The row the first-unseen marker precedes, null when none. */
  let unseenItemId: string | null = null;
  const unseenMarker = createUnseenMarker(document, env.unseenLinks);
  let questionsWaiting = 0;
  let summaryTimer: ReturnType<typeof setTimeout> | undefined;

  /** Say again what happened since the marker: now, or soon while rows stream in. */
  function summarizeUnseen(now: boolean): void {
    if (disposed || unseenItemId === null || unseenMarker.element() === null) return;
    if (!now) {
      summaryTimer ??= setTimeout(() => { summaryTimer = undefined; summarizeUnseen(true); }, UNSEEN_SUMMARY_MS);
      return;
    }
    clearTimeout(summaryTimer);
    summaryTimer = undefined;
    unseenMarker.describe(awaySummary(transcript.items(), unseenItemId, questionsWaiting));
  }
  const receiptRows = env.receipts !== true ? undefined
    : createTurnReceiptRows(el, node => restyleStderrRunAround(node));
  let turnRunning = false;
  let receiptTimer: ReturnType<typeof setTimeout> | undefined;

  function syncReceipts(): void {
    clearTimeout(receiptTimer);
    receiptTimer = undefined;
    if (disposed || receiptRows === undefined) return;
    const items = transcript.items();
    const topOf = (id: string): HTMLElement | undefined => {
      const row = el.querySelector<HTMLElement>(`[data-id="${cssEscape(id)}"]`);
      return row != null ? topLevelNode(row) : undefined;
    };
    const changed = receiptRows.sync(turnReceipts(items, { running: turnRunning }), ({ rowId, nextIndex }) => {
      if (nextIndex === undefined) return null;
      const last = topOf(rowId);
      // The next row can be hidden by a display mode, or folded with this turn's last.
      for (let index = nextIndex; index < items.length; index++) {
        const top = topOf(items[index]!.id);
        if (top === undefined || top === last) continue;
        const marker = unseenMarker.element();
        return marker !== null && marker.nextElementSibling === top ? marker : top;
      }
      return null;
    });
    // A line that stood between two tool rows kept them from folding.
    if (changed) syncToolRuns();
  }
  /** Outside of an op. A line can come in above the reader, and `apply` only
   * makes up for rows that grow; at the bottom it follows. */
  function placeReceipts(): void {
    if (disposed) return;
    settle();
    if (nearBottom()) apply(syncReceipts);
    else withScrollAnchor(syncReceipts);
  }
  /** Now, or soon while a history streams in. */
  function receiptsChanged(item: object | undefined): void {
    if (receiptRows === undefined || !changesReceipts(item, turnRunning)) return;
    if (turnRunning || item === undefined || (item as Item).turnMs !== undefined) syncReceipts();
    else receiptTimer ??= setTimeout(placeReceipts, RECEIPT_MS);
  }
  /** The last programmatic reading target — its temporary
   * `tabindex="-1"` is released on the next activation. */
  let focusTarget: HTMLElement | null = null;
  /** Only release a tabindex this component added; a pre-existing
   * `-1` (the child shell's cancel-focus hand-off target) always survives. */
  let focusTargetTabindexAdded = false;

  function nearBottom(): boolean {
    return el.scrollHeight - el.scrollTop - el.clientHeight <= AUTOSCROLL_PIN_PX;
  }

  /** The single emission point. `grewBelow` is one-shot and never
   * latched here; every other caller passes false. */
  function reportViewport(grewBelow: boolean): void {
    // An open burst reports when it settles; until then the bottom is ahead of a follower.
    if (disposed || burst !== null || env.onViewport === undefined) return;
    env.onViewport({ detached: !nearBottom(), grewBelow });
  }

  const onScroll = (): void => reportViewport(false);
  el.addEventListener("scroll", onScroll);
  // Geometry can change with no scroll event and no burst — composer
  // drag/keys, pane resize, the load overlay, options-panel toggling. Observe
  // the box so a detached reader always has the control and a returned one
  // never keeps it. The callback only writes the control, never this box.
  const resizeObserver = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => reportViewport(false))
    : null;
  resizeObserver?.observe(el);
  /** Keyed stderr rows — in-place update handles. */
  const stderrRows = new Map<string, (next: Item) => void>();
  /** 3d.5: the refreshed stderr rows' run handle (head disclosure + members). */
  const stderrRunRows = new Map<string, StderrRunRow>();
  /** Keyed plan rows — the root persists, the ul children
   * are rebuilt from the complete host entry list on every update. */
  const planRows = new Map<string, (next: Item) => void>();
  /** Keyed thought rows — disclosure, focus and the elapsed
   * interval live with the row, never with a rebuild. */
  const thoughtRows = new Map<string, ThoughtRowHandle>();
  /** Keyed directed-message rows — in-place update
   * handles so a sessionMessage patch never falls through to the buildRow +
   * replaceWith fallback (same discipline as stderrRows). */
  const directedRows = new Map<string, (next: Item) => void>();
  /** Thought items parked while Hide unmounts their rows.
   * Atomic unmount (dispose handle + remove node together)
   * plus a retained item copy, so `patch` on a hidden id never reaches the
   * buildRow + replaceWith fallback. */
  const frozenThoughts = new Map<string, { item: Item; seq: number }>();
  /** Tool items parked while tool calls are Hidden — the same
   * locked design as frozenThoughts (visual-only hiding; the host copy
   * stays so Show re-mounts truthfully and patches never lose data). */
  const hiddenToolItems = new Map<string, Item>();
  /** The last full host snapshot per tool id — the row component keeps
   * its item view private, so this is the copy Hide retains at unmount. */
  const lastToolItems = new Map<string, Item>();
  const transcript = createTranscript();
  const rowCache: RowCacheState = {
    reconnectInFlight: false,
    seqById: new Map<string, number>(),
    arrivalSeq: 0,
    played: new Set<string>(),
    rowHashById: new Map<string, string>(),
    rowMotionById: new Map<string, boolean>(),
    imageRowCache: new Map<string, { row: HTMLElement; reducedMotion: boolean }>(),
  };
  /** Folded runs of finished tool calls, keyed by the first member's id. */
  const groups = new Map<string, ToolRunGroup>();
  function reasoningHidden(): boolean {
    return env.visibility?.reasoningMode({ chatId: env.chatId(), scope: env.scope() }) === "hide";
  }
  function toolMode(): VisibilityMode {
    return env.visibility?.toolMode({ chatId: env.chatId(), scope: env.scope() }) ?? "auto";
  }
  function toolsHidden(): boolean {
    return toolMode() === "hide";
  }
  function toolRunPrefsKey(firstId: string): { chatId: string; scope: string; itemId: string; kind: "tool-run" } {
    return { chatId: env.chatId(), scope: env.scope(), itemId: firstId, kind: "tool-run" };
  }
  function topLevelNode(node: HTMLElement): HTMLElement | undefined {
    let cur: HTMLElement | undefined = node;
    while (cur !== undefined && cur.parentElement !== el) {
      cur = cur.parentElement as HTMLElement | undefined;
    }
    return cur;
  }
  function groupByContainer(container: HTMLElement): ToolRunGroup | undefined {
    for (const group of groups.values()) if (group.container === container) return group;
    return undefined;
  }
  /** A row inside a collapsed run contributes no height and has no real rect. */
  function foldedRunMember(row: HTMLElement): boolean {
    const group = typeof row.closest === "function" ? row.closest(".tool-run") as HTMLElement | null : null;
    return group != null && !group.classList.contains("open");
  }
  /** Whether `node` is attached inside the timeline root. */
  function insideTimeline(node: HTMLElement): boolean {
    for (let cur: HTMLElement | null | undefined = node; cur != null; cur = cur.parentElement) {
      if (cur === el) return true;
    }
    return false;
  }
  /** The focused control when it is inside the timeline — the one element a
   * DOM move in here can displace to `<body>`. */
  function timelineFocus(): HTMLElement | null {
    const active = document.activeElement as HTMLElement | null;
    if (active === null || active === undefined || active === el || active === (document.body as HTMLElement | null)) return null;
    return insideTimeline(active) ? active : null;
  }
  /** The run container holding `node`, if any (walks ancestors — the fake DOM
   * only matches single-class selectors, and real DOM closest is equivalent). */
  function enclosingRun(node: HTMLElement): ToolRunGroup | undefined {
    for (let cur: HTMLElement | null | undefined = node; cur != null && cur !== el; cur = cur.parentElement) {
      if (isToolRunContainer(cur)) return groupByContainer(cur);
    }
    return undefined;
  }
  /** Put focus back where the run moves took it: the same control when it is
   * visible, or the collapse summary when its row folded into a closed run.
   * A node the move detached is never refocused. */
  function restoreTimelineFocus(active: HTMLElement | null): void {
    if (active === null || disposed || !insideTimeline(active)) return;
    const run = enclosingRun(active);
    const target = run !== undefined && !run.open && run.body.contains(active) ? run.summary : active;
    if (document.activeElement === target) return;
    target.focus({ preventScroll: true });
  }
  function focusFirstInRow(row: HTMLElement | undefined): void {
    const target = row?.querySelector<HTMLElement>("button, a[href], input, select, textarea, [tabindex]") ?? null;
    if (target !== null && insideTimeline(target)) target.focus({ preventScroll: true });
  }
  /** Move a run's original rows back out to the timeline and drop its summary. */
  function dissolveGroup(group: ToolRunGroup): void {
    const focus = timelineFocus();
    const summaryFocused = focus !== null && focus === group.summary;
    const firstRow = childElements(group.body)[0];
    for (const row of childElements(group.body)) el.insertBefore(row, group.container);
    group.container.remove();
    if (groups.get(group.key) === group) groups.delete(group.key);
    if (summaryFocused) {
      // The gone summary cannot keep focus; land on the first restored row's
      // control instead of letting focus fall to `<body>`.
      focusFirstInRow(firstRow);
      return;
    }
    restoreTimelineFocus(focus);
  }
  function dissolveAllGroups(): void {
    for (const group of [...groups.values()]) dissolveGroup(group);
  }
  function toggleToolRun(group: ToolRunGroup): void {
    const key = toolRunPrefsKey(group.key);
    const next = !env.prefs.isOpen(key);
    env.prefs.setExplicit(key, next);
    setToolRunOpen(group, next);
  }
  function revealRow(id: string): HTMLElement | undefined {
    const row = el.querySelector<HTMLElement>(`[data-id="${cssEscape(id)}"]`);
    if (row == null) return undefined;
    settle();
    if (foldedRunMember(row)) {
      const container = topLevelNode(row);
      const group = container === undefined ? undefined : groupByContainer(container);
      if (group !== undefined) toggleToolRun(group);
    }
    toolRows.open(id);
    return row;
  }
  function runnableToolRow(node: HTMLElement): boolean {
    if (!node.classList.contains("tool") || !node.classList.contains("row")) return false;
    const id = node.dataset.id ?? "";
    if (id === "") return false;
    const item = lastToolItems.get(id);
    if (item === undefined) return false;
    return isSuccessStatus(String(item.status ?? ""));
  }
  function runSeqRange(container: HTMLElement): [number, number] | undefined {
    const body = toolRunBody(container);
    if (body === undefined) return undefined;
    const rows = childElements(body);
    let lo: number | undefined;
    let hi: number | undefined;
    for (const row of rows) {
      const seq = rowCache.seqById.get(row.dataset.id ?? "");
      if (seq === undefined) continue;
      if (lo === undefined || seq < lo) lo = seq;
      if (hi === undefined || seq > hi) hi = seq;
    }
    return lo === undefined || hi === undefined ? undefined : [lo, hi];
  }
  /** Recompute folded runs (Auto-collapse / Collapsed only) without recreating
   * the original row nodes: the rows move into or out of the group body. */
  function syncToolRuns(): void {
    if (disposed) return;
    const focus = timelineFocus();
    if (toolsHidden() || toolMode() === "show") {
      dissolveAllGroups();
      restoreTimelineFocus(focus);
      return;
    }
    type LogicalRow = { kind: "tool" | "barrier"; node: HTMLElement; id?: string };
    const logical: LogicalRow[] = [];
    for (const child of childElements(el)) {
      if (isToolRunContainer(child)) {
        const body = toolRunBody(child);
        if (body === undefined) {
          logical.push({ kind: "barrier", node: child });
          continue;
        }
        for (const member of childElements(body)) {
          if (runnableToolRow(member)) logical.push({ kind: "tool", node: member, id: member.dataset.id ?? "" });
          else logical.push({ kind: "barrier", node: member });
        }
      } else if (runnableToolRow(child)) {
        logical.push({ kind: "tool", node: child, id: child.dataset.id ?? "" });
      } else {
        logical.push({ kind: "barrier", node: child });
      }
    }
    type RunPlan = { key: string; ids: string[]; nodes: HTMLElement[]; start: number };
    const runs: RunPlan[] = [];
    for (let i = 0; i < logical.length;) {
      if (logical[i]!.kind !== "tool") { i++; continue; }
      let j = i;
      while (j < logical.length && logical[j]!.kind === "tool") j++;
      if (j - i >= 2) {
        const members = logical.slice(i, j);
        runs.push({
          key: members[0]!.id!,
          ids: members.map((m) => m.id!),
          nodes: members.map((m) => m.node),
          start: i,
        });
      }
      i = j;
    }
    const desiredKeys = new Set(runs.map((run) => run.key));
    for (const group of [...groups.values()]) {
      if (!desiredKeys.has(group.key)) dissolveGroup(group);
    }
    const runGroups: ToolRunGroup[] = [];
    for (const run of runs) {
      let group = groups.get(run.key);
      if (group === undefined) {
        group = createToolRunGroup(run.key, env.prefs.isOpen(toolRunPrefsKey(run.key)));
        const created = group;
        created.summary.addEventListener("click", () => toggleToolRun(created));
        groups.set(run.key, group);
        el.appendChild(group.container);
      }
      const items = run.ids.map((id) => lastToolItems.get(id)).filter((item): item is Item => item !== undefined);
      updateToolRunSummary(group, items as ToolRowItem[]);
      const open = env.prefs.isOpen(toolRunPrefsKey(run.key));
      if (group.open !== open) setToolRunOpen(group, open);
      for (let i = 0; i < run.nodes.length; i++) {
        const node = run.nodes[i]!;
        const current = childElements(group.body)[i];
        if (current !== node) group.body.insertBefore(node, current ?? null);
      }
      runGroups.push(group);
    }
    const desiredTop: HTMLElement[] = [];
    const runByStart = new Map<number, number>();
    for (let r = 0; r < runs.length; r++) runByStart.set(runs[r]!.start, r);
    for (let i = 0; i < logical.length; i++) {
      const r = runByStart.get(i);
      if (r !== undefined) {
        const run = runs[r]!;
        desiredTop.push(runGroups[r]!.container);
        i += run.nodes.length - 1;
      } else {
        desiredTop.push(logical[i]!.node);
      }
    }
    // One pass with a sibling cursor: this runs on every append and tool
    // patch, so it must stay linear in the timeline length.
    const current = childElements(el);
    let at = 0;
    for (const want of desiredTop) {
      const here = current[at];
      if (here === want) {
        at++;
        continue;
      }
      el.insertBefore(want, here ?? null);
      // `want` moved from later in the list (or from a group body); skip it
      // when the cursor reaches its old slot.
      const old = current.indexOf(want, at);
      if (old !== -1) current.splice(old, 1);
    }
    restoreTimelineFocus(focus);
  }
  registerTimelineToolRunSync(el, syncToolRuns);
  /** Unmount a thought row atomically: dispose the handle (stops the elapsed
   * interval) and remove the node together, parking the item copy for a
   * truthful unhide (node and handle never diverge). */
  function unmountThought(id: string): void {
    const handle = thoughtRows.get(id);
    if (handle === undefined) return;
    frozenThoughts.set(id, { item: handle.item(), seq: rowCache.seqById.get(id) ?? rowCache.arrivalSeq++ });
    handle.dispose();
    thoughtRows.delete(id);
    el.querySelector(`[data-id="${cssEscape(id)}"]`)?.remove();
  }
  /** Mount a built row with the timestamp + arrival bookkeeping, inserting a
   * re-mounted frozen row before the first row that arrived after it. */
  function insertRow(row: HTMLElement, item: Item, seqOverride?: number): void {
    applyTimestamp(row, item);
    const id = typeof item.id === "string" ? item.id : "";
    const seq = seqOverride !== undefined ? seqOverride : id !== "" ? (rowCache.seqById.get(id) ?? rowCache.arrivalSeq++) : undefined;
    if (id !== "" && seq !== undefined) rowCache.seqById.set(id, seq);
    // An id-less question card records the item it follows; a
    // re-mounted row must land before it rather than after.
    const cardAfter = id !== ""
      ? (Array.from(el.children as HTMLCollectionOf<HTMLElement>) as HTMLElement[]).find(
        (c) => c.classList.contains("question-turn") && c.dataset.afterId === id,
      )
      : undefined;
    if (cardAfter) {
      el.insertBefore(row, cardAfter);
    } else if (seq !== undefined) {
      for (;;) {
        let ref: HTMLElement | undefined;
        let split: ToolRunGroup | undefined;
        for (const c of childElements(el)) {
          if (isToolRunContainer(c)) {
            const range = runSeqRange(c);
            if (range === undefined) continue;
            if (seq < range[0]) { ref = c; break; }
            if (seq <= range[1]) { split = groupByContainer(c); break; }
            continue;
          }
          const s = rowCache.seqById.get(c.dataset.id ?? "");
          if (s !== undefined && s > seq) { ref = c; break; }
        }
        if (split !== undefined) {
          dissolveGroup(split);
          continue;
        }
        if (ref) el.insertBefore(row, ref);
        else el.appendChild(row);
        break;
      }
    } else {
      el.appendChild(row);
    }
    restyleStderrRunAround(row);
  }
  /** A tool item's hidden-mount form — the full row while
   * shown, one compact failure notice for a failed call while hidden
   * (failure output is never silently discarded), nothing for a non-failed
   * hidden call. */
  function buildToolFailureNotice(item: Item): HTMLElement {
    const id = typeof item.id === "string" ? item.id : "";
    // Renderer-owned constant prefix + host title verbatim via textContent
    // only — no innerHTML, no composed status/date fragment.
    const row = h("div", "row tool-failure");
    row.dataset.id = id;
    const glyph = h("span", "tool-failure-glyph");
    glyph.setAttribute("aria-hidden", "true");
    glyph.textContent = "✗"; // U+2717 — reads without color in high contrast
    const text = h("span", "tool-failure-text");
    text.textContent = `Tool call failed: ${String(item.title ?? "")}`;
    if (env.presentation === "refreshed") {
      // 3b.4: the icon carries the failure in colour; the glyph stays in the
      // DOM as the forced-colors cue, hidden visually while the icon shows.
      row.dataset.presentation = "refreshed";
      glyph.classList.add("sr-only");
      row.append(icon("circle-x", 14), glyph, text);
    } else {
      row.append(glyph, text);
    }
    return row;
  }
  /** Mount the right row for a tool item under the current tool visibility. */
  function appendToolRow(item: Item): void {
    const id = typeof item.id === "string" ? item.id : "";
    lastToolItems.set(id, { ...item });
    if (toolsHidden()) {
      hiddenToolItems.set(id, { ...item });
      // Retain the arrival order now — a non-failed notice-less copy must
      // still re-mount before rows that arrived after it on Show.
      if (id !== "" && !rowCache.seqById.has(id)) rowCache.seqById.set(id, rowCache.arrivalSeq++);
      if (item.status === "failed") {
        const notice = buildToolFailureNotice(item);
        insertRow(notice, item);
      }
      syncEmpty();
      return;
    }
    const row = buildRow(item);
    if (row) insertRow(row, item);
    syncToolRuns();
    syncEmpty();
  }
  /** Mode changes re-resolve mounted thought
   * rows in place; Hide atomically unmounts + parks them, unhide re-mounts
   * every parked copy through the normal buildRow path so `elapsedText()`
   * recomputes truthfully (frozen at endedAt − createdAt, or from createdAt
   * while still running — the label is absolute, never a counter). */
  const unsubVisibility = env.visibility?.subscribe(
    { chatId: env.chatId(), scope: env.scope() },
    () => {
      if (disposed) return;
      withScrollAnchor(() => {
        if (reasoningHidden()) {
          for (const id of [...thoughtRows.keys()]) unmountThought(id);
        } else {
          const parked = [...frozenThoughts.entries()].sort((a, b) => a[1].seq - b[1].seq);
          frozenThoughts.clear();
          for (const [, rec] of parked) {
            const row = buildRow(rec.item);
            if (row) insertRow(row, rec.item, rec.seq);
          }
          if (parked.length > 0) syncEmpty();
          for (const handle of thoughtRows.values()) handle.reResolve();
        }
        applyToolVisibility();
        syncReceipts();
      });
    },
  );
  /** Hide unmounts every mounted tool row atomically (handle
   * + node together) retaining the item copy; a failed one mounts its notice.
   * Shown re-mounts every retained copy in true order, removes notices, and
   * re-resolves every mounted row's openness from the current mode in place
   * (Auto-collapse / Collapsed / Show) — identity and focus survive. */
  function applyToolVisibility(): void {
    if (toolsHidden() || toolMode() === "show") dissolveAllGroups();
    if (toolsHidden()) {
      // The fake DOM does not parse compound ".row.tool" selectors — walk
      // children and test classes directly (same discipline as syncEmpty).
      for (const row of Array.from(el.children as HTMLCollectionOf<HTMLElement>).filter(
        (c) => c.classList.contains("tool"),
      )) {
        const id = row.dataset.id ?? "";
        if (id === "") continue;
        toolRows.dispose(id);
        hiddenToolItems.set(id, { ...lastToolItems.get(id) ?? { type: "tool", id } });
        row.remove();
      }
      // Failed hidden calls surface their notice (hide time).
      for (const [id, item] of hiddenToolItems) {
        // The fake DOM's querySelector yields undefined, the real one null.
        if (item.status === "failed" && el.querySelector(`[data-id="${cssEscape(id)}"]`) == null) {
          insertRow(buildToolFailureNotice(item), item);
        }
      }
      syncEmpty();
      return;
    }
    // Shown: remove every notice, re-mount retained copies through buildRow
    // (the mount itself resolves openness from the mode), then re-resolve
    // every other mounted row through the SAME handle — never a rebuilt row.
    for (const notice of Array.from(el.children as HTMLCollectionOf<HTMLElement>).filter(
      (c) => c.classList.contains("tool-failure"),
    )) notice.remove();
    if (hiddenToolItems.size > 0) {
      const entries = [...hiddenToolItems.entries()].sort(
        (a, b) => (rowCache.seqById.get(a[0]) ?? 0) - (rowCache.seqById.get(b[0]) ?? 0),
      );
      hiddenToolItems.clear();
      for (const [, item] of entries) {
        const row = buildRow(item);
        if (row) insertRow(row, item);
      }
    }
    toolRows.reResolveAll();
    syncToolRuns();
    syncEmpty();
  }

  /** Row's offset inside the scroll container's content space. `[data-role='timeline']` is
   * position-static, so the rect delta plus the current scroll is the only
   * container-relative source (document-absolute `offsetTop` includes the
   * banner above the timeline). */
  function rowTop(row: HTMLElement): number {
    const rowRect = row.getBoundingClientRect();
    const containerRect = el.getBoundingClientRect();
    return rowRect.top - containerRect.top + el.scrollTop;
  }

  /** Visibility mutations (unmount/re-mount, re-resolve height
   * changes) run outside apply()'s growth burst. Anchor the first row under
   * the viewport top and restore its viewport offset after the DOM writes so
   * a Hide/Show toggle never moves the reader. */
  function withScrollAnchor(mutate: () => void): void {
    settle();
    const preScrollTop = el.scrollTop;
    const anchors = childElements(el)
      .map((node) => {
        const top = rowTop(node);
        return { node, offset: top - preScrollTop, bottom: top + offsetHeight(node) };
      })
      .filter((a) => a.bottom > preScrollTop);
    mutate();
    // Prefer the first still-mounted row; the anchor itself may be hidden.
    for (const a of anchors) {
      if (a.node.parentElement !== el) continue;
      const next = rowTop(a.node) - a.offset;
      if (next !== el.scrollTop) el.scrollTop = next;
      break;
    }
    reportViewport(false);
  }

  /** The host timestamp is assigned verbatim on every row
   * root — the renderer never formats or composes a date string. */
  function applyTimestamp(row: HTMLElement, item: Item): void {
    if (typeof item.createdAtLabel === "string" && item.createdAtLabel !== "") row.title = item.createdAtLabel;
    else row.removeAttribute("title");
    if (typeof item.createdAt === "number" && Number.isFinite(item.createdAt)) {
      row.dataset.createdAt = String(item.createdAt);
    } else {
      delete row.dataset.createdAt;
    }
  }

  /** Reuse guard: a harvested row may be re-served only
   * when the full presentation payload is byte-identical. Reuse is correct
   * today because the host derives every image field from the bytes
   * (imageIngress.ts: hash = sha256 of the decoded data, alt/dims/size from
   * decode). If a future field varies independently of the bytes, the
   * comparison below fails and the row builds fresh — never served stale. */
  function reuseMatchesItem(row: HTMLElement, item: Item): boolean {
    const img = childElements(row)[0];
    if (img === undefined) return false;
    const title = typeof item.title === "string" && item.title.length > 0 ? item.title : null;
    return (
      img.getAttribute("src") === String(item.src ?? "") &&
      img.getAttribute("alt") === String(item.alt ?? "") &&
      img.getAttribute("width") === String(item.width ?? "") &&
      img.getAttribute("height") === String(item.height ?? "") &&
      img.getAttribute("title") === title
    );
  }

  /** Mutations of one frame share one burst: reading the layout after every
   * streamed message makes the browser restyle the page for each of them. */
  function apply(mutate: () => void): void {
    if (disposed) return;
    if (burst === null) {
      const preScrollTop = el.scrollTop;
      const preScrollHeight = el.scrollHeight;
      burst = {
        preScrollTop,
        preScrollHeight,
        pinned: preScrollHeight - preScrollTop - el.clientHeight <= AUTOSCROLL_PIN_PX,
        patches: new Map(),
        cancel: beforeNextFrame(settle),
      };
    }
    const outer = mutating;
    mutating = true;
    try { mutate(); } finally { mutating = outer; }
  }

  /** Finish the open burst: follow the bottom, or keep the reader's place.
   * Whoever reads or moves the scroll position calls this first. */
  function settle(): void {
    if (burst === null || mutating) return;
    const b = burst;
    burst = null;
    b.cancel();
    if (disposed) return;
    const scrollTop = el.scrollTop;
    // The reader can scroll between the first mutation and the frame.
    const pinned = b.preScrollHeight - scrollTop - el.clientHeight <= AUTOSCROLL_PIN_PX ||
      (scrollTop !== b.preScrollTop && nearBottom());
    let aboveDelta = 0;
    if (pinned) {
      // Layout guard: under the options panel's display:none the raw pin
      // test reads true and would snap a detached reader.
      if (el.clientHeight > 0) el.scrollTop = el.scrollHeight; // follow
    } else {
      for (const p of b.patches.values()) {
        const grown = offsetHeight(p.row) - p.oldHeight;
        if (grown > 0 && p.top < b.preScrollTop) aboveDelta += grown;
      }
      if (aboveDelta > 0) el.scrollTop = scrollTop + aboveDelta; // once per flush
    }
    // Growth above the viewport was compensated, so only the remainder
    // landed below the reader.
    const growth = el.scrollHeight - b.preScrollHeight;
    reportViewport(!pinned && growth - aboveDelta > 0);
  }

  /** The guidance node. Refreshed mounts follow the session; the
   * native mount keeps the shipped sentence byte-for-byte. */
  function buildEmpty(): HTMLElement {
    const empty = h("div", "empty");
    empty.dataset.role = "timeline-empty";
    const facts = refreshed ? env.sessionState?.() : undefined;
    if (facts === undefined) {
      empty.textContent = "No messages yet — send a prompt to begin.";
      return empty;
    }
    if (facts.ready) {
      empty.textContent = "Ready. Send a message to begin.";
      return empty;
    }
    const label = h("span");
    const name = facts.agentName.trim();
    label.textContent = name.length > 0 ? `Starting ${name}…` : "Starting the agent…";
    empty.append(icon("loader", 16), label);
    return empty;
  }

  /** Guidance exists exactly when no real timeline item exists — derived
   * at every append/replace boundary, never a one-time snapshot branch. */
  function syncEmpty(): void {
    const existing = el.querySelector("[data-role='timeline-empty']");
    const hasReal = childElements(el).some((c) =>
      (c.dataset.id !== undefined && c.dataset.id !== "")
      || c.classList.contains("question-turn")
      || isToolRunContainer(c));
    if (hasReal) {
      if (existing) {
        // 3d.5: the guidance node separates the first stderr row from the
        // next; removing it merges what is now adjacent.
        const previous = existing.previousElementSibling;
        const next = existing.nextElementSibling;
        existing.remove();
        restyleStderrRunAround(previous);
        restyleStderrRunAround(next);
      }
      return;
    }
    if (existing) return;
    el.appendChild(buildEmpty());
  }

  /** Readiness and the agent name are live facts; the guidance is
   * rebuilt only while it is the transcript's sole row. */
  function refreshEmpty(): void {
    if (disposed) return;
    el.querySelector("[data-role='timeline-empty']")?.remove();
    syncEmpty();
  }

  /** Exactly one marker, re-placed (not re-created) after a rebuild. */
  function syncUnseenMarker(): void {
    // 3d.5: the marker is a direct child, so it separates the stderr rows on
    // either side. Placing, moving or removing it re-styles those runs.
    const before = unseenMarker.element();
    const neighbours: Array<Element | null> = [
      before?.previousElementSibling ?? null,
      before?.nextElementSibling ?? null,
    ];
    if (disposed || unseenItemId === null) unseenMarker.remove();
    else {
      const row = el.querySelector<HTMLElement>(`[data-id="${cssEscape(unseenItemId)}"]`);
      const top = row != null ? topLevelNode(row) : undefined;
      unseenMarker.place(el, top ?? null);
    }
    const after = unseenMarker.element();
    neighbours.push(after?.previousElementSibling ?? null, after?.nextElementSibling ?? null);
    for (const node of neighbours) restyleStderrRunAround(node);
  }

  function applyScrollTarget(target: ScrollTarget): void {
    // Unknown ids degrade to the next stop — scroll-only effect.
    const firstUnseen = target.firstUnseenItemId ?? null;
    if (firstUnseen !== null) {
      const row = resolveAnchorRow(el, firstUnseen);
      if (row) {
        el.scrollTop = rowTop(row); // anchored row at the viewport top
        return;
      }
    }
    // A pinned reader follows new content; a stored anchor from the previous
    // row set must never pull it back after a replay.
    if (target.pinned === true) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    const anchor = target.anchorItemId ?? null;
    if (anchor !== null) {
      const row = resolveAnchorRow(el, anchor);
      if (row) {
        el.scrollTop = rowTop(row); // anchored row at the viewport top
        return;
      }
    }
    el.scrollTop = el.scrollHeight;
  }

  /** 3d.5: is this node a mounted refreshed stderr row of this transcript? */
  function isStderrRow(node: Element | null | undefined): node is HTMLElement {
    return node != null && node.parentElement === el && node.classList.contains("stderr");
  }

  /** 3d.5: restyle only the run(s) adjacent to an inserted or removed row.
   * A stderr row joins the consecutive stderr siblings around it; any other
   * row can split or merge the runs on either side, so their runs restyle. */
  function restyleStderrRunAround(node: Element | null | undefined): void {
    if (!refreshed || node == null) return;
    if (!isStderrRow(node)) {
      const previous = node.previousElementSibling;
      if (isStderrRow(previous)) restyleStderrRunAround(previous);
      const next = node.nextElementSibling;
      if (isStderrRow(next)) restyleStderrRunAround(next);
      return;
    }
    const rows = Array.from(el.children as HTMLCollectionOf<HTMLElement>);
    const index = rows.indexOf(node);
    if (index < 0) return;
    let start = index;
    let end = index;
    while (start > 0 && isStderrRow(rows[start - 1])) start--;
    while (end < rows.length - 1 && isStderrRow(rows[end + 1])) end++;
    const run = rows.slice(start, end + 1);
    const head = run[0]!;
    const headId = head.dataset.id ?? "";
    if (stderrRunRows.get(headId) === undefined) return;
    // A run above the first user message is start-up output.
    const firstUser = rows.findIndex((row) => row.classList.contains("user"));
    const startup = firstUser === -1 || start < firstUser;
    const open = env.prefs.isOpen({ chatId: env.chatId(), scope: env.scope(), itemId: headId, kind: "stderr" });
    const controls = run
      .map((member) => stderrRunRows.get(member.dataset.id ?? "")?.textId)
      .filter((textId): textId is string => textId !== undefined);
    for (let i = 0; i < run.length; i++) {
      stderrRunRows.get(run[i]!.dataset.id ?? "")?.applyRun(
        i === 0 ? "head" : "member",
        open,
        run.length,
        controls,
        startup,
        i === run.length - 1,
      );
    }
  }

  /** 3d.5: one pass after a snapshot rebuild — every run from its first row. */
  function restyleAllStderrRuns(): void {
    if (!refreshed) return;
    const rows = Array.from(el.children as HTMLCollectionOf<HTMLElement>);
    for (let i = 0; i < rows.length; i++) {
      if (!rows[i]!.classList.contains("stderr")) continue;
      if (i > 0 && rows[i - 1]!.classList.contains("stderr")) continue;
      restyleStderrRunAround(rows[i]!);
    }
  }

  function buildRow(item: Item): HTMLElement | null {
    switch (item.type) {
      case "user":
        return buildUserRow(item, env);
      case "agent":
        return buildAgentRow(item, env, refreshed, decorateCodeBlocks);
      case "thought": {
        return buildThoughtRow(item, env, refreshed, decorateCodeBlocks, formatElapsed, thoughtRows);
      }
      case "tool":
        // The keyed tool-row component owns this row.
        return toolRows.build(item as ToolRowItem);
      case "placeholder":
        return buildPlaceholderRow(item);
      case "image":
        return buildImageRow(item, rowCache, reducedMotion, buildRow);
      case "stderr":
        return buildStderrRow(item, env, refreshed, restyleStderrRunAround, stderrRows, stderrRunRows);
      case "plan":
        return buildPlanRow(item, refreshed, planRows);
      case "sessionMessage":
        return buildDirectedRow(item, env, refreshed, decorateCodeBlocks, directedRows);
      case "crash":
        env.onCrashSeen();
        return buildCrashRow(item, env, rowCache);
      case "notice":
        return buildNoticeRow(item);
      default:
        return null;
    }
  }

  function append(item: Item): void {
    if (disposed) return;
    // Tool items route through the visibility-aware path.
    if (item.type === "tool") {
      appendToolRow(item);
      syncUnseenMarker();
      summarizeUnseen(false);
      return;
    }
    if (item.type === "thought" && reasoningHidden()) {
      const id = typeof item.id === "string" ? item.id : "";
      if (id !== "") frozenThoughts.set(id, { item: { ...item }, seq: rowCache.arrivalSeq++ });
      syncEmpty();
      return;
    }
    const row = buildRow(item);
    if (row) {
      insertRow(row, item);
    }
    syncEmpty();
    // An `unseen` frame names its row before the append that creates it
    // arrives, so the retained marker is re-anchored on every append.
    syncUnseenMarker();
    summarizeUnseen(false);
  }

  function patch(id: string, patch: Item): void {
    if (disposed) return;
    summarizeUnseen(false);
    const replaces = typeof patch.type === "string";
    // A patch on a hidden tool id updates the retained copy and
    // its notice — no DOM row exists, so the fallback never runs.
    const hiddenTool = hiddenToolItems.get(id);
    if ((patch.type ?? hiddenTool?.type) === "tool" && hiddenTool !== undefined) {
      const next: Item = replaces ? { ...patch, id } : { ...hiddenTool, ...patch, id };
      hiddenToolItems.set(id, next);
      const last = lastToolItems.get(id);
      if (last !== undefined) lastToolItems.set(id, next);
      if (next.status === "failed") {
        const existing = el.querySelector<HTMLElement>(`[data-id="${cssEscape(id)}"]`);
        if (existing != null && existing.classList.contains("tool-failure")) {
          const text = existing.querySelector<HTMLElement>(".tool-failure-text");
          if (text) text.textContent = `Tool call failed: ${String(next.title ?? "")}`;
          applyTimestamp(existing, next);
        } else if (existing == null) {
          // Patch-time failure arrival: mount the notice.
          insertRow(buildToolFailureNotice(next), next);
          syncEmpty();
        }
      } else {
        // Status no longer failed — the notice goes away (no failure to show).
        const existing = el.querySelector<HTMLElement>(`[data-id="${cssEscape(id)}"]`);
        if (existing != null && existing.classList.contains("tool-failure")) {
          existing.remove();
          syncEmpty();
        }
      }
      return;
    }
    // A patch on a hidden thought id mutates only the retained
    // copy — no DOM node exists, so the buildRow + replaceWith fallback can
    // never run on the hide path.
    const frozenNow = frozenThoughts.get(id);
    if ((patch.type ?? frozenNow?.item.type) === "thought" && frozenNow !== undefined) {
      frozenThoughts.set(id, { item: { ...patch, id }, seq: frozenNow.seq });
      return;
    }
    const existing = el.querySelector<HTMLElement>(`[data-id="${cssEscape(id)}"]`);
    if (!existing) return;
    const folded = foldedRunMember(existing);
    // A follower of the bottom needs no measures, and later patches of a frame add none.
    const known = burst?.patches.get(id);
    const measured = burst !== null && !burst.pinned && !folded && known === undefined;
    const top = known?.top ?? (measured ? rowTop(existing) : 0);
    const oldHeight = known?.oldHeight ?? (measured ? offsetHeight(existing) : 0);
    const full = patch.id ? patch : { ...patch, id };
    const storedTool = (): Item => replaces ? { ...full, id } : { ...(lastToolItems.get(id) ?? {}), ...full, id };
    const record = (row: HTMLElement): void => {
      if (burst !== null && (measured || known !== undefined)) burst.patches.set(id, { row, top, oldHeight });
    };
    // Stateful rows update in place — identity, disclosure state and focus
    // survive the patch; only the keyed host or stderr own state.
    if (full.type === "tool" && toolRows.update(id, full as ToolRowItem)) {
      // Keep the Hide-path copy current: Hide seeds hiddenToolItems from this
      // map, so a call that fails while shown must not lose its notice.
      lastToolItems.set(id, storedTool());
      applyTimestamp(existing, full);
      record(existing);
      if (folded) withScrollAnchor(() => syncToolRuns());
      else syncToolRuns();
      return;
    }
    const stderrUpdate = stderrRows.get(id);
    if (full.type === "stderr" && stderrUpdate !== undefined) {
      stderrUpdate(full);
      applyTimestamp(existing, full);
      record(existing);
      return;
    }
    const planUpdate = planRows.get(id);
    if (full.type === "plan" && planUpdate !== undefined) {
      planUpdate(full);
      applyTimestamp(existing, full);
      record(existing);
      return;
    }
    const directedUpdate = directedRows.get(id);
    if (full.type === "sessionMessage" && directedUpdate !== undefined) {
      directedUpdate(full);
      applyTimestamp(existing, full);
      record(existing);
      return;
    }
    const thoughtUpdate = thoughtRows.get(id);
    if (full.type === "thought" && thoughtUpdate !== undefined) {
      thoughtUpdate.update(full);
      applyTimestamp(existing, full);
      record(existing);
      return;
    }
    if (full.type === "tool") {
      lastToolItems.set(id, storedTool());
    }
    const next = buildRow(full);
    if (next) {
      applyTimestamp(next, full);
      existing.replaceWith(next);
    }
    if (next) record(next);
    if (full.type === "tool") syncToolRuns();
    syncEmpty();
  }

  function remove(id: string): void {
    if (disposed) return;
    stderrRows.delete(id);
    stderrRunRows.delete(id);
    planRows.delete(id);
    directedRows.delete(id);
    frozenThoughts.delete(id);
    hiddenToolItems.delete(id); // A removed hidden tool never resurrects
    lastToolItems.delete(id);
    toolRows.dispose(id);
    rowCache.seqById.delete(id);
    thoughtRows.get(id)?.dispose(); // clears the elapsed interval before unmount
    thoughtRows.delete(id);
    const node = el.querySelector<HTMLElement>(`[data-id="${cssEscape(id)}"]`);
    // 3d.5: the neighbours can merge into one stderr run once the row is gone.
    const previous = node?.previousElementSibling ?? null;
    const next = node?.nextElementSibling ?? null;
    node?.remove();
    restyleStderrRunAround(previous);
    restyleStderrRunAround(next);
    syncToolRuns();
    syncEmpty();
    syncUnseenMarker();
  }

  function replaceSnapshot(items: Item[], target: ScrollTarget): void {
    if (disposed) return;
    settle();
    const appendSnapshotRow = (row: HTMLElement, item: Item): void => {
      applyTimestamp(row, item);
      const id = typeof item.id === "string" ? item.id : "";
      if (id !== "" && !rowCache.seqById.has(id)) rowCache.seqById.set(id, rowCache.arrivalSeq++);
      el.appendChild(row);
    };
    toolRows.disposeAll(); // replay remounts every row handle
    stderrRows.clear();
    stderrRunRows.clear();
    planRows.clear();
    directedRows.clear();
    for (const handle of thoughtRows.values()) handle.dispose();
    thoughtRows.clear();
    // Harvest cacheable image rows BEFORE clearing. A played
    // (click-to-play converted) row is never harvested — replay must show the
    // unplayed shape; only `.row.image` nodes enter the cache, so
    // placeholders/rejects always rebuild fresh.
    const motion = reducedMotion();
    for (const row of childElements(el)) {
      if (!row.classList.contains("row") || !row.classList.contains("image")) continue;
      const id = row.dataset.id;
      const hash = id !== undefined && id !== "" ? rowCache.rowHashById.get(id) : undefined;
      // Only rows built under the CURRENT motion shape may be re-served.
      if (hash === undefined || rowCache.rowMotionById.get(id!) !== motion || rowCache.played.has(id!)) continue;
      rowCache.imageRowCache.delete(hash); // re-set marks the entry fresh (LRU touch)
      rowCache.imageRowCache.set(hash, { row, reducedMotion: motion });
      if (rowCache.imageRowCache.size > IMAGE_ROW_CACHE_CAP) {
        rowCache.imageRowCache.delete(rowCache.imageRowCache.keys().next().value!); // oldest
      }
    }
    rowCache.played.clear();
    frozenThoughts.clear(); // a snapshot is authoritative — the copies rebuild from it
    hiddenToolItems.clear(); // Same authority rule for tool copies
    lastToolItems.clear();
    rowCache.seqById.clear();
    groups.clear(); // containers die with the cleared timeline
    el.textContent = "";
    for (const item of items) {
      // The visibility-aware tool path handles Hide/notice.
      if (item.type === "tool") {
        const id = typeof item.id === "string" ? item.id : "";
        if (id !== "" && toolsHidden()) {
          const copy = { ...item };
          hiddenToolItems.set(id, copy);
          lastToolItems.set(id, copy);
          rowCache.seqById.set(id, rowCache.arrivalSeq++); // true order survives the hide
          if (item.status === "failed") appendSnapshotRow(buildToolFailureNotice(copy), copy);
          continue;
        }
        if (id !== "") lastToolItems.set(id, { ...item });
      }
      if (item.type === "thought" && reasoningHidden()) {
        const id = typeof item.id === "string" ? item.id : "";
        if (id !== "") frozenThoughts.set(id, { item: { ...item }, seq: rowCache.arrivalSeq++ });
        continue;
      }
      let row: HTMLElement | null = null;
      // Reuse seam: an unchanged image (same hash) re-uses the harvested node
      // only when the motion shape matches; everything else builds fresh.
      if (item.type === "image" && typeof item.hash === "string" && item.hash !== "") {
        const cached = rowCache.imageRowCache.get(item.hash);
        if (cached && cached.reducedMotion === motion && reuseMatchesItem(cached.row, item)) {
          rowCache.imageRowCache.delete(item.hash);
          row = cached.row;
          const id = typeof item.id === "string" ? item.id : "";
          if (row.dataset.id !== id) {
            // Duplicate hash across items: keep id↔hash bookkeeping coherent.
            if (row.dataset.id !== undefined && row.dataset.id !== "") rowCache.rowHashById.delete(row.dataset.id);
            if (row.dataset.id !== undefined && row.dataset.id !== "") rowCache.rowMotionById.delete(row.dataset.id);
            row.dataset.id = id;
            rowCache.rowHashById.set(id, item.hash);
            rowCache.rowMotionById.set(id, motion);
          }
        } else if (cached) {
          rowCache.imageRowCache.delete(item.hash); // stale presentation — never re-serve
        }
      }
      if (row === null) row = buildRow(item);
      if (row) {
        appendSnapshotRow(row, item);
      }
    }
    syncToolRuns();
    syncEmpty();
    restyleAllStderrRuns();
    syncUnseenMarker();
    syncReceipts();
    summarizeUnseen(true);
    applyScrollTarget(target);
    reportViewport(false);
  }

  /** Put the keyboard and the screen reader on a row that takes no focus itself. */
  function focusReading(target: HTMLElement): void {
    // Release the previous reading target before re-targeting; removing the
    // attribute from the focused node would blur it in Chromium.
    const retargeting = focusTarget !== target;
    if (focusTarget !== null && retargeting && focusTarget.isConnected
      && focusTarget !== document.activeElement && focusTargetTabindexAdded) {
      focusTarget.removeAttribute("tabindex");
    }
    // Remember only an attribute this component adds; a pre-existing one
    // (the child shell's `[data-role='timeline']` hand-off target) is never released.
    if (retargeting) focusTargetTabindexAdded = !target.hasAttribute("tabindex");
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    focusTarget = target;
    target.focus({ preventScroll: true });
  }

  return {
    el,
    append(item) {
      transcript.apply({ kind: "append", item } as unknown as TranscriptOp);
      append(item);
      receiptsChanged(item);
      if (item.type === "tool") env.onToolsChanged?.();
    },
    patch(id, change) {
      transcript.apply({ kind: "patch", id, patch: change } as unknown as TranscriptOp);
      patch(id, change);
      receiptsChanged(transcript.get(id) ?? change);
      if (lastToolItems.has(id)) env.onToolsChanged?.();
    },
    remove(id) {
      const wasTool = lastToolItems.has(id);
      transcript.apply({ kind: "remove", id });
      remove(id);
      receiptsChanged(undefined);
      if (wasTool) env.onToolsChanged?.();
    },
    apply,
    replaceSnapshot(items, target) {
      transcript.replace({ items } as unknown as Parameters<Transcript["replace"]>[0]);
      replaceSnapshot(items, target);
      env.onToolsChanged?.();
    },
    toolItems: () => [...lastToolItems.values()],
    items: () => transcript.items(),
    jumpToMessage(direction) {
      settle();
      const tops = childElements(el).filter(row => row.classList.contains("user")).map(rowTop);
      const here = el.scrollTop + MESSAGE_JUMP_GAP_PX;
      const target = direction === "previous" ? tops.filter(top => top < here - 1).pop() : tops.find(top => top > here + 1);
      if (target !== undefined) el.scrollTop = target - MESSAGE_JUMP_GAP_PX;
      else if (direction === "next") el.scrollTop = el.scrollHeight;
      reportViewport(false);
    },
    goTo(id) {
      const row = revealRow(id);
      if (row === undefined) return false;
      el.scrollTop = rowTop(row) - MESSAGE_JUMP_GAP_PX;
      reportViewport(false);
      focusReading(row);
      return true;
    },
    setTurnRunning(running) {
      if (running === turnRunning) return;
      turnRunning = running;
      // A turn that begins leaves the line before it: the message that ends the
      // earlier turn can come later, and a line that went and came back would
      // move a reader who is just above the end to the end.
      if (receiptRows !== undefined && !running) placeReceipts();
    },
    revealRow,
    copyOutcome(chatId, toolCallId, field, outcome) {
      return toolRows.copyOutcome(chatId, toolCallId, field, outcome);
    },
    diffState(chatId, toolCallId, diffIndex, state) {
      return toolRows.diffOutcome(chatId, toolCallId, diffIndex, state);
    },
    setUnseenMarker(itemId: string | null): void {
      if (itemId !== unseenItemId) unseenMarker.describe(undefined);
      unseenItemId = itemId;
      syncUnseenMarker();
      summarizeUnseen(true);
    },
    setQuestionsWaiting(count) {
      if (count === questionsWaiting) return;
      questionsWaiting = count;
      summarizeUnseen(true);
    },
    refreshEmpty,
    anchorFromViewport(): string | undefined {
      settle();
      // The unseen marker is a direct child with no item id. It is a
      // separator, not a reading position — skip it instead of reporting none.
      for (const row of childElements(el)) {
        if (isToolRunContainer(row)) {
          const firstId = row.dataset.runId ?? "";
          if (firstId === "") continue;
          if (!row.classList.contains("open")) {
            const top = rowTop(row);
            const bottom = top + offsetHeight(row);
            if (bottom > el.scrollTop) return firstId;
            continue;
          }
          const summary = childElements(row)[0];
          if (summary !== undefined) {
            const top = rowTop(summary);
            const bottom = top + offsetHeight(summary);
            if (bottom > el.scrollTop) return firstId;
          }
          const body = groupByContainer(row)?.body ?? toolRunBody(row);
          if (body !== undefined) {
            for (const member of childElements(body)) {
              const id = member.dataset.id ?? "";
              if (id === "") continue;
              const top = rowTop(member);
              const bottom = top + offsetHeight(member);
              if (bottom > el.scrollTop) return id;
            }
          }
          continue;
        }
        const id = row.dataset.id;
        if (id === undefined || id === "") continue;
        const top = rowTop(row);
        const bottom = top + offsetHeight(row);
        if (bottom > el.scrollTop) return id;
      }
      return undefined;
    },
    nearBottom(): boolean {
      settle();
      return nearBottom();
    },
    scrollToBottom(): void {
      settle();
      el.scrollTop = el.scrollHeight;
      reportViewport(false);
    },
    refreshViewport(): void {
      settle();
      reportViewport(false);
    },
    focusNewest(): boolean {
      if (disposed) return false;
      const rows = childElements(el)
        .filter((node) => node.dataset.role !== "timeline-empty");
      if (rows.length === 0) return false;
      let target: HTMLElement | undefined;
      for (const node of rows) {
        if ((node.dataset.id !== undefined && node.dataset.id !== "") || isToolRunContainer(node)) target = node;
      }
      if (target === undefined) {
        for (const node of rows) if (node.classList.contains("question-turn")) target = node;
      }
      focusReading(target ?? el);
      return true;
    },
    resetReconnect() {
      rowCache.reconnectInFlight = false;
      for (const button of Array.from(el.querySelectorAll<HTMLElement>(".row.crash .btn-secondary"))) {
        button.removeAttribute("aria-busy");
        button.removeAttribute("aria-disabled");
      }
    },
    dispose() {
      clearTimeout(summaryTimer);
      clearTimeout(receiptTimer);
      disposed = true;
      burst?.cancel();
      burst = null;
      registerTimelineToolRunSync(el, null);
      el.removeEventListener("scroll", onScroll);
      resizeObserver?.disconnect();
      unsubVisibility?.();
      toolRows.disposeAll();
      stderrRows.clear();
      stderrRunRows.clear();
      planRows.clear();
      directedRows.clear();
      for (const handle of thoughtRows.values()) handle.dispose();
      thoughtRows.clear();
      frozenThoughts.clear();
      hiddenToolItems.clear();
      lastToolItems.clear();
      groups.clear();
      rowCache.seqById.clear();
      rowCache.played.clear();
      rowCache.rowHashById.clear();
      rowCache.rowMotionById.clear();
      rowCache.imageRowCache.clear();
      unseenMarker.remove();
    },
  };
}
