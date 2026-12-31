// The timeline as a self-contained view component —
// mount/append/patch/replaceSnapshot/dispose over the sole conversation
// scroll region. Owns the keyed tool-row handles, the batched
// growth-compensated autoscroll burst (one per drawn frame), the anchor/first-unseen
// ordering, and the item-count-derived empty state. Settled
// interaction cards stay with the coordinator and render separately.

import { createToolRowHost } from "./toolRow.js";
import { isSuccessStatus, toolRuns } from "../presentation/toolRuns.js";
import type { ToolRowItem } from "./toolRowTypes.js";
import {
  createToolRunGroup,
  isToolRunContainer,
  registerTimelineToolRunSync,
  resolveAnchorRow,
  runAnchorId,
  setToolRunOpen,
  toolRunBody,
  updateToolRunSummary,
  type ToolRunGroup,
} from "./toolRun.js";
import { SHARED_TERMS } from "../presentation/commandCopy.js";
import { icon } from "./icons.js";
import { createTranscript, type Transcript } from "../client/transcript.js";
import { awaySummary } from "../presentation/awaySummary.js";
import type { LastSeenLink } from "../presentation/backToLastSeen.js";
import { changesReceipts, turnReceipts } from "../presentation/turnReceipt.js";
import { createTurnReceiptRows } from "./turnReceiptRows.js";
import { createUnseenMarker } from "./unseenMarker.js";
import { disclosureKey } from "./viewPreferences.js";
import type { VisibilityMode } from "../wire/visibilityMode.js";
import { childElements, h, offsetHeight } from "./dom.js";
import { hasRowId, rowIdOf, rowOf, topLevelRow } from "./timelineDom.js";
import type {
  Item,
  RowCacheState,
  RowHandle,
  ScrollTarget,
  TimelineEnv,
  TimelineView,
} from "./timelineTypes.js";
import { rowId } from "./timelineTypes.js";
import { buildStderrRow } from "./timelineRows/stderr.js";
import { buildCompactionRow } from "./timelineRows/compaction.js";
import { buildPlanRow } from "./timelineRows/plan.js";
import { buildThoughtRow } from "./timelineRows/thought.js";
import { buildDirectedRow } from "./timelineRows/directed.js";
import { buildUserRow } from "./timelineRows/user.js";
import { buildAgentRow } from "./timelineRows/agent.js";
import { buildPlaceholderRow } from "./timelineRows/placeholder.js";
import { buildImageRow } from "./timelineRows/image.js";
import { buildCrashRow } from "./timelineRows/crash.js";
import { buildNoticeRow } from "./timelineRows/notice.js";
import { buildToolFailureRow } from "./timelineRows/toolFailure.js";

// Row-builder contracts live in timelineTypes.ts; the decoration helpers keep
// their historical export path for tests and other importers.
export type {
  Item,
  RowCacheState,
  RowHandle,
  ScrollTarget,
  TimelineEnv,
  TimelineView,
  ViewportState,
} from "./timelineTypes.js";
export { decorateCodeBlocks } from "./codeBlocks.js";
export { formatElapsed } from "./elapsed.js";

type TranscriptOp = Parameters<Transcript["apply"]>[0];
/** Reading every unseen row for each streamed word would cost too much. */
const UNSEEN_SUMMARY_MS = 1_000;
/** The same for the receipts while a history streams in. */
const RECEIPT_MS = 300;
/** Space above a message that was jumped to. */
const MESSAGE_JUMP_GAP_PX = 8;


export const AUTOSCROLL_PIN_PX = 40;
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

export function createTimelineView(el: HTMLElement, env: TimelineEnv): TimelineView {
  const toolRows = createToolRowHost({
    chatId: env.chatId,
    scope: env.scope,
    prefs: env.prefs,
    visibility: env.visibility,
    hostConfirmedCopy: env.hostConfirmedCopy,
    hostDiffReview: env.hostDiffReview,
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
        case "open-session":
          env.emit("child/select", { chatId: env.chatId(), ...(intent.childId === undefined ? {} : { childId: intent.childId }) });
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
  let permissionsWaiting = 0;
  let summaryTimer: ReturnType<typeof setTimeout> | undefined;

  function clearSummaryTimer(): void {
    clearTimeout(summaryTimer);
    summaryTimer = undefined;
  }

  function summaryNow(): ReturnType<typeof awaySummary> {
    if (unseenItemId === null) return undefined;
    return awaySummary(
      transcript.items(),
      unseenItemId,
      { questions: questionsWaiting, permissions: permissionsWaiting },
      turnRunning,
    );
  }

  /** Say again what happened since the marker: now, or soon while rows stream in.
   * `anchor` is false only when the full render's scroll target follows. */
  function summarizeUnseen(now: boolean, anchor = true): void {
    if (disposed || unseenItemId === null || unseenMarker.element() === null) return;
    if (!now) {
      summaryTimer ??= setTimeout(() => { summaryTimer = undefined; summarizeUnseen(true); }, UNSEEN_SUMMARY_MS);
      return;
    }
    clearSummaryTimer();
    const summary = summaryNow();
    if (!unseenMarker.wouldChange(summary)) return;
    if (anchor) withMarkerScrollAnchor(() => unseenMarker.describe(summary));
    else unseenMarker.describe(summary);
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
      const row = rowOf(el, id);
      return row != null ? topLevelRow(el, row) : undefined;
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

  /** The view as it was at the last scroll, follow or look at a resize. */
  let seenHeight = 0;
  let seenTop = -1;
  /** Is this place the end? What grows below the transcript, such as the queue,
   * takes height from it; that does not mean that the reader scrolled up. */
  function atEnd(scrollHeight: number, scrollTop: number): boolean {
    return scrollHeight - scrollTop - Math.max(el.clientHeight, seenHeight) <= AUTOSCROLL_PIN_PX;
  }
  function nearBottom(): boolean {
    return atEnd(el.scrollHeight, el.scrollTop);
  }
  function noteView(): void {
    if (el.clientHeight === 0) return; // under the options panel
    seenHeight = el.clientHeight;
    seenTop = el.scrollTop;
  }
  function onResize(): void {
    if (disposed) return;
    settle();
    if (el.clientHeight > 0 && el.clientHeight < seenHeight && nearBottom()) el.scrollTop = el.scrollHeight;
    noteView();
    reportViewport(false);
  }

  /** The link rule with this view's geometry; no layout reads before a row is remembered. */
  function lastSeenLink(): LastSeenLink | undefined {
    const rule = env.lastSeen;
    if (rule === undefined) return undefined;
    const chatId = env.chatId();
    if (rule.remembered(chatId) === undefined) return undefined;
    return rule.evaluate(chatId, {
      viewportHeight: el.clientHeight,
      exists: id => transcript.positionOf(id) !== undefined,
      shownFrom: id => {
        if (elementOf(id) !== undefined) return id;
        const next = shownRowFrom(id);
        return next === undefined ? undefined : rowIdOf(next) || undefined;
      },
      place: targetId => {
        const node = elementOf(targetId);
        const topRow = node === undefined ? undefined : topLevelRow(el, node);
        if (topRow === undefined) return undefined;
        const marker = unseenMarker.element();
        const includeMarker = marker !== null && marker.nextElementSibling === topRow;
        const rowTopValue = rowTop(topRow);
        return {
          top: rowTopValue - el.scrollTop,
          bottom: rowTopValue + offsetHeight(topRow) - el.scrollTop,
          includeMarker,
        };
      },
    });
  }

  /** The single emission point. `grewBelow` is one-shot and never
   * latched here; every other caller passes false. */
  function reportViewport(grewBelow: boolean): void {
    // An open burst reports when it settles; until then the bottom is ahead of a follower.
    if (disposed || burst !== null || env.onViewport === undefined) return;
    const detached = !nearBottom();
    const link = env.lastSeen === undefined ? undefined : lastSeenLink();
    env.onViewport({
      detached,
      grewBelow,
      ...(env.lastSeen === undefined ? {} : { backToLastSeen: link !== undefined }),
    });
  }

  const onScroll = (): void => {
    // The event of an own follow can come after the box shrank, but before the
    // resize is seen: only a new place is news.
    if (el.scrollTop !== seenTop) noteView();
    reportViewport(false);
  };
  el.addEventListener("scroll", onScroll);
  // Geometry can change with no scroll event and no burst — composer
  // drag/keys, pane resize, the load overlay, options-panel toggling. Observe
  // the box so a detached reader always has the control and a returned one
  // never keeps it. A reader at the end stays there when the box shrinks.
  const resizeObserver = typeof ResizeObserver === "function"
    ? new ResizeObserver(onResize)
    : null;
  resizeObserver?.observe(el);
  const onVisibilityChange = (): void => {
    if (disposed) return;
    settle();
    reportViewport(false);
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  /** Every mounted row by item id, with the shape it was built for. What a
   * display mode hides has no row; its item stays in the transcript. */
  const rows = new Map<string, RowHandle & { readonly shape: string }>();
  const transcript = createTranscript();
  const rowCache: RowCacheState = {
    reconnectInFlight: false,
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
  /** The row an item gets now: its type, one line for a failed call while tool
   * calls are hidden, or none. */
  function shapeOf(item: Item): string | undefined {
    if (item.type === "thought" && reasoningHidden()) return undefined;
    if (item.type === "tool" && toolsHidden()) return item.status === "failed" ? "tool-failure" : undefined;
    return item.type;
  }
  function itemOf(id: string): Item | undefined {
    return transcript.get(id) as Item | undefined;
  }
  const elementOf = (id: string): HTMLElement | undefined => rowOf(el, id) ?? undefined;
  function toolRunPrefsKey(firstId: string) {
    return disclosureKey(env, firstId, "tool-run");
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
    const row = rowOf(el, id);
    if (row == null) return undefined;
    settle();
    if (foldedRunMember(row)) {
      const container = topLevelRow(el, row);
      const group = container === undefined ? undefined : groupByContainer(container);
      if (group !== undefined) toggleToolRun(group);
    }
    toolRows.open(id);
    return row;
  }
  function runnableToolRow(node: HTMLElement): boolean {
    if (!node.classList.contains("tool") || !node.classList.contains("row")) return false;
    const id = rowIdOf(node);
    if (id === "") return false;
    const item = itemOf(id);
    if (item?.type !== "tool") return false;
    return isSuccessStatus(String(item.status ?? ""));
  }
  function runSeqRange(container: HTMLElement): [number, number] | undefined {
    const body = toolRunBody(container);
    if (body === undefined) return undefined;
    const rows = childElements(body);
    let lo: number | undefined;
    let hi: number | undefined;
    for (const row of rows) {
      const seq = transcript.positionOf(rowIdOf(row));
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
    /** `id` only on a call that may fold; every other row ends a run. */
    type LogicalRow = { node: HTMLElement; id?: string };
    const logical: LogicalRow[] = [];
    const add = (node: HTMLElement): void => {
      logical.push(runnableToolRow(node) ? { node, id: rowIdOf(node) } : { node });
    };
    for (const child of childElements(el)) {
      const body = isToolRunContainer(child) ? toolRunBody(child) : undefined;
      if (body === undefined) add(child);
      else for (const member of childElements(body)) add(member);
    }
    const runs = toolRuns(logical.map((row) => row.id === undefined ? undefined : row)).map(({ start, members }) => ({
      key: members[0]!.id!,
      ids: members.map((m) => m.id!),
      nodes: members.map((m) => m.node),
      start,
    }));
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
      const items = run.ids.map(itemOf).filter((item): item is Item => item !== undefined);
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
  /** Remove a row together with its handle. */
  function unmount(id: string): void {
    rows.get(id)?.dispose?.();
    rows.delete(id);
    elementOf(id)?.remove();
  }
  /** Put a built row in its place: before the first row that arrived after it. */
  function insertRow(row: HTMLElement, item: Item): void {
    applyTimestamp(row, item);
    const id = rowId(item);
    const seq = transcript.positionOf(id);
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
          const s = transcript.positionOf(rowIdOf(c));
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
  /** Build and place the row an item gets now, if any. */
  function mount(item: Item): void {
    const row = buildRow(item);
    if (row !== null) insertRow(row, item);
  }
  /** A display mode changed: rows whose shape differs go or come back in their
   * true place, every other row re-resolves its openness and keeps identity
   * and focus. */
  const unsubVisibility = env.visibility?.subscribe?.(
    { chatId: env.chatId(), scope: env.scope() },
    () => {
      if (disposed) return;
      withScrollAnchor(() => {
        if (toolsHidden() || toolMode() === "show") dissolveAllGroups();
        const items = transcript.items() as unknown as readonly Item[];
        for (const item of items) if (rows.has(rowId(item)) && rows.get(rowId(item))!.shape !== shapeOf(item)) unmount(rowId(item));
        for (const item of items) {
          const row = rows.get(rowId(item));
          if (row === undefined) mount(item);
          else row.reResolve?.();
        }
        restyleAllStderrRuns();
        syncToolRuns();
        syncEmpty();
        syncUnseenMarker();
        syncReceipts();
      });
    },
  );

  /** Row's offset inside the scroll container's content space. `[data-role='timeline']` is
   * position-static, so the rect delta plus the current scroll is the only
   * container-relative source (document-absolute `offsetTop` includes the
   * banner above the timeline). */
  function rowTop(row: HTMLElement): number {
    const rowRect = row.getBoundingClientRect();
    const containerRect = el.getBoundingClientRect();
    return rowRect.top - containerRect.top + el.scrollTop;
  }

  function scrollAnchors(): Array<{ node: HTMLElement; offset: number }> {
    const preScrollTop = el.scrollTop;
    return childElements(el)
      .map((node) => {
        const top = rowTop(node);
        return { node, offset: top - preScrollTop, bottom: top + offsetHeight(node) };
      })
      .filter((a) => a.bottom > preScrollTop);
  }

  function restoreScrollAnchors(anchors: ReadonlyArray<{ node: HTMLElement; offset: number }>): void {
    // Prefer the first still-mounted row; the anchor itself may be hidden.
    for (const a of anchors) {
      if (a.node.parentElement !== el) continue;
      const next = rowTop(a.node) - a.offset;
      if (next !== el.scrollTop) el.scrollTop = next;
      break;
    }
  }

  /** Visibility mutations (unmount/re-mount, re-resolve height
   * changes) run outside apply()'s growth burst. Anchor the first row under
   * the viewport top and restore its viewport offset after the DOM writes so
   * a Hide/Show toggle never moves the reader. */
  function withScrollAnchor(mutate: () => void): void {
    settle();
    const anchors = scrollAnchors();
    mutate();
    restoreScrollAnchors(anchors);
    reportViewport(false);
  }

  /** The marker or its text changed outside the append/render bursts: keep a
   * detached reader's place, and a reader already at the end at the end. */
  function withMarkerScrollAnchor(mutate: () => void): void {
    if (disposed) { mutate(); return; }
    settle();
    if (el.clientHeight > 0 && nearBottom()) {
      mutate();
      el.scrollTop = el.scrollHeight;
      reportViewport(false);
      return;
    }
    const anchors = scrollAnchors();
    mutate();
    restoreScrollAnchors(anchors);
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
        pinned: atEnd(preScrollHeight, preScrollTop),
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
    const pinned = atEnd(b.preScrollHeight, scrollTop) ||
      (scrollTop !== b.preScrollTop && nearBottom());
    let aboveDelta = 0;
    if (pinned) {
      // Layout guard: under the options panel's display:none the raw pin
      // test reads true and would snap a detached reader.
      if (el.clientHeight > 0) {
        el.scrollTop = el.scrollHeight; // follow
        noteView();
      }
    } else {
      for (const p of b.patches.values()) {
        const grown = offsetHeight(p.row) - p.oldHeight;
        // A row that reaches into the view grows at its end, below the reader.
        if (grown > 0 && p.top + p.oldHeight <= b.preScrollTop) aboveDelta += grown;
      }
      if (aboveDelta > 0) el.scrollTop = scrollTop + aboveDelta; // once per flush
    }
    // Growth above the viewport was compensated, so only the remainder
    // landed below the reader.
    const growth = el.scrollHeight - b.preScrollHeight;
    reportViewport(!pinned && growth - aboveDelta > 0);
  }

  /** The guidance node. It follows the session; without session
   * facts (a subagent) it is one fixed sentence. */
  function buildEmpty(): HTMLElement {
    const empty = h("div", "empty");
    empty.dataset.role = "timeline-empty";
    const facts = env.sessionState?.();
    if (facts === undefined) {
      empty.textContent = SHARED_TERMS.emptyStates.noMessagesYet;
      return empty;
    }
    if (facts.ready) {
      empty.textContent = SHARED_TERMS.emptyStates.readyToBegin;
      return empty;
    }
    const label = h("span");
    label.textContent = SHARED_TERMS.emptyStates.startingAgent.progress({ name: facts.agentName });
    empty.append(icon("loader", 16), label);
    return empty;
  }

  /** Guidance exists exactly when no real timeline item exists — derived
   * at every append/replace boundary, never a one-time snapshot branch. */
  function syncEmpty(): void {
    const existing = el.querySelector("[data-role='timeline-empty']");
    const hasReal = childElements(el).some((c) =>
      hasRowId(c)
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

  /** The row of this item or, while Hide keeps it out of the transcript, the
   * next one that is shown. */
  function shownRowFrom(id: string): HTMLElement | undefined {
    const own = elementOf(id);
    if (own !== undefined) return own;
    const from = transcript.positionOf(id);
    if (from === undefined) return undefined;
    let next: { row: HTMLElement; seq: number } | undefined;
    for (const row of Array.from(el.querySelectorAll<HTMLElement>("[data-id]"))) {
      const seq = transcript.positionOf(rowIdOf(row));
      if (seq !== undefined && seq > from && (next === undefined || seq < next.seq)) next = { row, seq };
    }
    return next?.row;
  }

  /** Exactly one marker, re-placed (not re-created) after a rebuild. No layout
   * reads: callers in bursts or with a scroll target keep the reader's place. */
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
      const row = shownRowFrom(unseenItemId);
      const top = row !== undefined ? topLevelRow(el, row) : undefined;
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
      const shown = shownRowFrom(firstUnseen);
      // The marker precedes the top-level row, so a member of an open run
      // scrolls to the run container, not to the member row below the summary.
      const row = shown === undefined ? undefined : topLevelRow(el, shown);
      if (row !== undefined) {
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

  /** 3d.5: is this node a mounted stderr row of this transcript? */
  function isStderrRow(node: Element | null | undefined): node is HTMLElement {
    return node != null && node.parentElement === el && node.classList.contains("stderr");
  }

  /** 3d.5: restyle only the run(s) adjacent to an inserted or removed row.
   * A stderr row joins the consecutive stderr siblings around it; any other
   * row can split or merge the runs on either side, so their runs restyle. */
  function restyleStderrRunAround(node: Element | null | undefined): void {
    if (node == null) return;
    if (!isStderrRow(node)) {
      const previous = node.previousElementSibling;
      if (isStderrRow(previous)) restyleStderrRunAround(previous);
      const next = node.nextElementSibling;
      if (isStderrRow(next)) restyleStderrRunAround(next);
      return;
    }
    const siblings = Array.from(el.children as HTMLCollectionOf<HTMLElement>);
    const index = siblings.indexOf(node);
    if (index < 0) return;
    let start = index;
    let end = index;
    while (start > 0 && isStderrRow(siblings[start - 1])) start--;
    while (end < siblings.length - 1 && isStderrRow(siblings[end + 1])) end++;
    const run = siblings.slice(start, end + 1);
    const head = run[0]!;
    const headId = rowIdOf(head);
    if (rows.get(headId)?.stderr === undefined) return;
    // A run above the first user message is start-up output.
    const firstUser = siblings.findIndex((row) => row.classList.contains("user"));
    const startup = firstUser === -1 || start < firstUser;
    const open = env.prefs.isOpen(disclosureKey(env, headId, "stderr"));
    const controls = run
      .map((member) => rows.get(rowIdOf(member))?.stderr?.textId)
      .filter((textId): textId is string => textId !== undefined);
    for (let i = 0; i < run.length; i++) {
      rows.get(rowIdOf(run[i]!))?.stderr?.applyRun(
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
    const siblings = Array.from(el.children as HTMLCollectionOf<HTMLElement>);
    for (let i = 0; i < siblings.length; i++) {
      if (!siblings[i]!.classList.contains("stderr")) continue;
      if (i > 0 && siblings[i - 1]!.classList.contains("stderr")) continue;
      restyleStderrRunAround(siblings[i]!);
    }
  }

  function handleFor(item: Item, shape: string): RowHandle | null {
    switch (shape) {
      case "user":
        return buildUserRow(item, env);
      case "agent":
        return buildAgentRow(item, env);
      case "thought":
        return buildThoughtRow(item, env);
      case "tool": {
        // The keyed tool-row component owns this row.
        const id = rowId(item);
        return {
          el: toolRows.build({ ...item } as ToolRowItem),
          update: next => { toolRows.update(id, next as ToolRowItem); },
          reResolve: () => { toolRows.reResolve(id); },
          dispose: () => { toolRows.dispose(id); },
        };
      }
      case "tool-failure":
        return buildToolFailureRow(item);
      case "placeholder":
        return buildPlaceholderRow(item);
      case "image":
        return buildImageRow(item, rowCache, reducedMotion, replaceRow);
      case "stderr":
        return buildStderrRow(item, env, restyleStderrRunAround);
      case "plan":
        return buildPlanRow(item);
      case "compaction":
        return buildCompactionRow(item, env);
      case "sessionMessage":
        return buildDirectedRow(item, env);
      case "crash":
        env.onCrashSeen();
        return buildCrashRow(item, env, rowCache);
      case "notice":
        return buildNoticeRow(item);
      default:
        return null;
    }
  }

  function adopt(item: Item, shape: string, handle: RowHandle): HTMLElement {
    const id = rowId(item);
    if (id !== "") rows.set(id, { ...handle, shape });
    return handle.el;
  }

  /** The row an item gets now, not placed yet; null when it gets none. */
  function buildRow(item: Item): HTMLElement | null {
    const shape = shapeOf(item);
    const handle = shape === undefined ? null : handleFor(item, shape);
    return handle === null ? null : adopt(item, shape!, handle);
  }

  function replaceRow(existing: HTMLElement, item: Item): void {
    rows.get(rowId(item))?.dispose?.();
    rows.delete(rowId(item));
    const next = buildRow(item);
    if (next === null) return;
    applyTimestamp(next, item);
    existing.replaceWith(next);
  }

  function append(item: Item): void {
    if (disposed) return;
    mount(item);
    if (item.type === "tool") syncToolRuns();
    syncEmpty();
    // An `unseen` frame names its row before the append that creates it
    // arrives, so the retained marker is re-anchored on every append.
    syncUnseenMarker();
    summarizeUnseen(false);
  }

  /** The item changed: its row follows, comes or goes. */
  function patch(id: string): void {
    const item = itemOf(id);
    if (disposed || item === undefined) return;
    summarizeUnseen(false);
    const row = rows.get(id);
    const shape = shapeOf(item);
    const existing = elementOf(id);
    if (existing === undefined || shape === undefined) {
      // Hidden: a call that fails gets its line, one that no longer fails loses it.
      if (existing !== undefined) unmount(id);
      else mount(item);
      syncEmpty();
      return;
    }
    const folded = foldedRunMember(existing);
    // A follower of the bottom needs no measures, and later patches of a frame add none.
    const known = burst?.patches.get(id);
    const measured = burst !== null && !burst.pinned && !folded && known === undefined;
    const top = known?.top ?? (measured ? rowTop(existing) : 0);
    const oldHeight = known?.oldHeight ?? (measured ? offsetHeight(existing) : 0);
    if (row?.update !== undefined && row.shape === shape) {
      row.update(item);
      applyTimestamp(existing, item);
    } else {
      replaceRow(existing, item);
    }
    const now = elementOf(id);
    if (now !== undefined && burst !== null && (measured || known !== undefined)) burst.patches.set(id, { row: now, top, oldHeight });
    if (item.type !== "tool") return;
    if (folded) withScrollAnchor(() => syncToolRuns());
    else syncToolRuns();
  }

  function remove(id: string): void {
    if (disposed) return;
    const node = elementOf(id);
    // 3d.5: the neighbours can merge into one stderr run once the row is gone.
    const previous = node?.previousElementSibling ?? null;
    const next = node?.nextElementSibling ?? null;
    unmount(id);
    restyleStderrRunAround(previous);
    restyleStderrRunAround(next);
    syncToolRuns();
    syncEmpty();
    syncUnseenMarker();
    if (env.lastSeen?.removed(env.chatId(), id) === true) reportViewport(false);
  }

  function unmountAll(): void {
    for (const row of rows.values()) row.dispose?.();
    rows.clear();
    groups.clear(); // containers die with the cleared timeline
  }

  function replaceSnapshot(items: Item[], target: ScrollTarget): void {
    if (disposed) return;
    settle();
    unmountAll(); // replay remounts every row handle
    // Harvest cacheable image rows BEFORE clearing. A played
    // (click-to-play converted) row is never harvested — replay must show the
    // unplayed shape; only `.row.image` nodes enter the cache, so
    // placeholders/rejects always rebuild fresh.
    const motion = reducedMotion();
    for (const row of childElements(el)) {
      if (!row.classList.contains("row") || !row.classList.contains("image")) continue;
      const id = rowIdOf(row);
      const hash = hasRowId(row) ? rowCache.rowHashById.get(id) : undefined;
      // Only rows built under the CURRENT motion shape may be re-served.
      if (hash === undefined || rowCache.rowMotionById.get(id) !== motion || rowCache.played.has(id)) continue;
      rowCache.imageRowCache.delete(hash); // re-set marks the entry fresh (LRU touch)
      rowCache.imageRowCache.set(hash, { row, reducedMotion: motion });
      if (rowCache.imageRowCache.size > IMAGE_ROW_CACHE_CAP) {
        rowCache.imageRowCache.delete(rowCache.imageRowCache.keys().next().value!); // oldest
      }
    }
    rowCache.played.clear();
    el.textContent = "";
    for (const item of items) {
      let row: HTMLElement | null = null;
      // Reuse seam: an unchanged image (same hash) re-uses the harvested node
      // only when the motion shape matches; everything else builds fresh.
      if (item.type === "image" && typeof item.hash === "string" && item.hash !== "") {
        const cached = rowCache.imageRowCache.get(item.hash);
        if (cached && cached.reducedMotion === motion && reuseMatchesItem(cached.row, item)) {
          rowCache.imageRowCache.delete(item.hash);
          row = adopt(item, "image", { el: cached.row });
          const id = rowId(item);
          if (row.dataset.id !== id) {
            // Duplicate hash across items: keep id↔hash bookkeeping coherent.
            if (hasRowId(row)) rowCache.rowHashById.delete(rowIdOf(row));
            if (hasRowId(row)) rowCache.rowMotionById.delete(rowIdOf(row));
            row.dataset.id = id;
            rowCache.rowHashById.set(id, item.hash);
            rowCache.rowMotionById.set(id, motion);
          }
        } else if (cached) {
          rowCache.imageRowCache.delete(item.hash); // stale presentation — never re-serve
        }
      }
      if (row === null) row = buildRow(item);
      if (row !== null) {
        applyTimestamp(row, item);
        el.appendChild(row);
      }
    }
    syncToolRuns();
    syncEmpty();
    restyleAllStderrRuns();
    syncUnseenMarker();
    syncReceipts();
    summarizeUnseen(true, false);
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
      const id = rowId(item);
      const known = transcript.positionOf(id) !== undefined;
      transcript.apply({ kind: "append", item } as unknown as TranscriptOp);
      if (known) patch(id);
      else append(item);
      receiptsChanged(item);
      if (item.type === "tool") env.onToolsChanged?.();
    },
    appendNoticeRow(notice) {
      const item: Item = {
        type: "notice",
        id: notice.id,
        tone: notice.tone,
        text: notice.text,
        ...(notice.local === true ? { local: true } : {}),
      };
      const known = transcript.positionOf(notice.id) !== undefined;
      transcript.apply({ kind: "append", item } as unknown as TranscriptOp);
      if (known) patch(notice.id);
      else append(item);
    },
    patch(id, change) {
      transcript.apply({ kind: "patch", id, patch: change } as unknown as TranscriptOp);
      patch(id);
      receiptsChanged(transcript.get(id) ?? change);
      if (itemOf(id)?.type === "tool") env.onToolsChanged?.();
    },
    remove(id) {
      const wasTool = itemOf(id)?.type === "tool";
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
    toolItems: () => transcript.items().filter(item => item.type === "tool") as unknown as readonly Item[],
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
      summarizeUnseen(true);
    },
    revealRow,
    copyOutcome(chatId, toolCallId, field, outcome) {
      return toolRows.copyOutcome(chatId, toolCallId, field, outcome);
    },
    setUnseenMarker(itemId: string | null): void {
      if (itemId === unseenItemId) {
        summarizeUnseen(true);
        return;
      }
      clearSummaryTimer();
      const summary = itemId === null ? undefined : awaySummary(
        transcript.items(),
        itemId,
        { questions: questionsWaiting, permissions: permissionsWaiting },
        turnRunning,
      );
      const current = unseenMarker.element();
      const row = itemId === null ? undefined : shownRowFrom(itemId);
      const top = row !== undefined ? topLevelRow(el, row) : undefined;
      const previous = top?.previousElementSibling ?? null;
      const preceding = previous === current ? current?.previousElementSibling ?? null : previous;
      const before = top !== undefined && preceding !== null ? top : undefined;
      const placementChanged = current === null
        ? before !== undefined
        : before === undefined || current.nextElementSibling !== before;
      const textChanged = unseenMarker.wouldChange(summary);
      const mutate = (): void => {
        unseenItemId = itemId;
        if (itemId === null && textChanged) unseenMarker.describe(undefined);
        if (placementChanged) syncUnseenMarker();
        if (itemId !== null && textChanged) unseenMarker.describe(summary);
      };
      if (placementChanged || textChanged) withMarkerScrollAnchor(mutate);
      else mutate();
    },
    setQuestionsWaiting(questions, permissions = 0) {
      if (questions === questionsWaiting && permissions === permissionsWaiting) return;
      questionsWaiting = questions;
      permissionsWaiting = permissions;
      summarizeUnseen(true);
    },
    refreshEmpty,
    anchorFromViewport(): string | undefined {
      settle();
      // The unseen marker is a direct child with no item id. It is a
      // separator, not a reading position — skip it instead of reporting none.
      for (const row of childElements(el)) {
        // Local notices never appear in a host snapshot; naming one would make
        // the replay lose its anchor and jump to the bottom.
        if (row.dataset.local === "true") continue;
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
            if (bottom > el.scrollTop) return runAnchorId(firstId);
          }
          const body = groupByContainer(row)?.body ?? toolRunBody(row);
          if (body !== undefined) {
            for (const member of childElements(body)) {
              const id = rowIdOf(member);
              if (id === "") continue;
              const top = rowTop(member);
              const bottom = top + offsetHeight(member);
              if (bottom > el.scrollTop) return id;
            }
          }
          continue;
        }
        const id = rowIdOf(row);
        if (id === "") continue;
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
    goToLastSeen(focus) {
      if (disposed) return false;
      settle();
      const link = lastSeenLink();
      if (link === undefined) return false;
      const node = elementOf(link.targetId);
      const row = node === undefined ? undefined : topLevelRow(el, node);
      if (row === undefined) return false;
      const marker = unseenMarker.element();
      const includeMarker = link.includeMarker && marker !== null && marker.nextElementSibling === row;
      const top = rowTop(includeMarker && marker !== null ? marker : row);
      env.lastSeen?.used(env.chatId());
      el.scrollTop = top;
      reportViewport(false);
      if (focus) focusReading(row);
      return true;
    },
    messageSent(): void {
      const rule = env.lastSeen;
      if (rule === undefined) return;
      const chatId = env.chatId();
      if (rule.remembered(chatId) === undefined) return;
      rule.sent(chatId);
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
        if (hasRowId(node) || isToolRunContainer(node)) target = node;
      }
      if (target === undefined) {
        for (const node of rows) if (node.classList.contains("question-turn")) target = node;
      }
      focusReading(target ?? el);
      return true;
    },
    resetReconnect() {
      rowCache.reconnectInFlight = false;
      for (const row of rows.values()) row.resetReconnect?.();
    },
    restoreRewindActions() {
      for (const actions of Array.from(el.querySelectorAll<HTMLElement>(".row-actions"))) {
        // A question still open on another row keeps its actions hidden.
        if (actions.parentElement?.querySelector(".row-rewind-confirm") == null) actions.hidden = false;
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
      document.removeEventListener("visibilitychange", onVisibilityChange);
      resizeObserver?.disconnect();
      unsubVisibility?.();
      unmountAll();
      rowCache.played.clear();
      rowCache.rowHashById.clear();
      rowCache.rowMotionById.clear();
      rowCache.imageRowCache.clear();
      unseenMarker.remove();
    },
  };
}
