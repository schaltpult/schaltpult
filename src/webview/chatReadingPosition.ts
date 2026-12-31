// The chat reading-position cluster out of mountChatView: snapshot replay,
// the anchor report, and the pixel-exact reading position capture/restore,
// with their closure lets. No reset clears readingPosition/scrollExtras: a
// same-chat show-chat rebuild captures them before resetForChatShell and
// consumes them after it.

import type { EmitCommand } from "../wire/clientCommands.js";
import type { BackToLastSeen } from "../presentation/backToLastSeen.js";
import type { InteractionCapabilities } from "./capabilities.js";
import type { ChatViewState } from "./chatViewState.js";
import { frameInScope } from "../client/chatModel.js";
import { resolveAnchorRow } from "./toolRun.js";

type Item = Record<string, unknown> & { type?: string; id?: string };
type ReadingPosition = { chatId: string; anchorItemId: string; offset: number };

type ChatReadingPositionPort = {
  readonly viewState: ChatViewState;
  readonly capabilities: InteractionCapabilities;
  readonly emit: EmitCommand;
  readonly lastSeen: BackToLastSeen;
  pruneRecords(chatId: string, childId?: string): void;
  renderSettledCards(): void;
  formsUpdate(): void;
  recoveryCards: {
    renderRecoveryCard(): void;
    renderRestartCard(): void;
    renderStalledCard(): void;
  };
};

type ChatReadingPositionHandle = {
  renderSnapshot(m: { chatId: string; childId?: string; rev: number; items: Item[]; firstUnseenItemId?: string | null; anchorItemId?: string; pinned?: boolean }): void;
  reportAnchor(outgoingChatId: string): void;
  captureReadingPosition(): ReadingPosition | null;
  restoreReadingPosition(
    target: { firstUnseenItemId?: string | null; pinned?: boolean },
    saved: ReadingPosition | null,
    isChild: boolean,
  ): void;
  setReadingPosition(position: ReadingPosition | null): void;
  clearReadingPosition(): void;
  setScrollExtras(extras: { anchorItemId: string | null; pinned: boolean }): void;
  setShowUnseenMarker(on: boolean): void;
  readonly showUnseenMarker: boolean;
};

export function createChatReadingPosition(port: ChatReadingPositionPort): ChatReadingPositionHandle {
  const { viewState, capabilities, emit, lastSeen, pruneRecords, renderSettledCards, formsUpdate, recoveryCards } = port;

/** Scroll extras carried by the last show-chat view — consumed when the
 * snapshot arrives (the snapshot's firstUnseenItemId takes precedence). Null:
 * consumed, so a later snapshot leaves the reader where they are now. */
let scrollExtras: { anchorItemId: string | null; pinned: boolean } | null = { anchorItemId: null, pinned: false };
/** The browser reader's exact position across a renderer
 * rebuild (reconnect, same-chat replay, composer rebuild). The wire carries row
 * ids only, so the intra-row offset stays renderer-local. Omitted for the
 * native VSIX mount, whose restore stays byte-identical. */
let readingPosition: ReadingPosition | null = null;
/** The browser draws the first-unseen marker; the native
 * show-chat view omits the flag, so its rendered tree is unchanged. */
let showUnseenMarker = false;

/** Snapshot replay: the full timeline replaces the current one. */
function renderSnapshot(m: { chatId: string; childId?: string; rev: number; items: Item[]; firstUnseenItemId?: string | null; anchorItemId?: string; pinned?: boolean }): void {
  // The same three-way scope guard as live ops — a root
  // snapshot never re-shells a displayed child, and a child snapshot never
  // replaces the root timeline.
  if (!frameInScope(viewState, m)) return;
  if (viewState.handles.timelineView === null) return;
  // A host re-present is a changed fact — Reconnect is live again.
  viewState.handles.timelineView.resetReconnect();
  // Stage 4: the replay rebuilds every row, so the reader's
  // exact pixel position is captured first. A pre-shell capture (same-chat
  // show-chat rebuild) wins when the fresh timeline is still empty.
  const liveReading = captureReadingPosition();
  const savedReading = liveReading ?? readingPosition;
  readingPosition = null;
  viewState.handles.timelineView.setUnseenMarker(
    showUnseenMarker && m.childId === undefined ? m.firstUnseenItemId ?? null : null,
  );
  // After the old marker settles (its report still sees the old transcript)
  // and before the rebuild replaces the rows. Child transcripts never carry
  // the root-only marker.
  if (m.childId === undefined) {
    lastSeen.firstUnseen(
      m.chatId,
      showUnseenMarker ? m.firstUnseenItemId ?? undefined : undefined,
      false,
    );
  }
  // A snapshot carrying either viewport field replaces the
  // pair the show-chat view left behind — an in-place resume install has no
  // second view. Neither field present keeps the inherited behaviour exactly.
  // A child snapshot is scoped to its own timeline; it never
  // inherits the root's reading position. The root's behaviour is unchanged.
  const carriesViewport = m.childId !== undefined || m.anchorItemId !== undefined || m.pinned !== undefined;
  // An explicit snapshot viewport saying "pinned" is the host re-presenting the
  // same chat; the replay's unseen marker must not pull that reader away from
  // the bottom. A view-level pinned state keeps the documented marker priority.
  const snapshotPinned = carriesViewport && m.pinned === true;
  const inherited = carriesViewport ? { anchorItemId: m.anchorItemId ?? null, pinned: m.pinned === true }
    : scrollExtras ?? {
      anchorItemId: viewState.handles.timelineView.anchorFromViewport() ?? null,
      pinned: viewState.handles.timelineView.nearBottom(),
    };
  scrollExtras = null;
  const target = {
    firstUnseenItemId: snapshotPinned ? null : m.firstUnseenItemId,
    ...inherited,
  };
  viewState.handles.timelineView.replaceSnapshot(m.items, target);
  pruneRecords(m.chatId, m.childId); // a replay drops rows the bar pointed at
  viewState.interactions.questionTimeline?.restore();
  // Root-owned cards never re-render inside the restricted child
  // timeline — only the show-chat replay re-renders them from host state.
  renderSettledCards(); formsUpdate();
  if (viewState.session.childSelection === null) {
    recoveryCards.renderRecoveryCard(); recoveryCards.renderRestartCard(); recoveryCards.renderStalledCard(); // cards re-render from host state after replay
  }
  // Cards placed after the scroll target change geometry — re-derive once.
  // Stage 4: the captured pixel position lands after that geometry settles.
  restoreReadingPosition(target, savedReading, m.childId !== undefined);
  viewState.handles.timelineView.refreshViewport();
}

// --- Scroll restore seam ---

/** Scroll target carried by the view/snapshot tail. Fixed order:
 * firstUnseen > anchor > pinned-bottom > bottom — never a hard-coded
 * scroll-to-bottom, for switch AND reload replay. Item ids only;
 * pixel scrollTops never cross the wire (replay rebuilds the DOM). */
/** Reports the outgoing chat's scroll anchor + pinned state to the host so the
 * next switch-back (or reload replay) can restore the reading position. */
function reportAnchor(outgoingChatId: string): void {
  if (outgoingChatId === "" || viewState.handles.timelineView === null) return;
  // A displayed subagent has no place in the root's transcript.
  if (viewState.session.childSelection !== null) return;
  // The browser reporter owns the report (and its dedupe);
  // without the capability the native path is unchanged.
  if (viewState.handles.anchorReporter !== null) {
    viewState.handles.anchorReporter.reportNow(outgoingChatId);
    return;
  }
  // A browser mount without a reporter has no transcript position to report:
  // the consent surface never creates one, and a retired chat loses it. Only
  // the native host (no viewportReports capability) reports directly.
  if (capabilities.viewportReports === true) return;
  const anchorItemId = viewState.handles.timelineView.anchorFromViewport();
  emit("chat/anchor", {
    chatId: outgoingChatId,
    pinned: viewState.handles.timelineView.nearBottom(),
    ...(anchorItemId !== undefined ? { anchorItemId } : {}),
  });
}

/** What the reader is looking at, pixel-exact. Null for a
 * pinned reader (who follows new content) and for a surface with no layout. */
function captureReadingPosition(): ReadingPosition | null {
  if (viewState.handles.timelineView === null || viewState.session.childSelection !== null) return null;
  const view = viewState.handles.timelineView;
  if (view.el.clientHeight === 0) return null; // a hidden surface has no position
  if (view.nearBottom()) return null; // a pinned reader follows new content
  const anchorItemId = view.anchorFromViewport();
  if (anchorItemId === undefined) return null;
  const row = resolveAnchorRow(view.el, anchorItemId);
  if (row === null) return null;
  // How far the row's top sits above the viewport top: the offset the anchor
  // protocol cannot carry. Kept fractional: rowTop + offset reproduces the
  // captured scrollTop exactly for an unchanged layout.
  const offset = Math.max(0, view.el.getBoundingClientRect().top - row.getBoundingClientRect().top);
  return { chatId: viewState.session.currentChatId, anchorItemId, offset };
}

/** Put the captured reader back on the exact pixel it sat on. The host viewport
 * fields keep their precedence (first-unseen marker, then the pin edge); this
 * only refines their row-top restore. */
function restoreReadingPosition(
  target: { firstUnseenItemId?: string | null; pinned?: boolean },
  saved: ReadingPosition | null,
  isChild: boolean,
): void {
  if (saved === null || viewState.handles.timelineView === null || isChild) return;
  if (saved.chatId !== viewState.session.currentChatId) return;
  if (target.firstUnseenItemId != null || target.pinned === true) return;
  const view = viewState.handles.timelineView;
  const row = resolveAnchorRow(view.el, saved.anchorItemId);
  if (row === null) return;
  const rowTop = row.getBoundingClientRect().top - view.el.getBoundingClientRect().top + view.el.scrollTop;
  view.el.scrollTop = rowTop + saved.offset;
}

  return {
    renderSnapshot,
    reportAnchor,
    captureReadingPosition,
    restoreReadingPosition,
    setReadingPosition: (position) => { readingPosition = position; },
    clearReadingPosition: () => { readingPosition = null; },
    setScrollExtras: (extras) => { scrollExtras = extras; },
    setShowUnseenMarker: (on) => { showUnseenMarker = on; },
    get showUnseenMarker() { return showUnseenMarker; },
  };
}
