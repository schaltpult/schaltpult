// The chat-surface assembly and teardown shared by the mount, the chat shell
// and the child shell: mount the transcript surface (question timeline,
// timeline view, find/review, anchor reporter, return-to-latest) and drop any
// view-scoped handles, the composer, interaction forms and options view.

import type { EmitCommand } from "../wire/clientCommands.js";
import type { ChatViewState, ViewHandles } from "./chatViewState.js";
import type { createChildStrip } from "./childStrip.js";
import { createFindBar } from "./findBar.js";
import type { InteractionCapabilities } from "./capabilities.js";
import { createReviewPanel, type ReviewPanelEnv } from "./reviewPanel.js";
import { UNCOMMITTED_COPY, uncommittedNote, uncommittedReview } from "../presentation/uncommittedChanges.js";
import type { ViewPreferences } from "./viewPreferences.js";
import type { ChatVisibility } from "./chatVisibility.js";
import type { UnseenLinks } from "./unseenMarker.js";
import type { Composer } from "./composer.js";
import type { AnchorReport } from "./anchorReporter.js";
import { createAnchorReporter } from "./anchorReporter.js";
import { createTranscriptControls } from "./jumpToLatest.js";
import { createQuestionTimeline } from "./questionTimeline.js";
import { createTimelineView } from "./timelineView.js";
import { timelineAnchorRead } from "./chatViewState.js";
import { syncScrollbarWidth } from "./scrollbarWidth.js";
import type { BackToLastSeen } from "../presentation/backToLastSeen.js";

export function disposeAnchorReporter(viewState: ChatViewState): void {
  HANDLE_DISPOSERS.anchorScroll(viewState);
  HANDLE_DISPOSERS.anchorReporter(viewState);
}

export function disposeTranscriptControls(viewState: ChatViewState): void {
  HANDLE_DISPOSERS.transcriptControls(viewState);
}

/** The review of the timeline that was just mounted, for both shells. */
export function mountReviewPanel(
  ctx: {
    viewState: ChatViewState;
    capabilities: InteractionCapabilities;
    viewPrefs: ViewPreferences;
    readonly emit: EmitCommand;
  },
  at: { middle: HTMLElement; timeline: HTMLElement; scope: string; directory: string | undefined; restoreFocus(): void; comments?: ReviewPanelEnv["comments"] },
): void {
  const { viewState, capabilities, viewPrefs } = ctx;
  const chatId = (): string => viewState.session.currentChatId;
  const { permissionPending, pendingElicitations } = viewState.interactions;
  viewState.handles.reviewPanel = createReviewPanel(at.middle, {
    toolItems: () => viewState.handles.timelineView?.toolItems() ?? [],
    directory: at.directory,
    transcript: at.timeline,
    restoreFocus: at.restoreFocus,
    ...(at.comments === undefined ? {} : { comments: at.comments }),
    row: {
      chatId, scope: () => at.scope, prefs: viewPrefs,
      hostDiffReview: capabilities.hostDiffReview,
      emit: intent => {
        if (intent.t === "review-diff") ctx.emit("tool/review-diff", { chatId: chatId(), toolCallId: intent.toolCallId, diffIndex: intent.diffIndex });
      },
    },
  });
  viewState.handles.reviewPanel.setWaiting(permissionPending.length + pendingElicitations.length > 0);
}

/** The changes of the whole project, where the host can read them. */
export function mountUncommitted(
  ctx: { viewState: ChatViewState; capabilities: InteractionCapabilities; viewPrefs: ViewPreferences },
  at: { middle: HTMLElement; timeline: HTMLElement; restoreFocus(): void; comments: NonNullable<ReviewPanelEnv["comments"]> },
): void {
  const { viewState, capabilities, viewPrefs } = ctx;
  const { uncommitted } = capabilities;
  if (uncommitted === undefined) return;
  const panel = createReviewPanel(at.middle, {
    source: {
      ...UNCOMMITTED_COPY,
      review: () => uncommittedReview(uncommitted.changes()),
      note: () => uncommittedNote(uncommitted.changes()),
      refresh: { label: UNCOMMITTED_COPY.refresh, run: () => { void uncommitted.load(); }, busy: uncommitted.loading },
    },
    toolItems: () => [], directory: undefined,
    transcript: at.timeline, restoreFocus: at.restoreFocus, comments: at.comments,
    row: { chatId: () => viewState.session.currentChatId, scope: () => "root", prefs: viewPrefs, hostDiffReview: false, emit: () => {} },
  });
  const end = uncommitted.subscribe(panel.changed);
  viewState.handles.uncommitted = { ...panel, dispose: () => { end(); panel.dispose(); } };
  const { permissionPending, pendingElicitations } = viewState.interactions;
  panel.setWaiting(permissionPending.length + pendingElicitations.length > 0);
}

/** The search over the timeline that was just mounted, for both shells. */
export function mountFindBar(
  ctx: { viewState: ChatViewState; viewPrefs: ViewPreferences },
  at: { middle: HTMLElement; timeline: HTMLElement; restoreFocus(): void },
): void {
  const { handles } = ctx.viewState;
  handles.findBar = createFindBar(at.middle, {
    items: () => handles.timelineView?.items() ?? [],
    position: () => handles.timelineView?.anchorFromViewport(),
    prefs: ctx.viewPrefs, transcript: at.timeline, restoreFocus: at.restoreFocus,
  });
}

export type TranscriptSurfaceCtx = {
  viewState: ChatViewState;
  capabilities: InteractionCapabilities;
  chatVisibility: ChatVisibility;
  viewPrefs: ViewPreferences;
  readonly emit: EmitCommand;
};

export type TranscriptSurfaceOptions = {
  /** Transcript identity — "root" or the child id. */
  scope: string;
  onCrashSeen(): void;
  restoreFocus(): void;
  /** Whether the shared find bar and review panel mount (root chat or child transcript). */
  includePanels: boolean;
  /** Root-only prompt/quote panels, mounted before find/review. */
  mountRootPanels?(at: { middle: HTMLElement; timeline: HTMLElement; restoreFocus(): void }): void;
  sessionState?(): { agentName: string; ready: boolean };
  unseenLinks?: UnseenLinks;
  /** The client-local remembered place and link rule (root transcript only). */
  lastSeen?: BackToLastSeen;
  receipts?: true;
  reviewDirectory?: string;
  reviewComments?: ReviewPanelEnv["comments"];
  /** The anchor report payload; undefined skips the reporter. */
  postAnchor?(report: AnchorReport): void;
  /** Whether the return-to-latest control mounts. */
  jumpToLatest: boolean;
};

/** Mount the transcript surface shared by the chat shell and the child shell. */
export function mountTranscriptSurface(
  ctx: TranscriptSurfaceCtx,
  at: { app: HTMLElement; middle: HTMLElement; timeline: HTMLElement },
  options: TranscriptSurfaceOptions,
): void {
  const { viewState, capabilities } = ctx;
  const { app, middle, timeline } = at;
  viewState.interactions.questionTimeline = createQuestionTimeline(timeline);
  viewState.handles.timelineView = createTimelineView(timeline, {
    chatId: () => viewState.session.currentChatId,
    scope: () => options.scope,
    prefs: ctx.viewPrefs,
    hostConfirmedCopy: capabilities.hostConfirmedCopy,
    hostDiffReview: capabilities.hostDiffReview,
    ...(options.sessionState !== undefined ? { sessionState: options.sessionState } : {}),
    copyText: capabilities.copyText,
    visibility: ctx.chatVisibility,
    emit: ctx.emit,
    onCrashSeen: options.onCrashSeen,
    ...(options.unseenLinks !== undefined ? { unseenLinks: options.unseenLinks } : {}),
    ...(options.lastSeen !== undefined ? { lastSeen: options.lastSeen } : {}),
    ...(options.receipts === true ? { receipts: true } : {}),
    onToolsChanged: () => viewState.handles.reviewPanel?.changed(),
    onViewport: (state) => {
      syncScrollbarWidth(app, timeline);
      viewState.handles.transcriptControls?.update(state);
    },
  });
  if (options.includePanels) {
    options.mountRootPanels?.({ middle, timeline, restoreFocus: options.restoreFocus });
    mountFindBar(ctx, { middle, timeline, restoreFocus: options.restoreFocus });
    mountReviewPanel(ctx, {
      ...(options.reviewComments !== undefined ? { comments: options.reviewComments } : {}),
      middle, timeline, scope: options.scope, directory: options.reviewDirectory,
      restoreFocus: options.restoreFocus,
    });
  }
  if (options.postAnchor !== undefined && capabilities.viewportReports === true) {
    const postAnchor = options.postAnchor;
    viewState.handles.anchorReporter = createAnchorReporter({
      read: () => timelineAnchorRead(viewState),
      post: report => postAnchor(report),
      chatId: () => viewState.session.currentChatId,
    });
    const listener = (): void => viewState.handles.anchorReporter?.notifyScroll();
    timeline.addEventListener("scroll", listener, { passive: true });
    viewState.handles.anchorScroll = { element: timeline, listener };
  }
  disposeTranscriptControls(viewState);
  if (options.jumpToLatest) {
    const controls = createTranscriptControls({
      onJump: () => viewState.handles.timelineView?.scrollToBottom(),
      focusNewest: () => viewState.handles.timelineView?.focusNewest() ?? false,
      ...(options.lastSeen !== undefined && options.scope === "root"
        ? { onBack: (focus: boolean) => { viewState.handles.timelineView?.goToLastSeen(focus); } }
        : {}),
    });
    viewState.handles.transcriptControls = controls;
    middle.appendChild(controls.root);
  }
}

/** Capture a same-chat composer's draft/focus/selection before teardown. */
export function captureComposerForRebuild(
  viewState: ChatViewState,
  chatId: string,
): ReturnType<Composer["carryOver"]> | null {
  const composer = viewState.compose.handle;
  return composer !== null && composer.chatId === chatId ? composer.carryOver() : null;
}

type HandleDisposer = (viewState: ChatViewState) => void;

// Complete by type: a new ViewHandles key must be given a disposer here.
// The record order is the teardown order.
const HANDLE_DISPOSERS: Record<keyof ViewHandles, HandleDisposer> = {
  anchorScroll: s => {
    if (s.handles.anchorScroll !== null) s.handles.anchorScroll.element.removeEventListener("scroll", s.handles.anchorScroll.listener);
    s.handles.anchorScroll = null;
  },
  anchorReporter: s => {
    s.handles.anchorReporter?.dispose();
    s.handles.anchorReporter = null;
  },
  timelineView: s => {
    s.handles.timelineView?.dispose();
    s.handles.timelineView = null;
  },
  transcriptControls: s => {
    s.handles.transcriptControls?.dispose();
    s.handles.transcriptControls = null;
  },
  reviewPanel: s => {
    s.handles.reviewPanel?.dispose();
    s.handles.reviewPanel = null;
  },
  uncommitted: s => {
    s.handles.uncommitted?.dispose();
    s.handles.uncommitted = null;
  },
  worktrees: s => {
    s.handles.worktrees?.dispose();
    s.handles.worktrees = null;
  },
  promptSearch: s => {
    s.handles.promptSearch?.dispose();
    s.handles.promptSearch = null;
  },
  savedPrompts: s => {
    s.handles.savedPrompts?.dispose();
    s.handles.savedPrompts = null;
  },
  continueWith: s => {
    s.handles.continueWith?.dispose();
    s.handles.continueWith = null;
  },
  ownPrompts: s => {
    s.handles.ownPrompts?.dispose();
    s.handles.ownPrompts = null;
  },
  findBar: s => {
    s.handles.findBar?.dispose();
    s.handles.findBar = null;
  },
  quoteButton: s => {
    s.handles.quoteButton?.dispose();
    s.handles.quoteButton = null;
  },
  contextNotice: s => {
    s.handles.contextNotice = null;
  },
  childRecoveryAnchor: s => {
    s.handles.childRecoveryAnchor = null;
  },
  visibilityControls: s => {
    s.handles.visibilityControls?.dispose();
    s.handles.visibilityControls = null;
  },
};

/** Drop every view-scoped mounted component. `retainForChatId` keeps a
 * same-chat root shell's interaction forms and options view alive for reuse. */
export function tearDownChatView(
  viewState: ChatViewState,
  deps: {
    childStrip: ReturnType<typeof createChildStrip>;
    disposeChildRecovery(): void;
    retainForChatId?: string;
  },
): void {
  for (const dispose of Object.values(HANDLE_DISPOSERS)) dispose(viewState);
  viewState.compose.handle?.dispose();
  viewState.compose.handle = null;
  const retain = deps.retainForChatId;
  const forms = viewState.interactions.forms;
  if (retain === undefined || forms === null || forms.chatId !== retain || forms.childId !== undefined) {
    forms?.dispose();
    viewState.interactions.forms = null;
  }
  const optionsView = viewState.session.optionsView;
  if (retain === undefined || optionsView === null || optionsView.chatId !== retain) {
    optionsView?.dispose();
    viewState.session.optionsView = null;
  }
  deps.childStrip.disposeChildStrip();
  deps.disposeChildRecovery();
}
