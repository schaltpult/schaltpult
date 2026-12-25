// The one chat-surface teardown shared by the mount, the chat shell and the
// child shell: drop the mounted timeline, anchor reporter, jump control, child
// strip and recovery banner. The shells keep their own extra steps around it.

import type { ChatViewState } from "./chatViewState.js";
import type { createChildStrip } from "./childStrip.js";
import { createFindBar } from "./findBar.js";
import type { InteractionCapabilities } from "./interactionForms.js";
import { createReviewPanel, type ReviewPanelEnv } from "./reviewPanel.js";
import type { ViewPreferences } from "./viewPreferences.js";

export function disposeAnchorReporter(viewState: ChatViewState): void {
  if (viewState.handles.anchorScroll !== null) viewState.handles.anchorScroll.element.removeEventListener("scroll", viewState.handles.anchorScroll.listener);
  viewState.handles.anchorScroll = null;
  viewState.handles.anchorReporter?.dispose();
  viewState.handles.anchorReporter = null;
}

export function disposeJumpToLatest(viewState: ChatViewState): void {
  viewState.handles.jumpToLatest?.dispose();
  viewState.handles.jumpToLatest = null;
}

/** The review of the timeline that was just mounted, for both shells. */
export function mountReviewPanel(
  ctx: {
    viewState: ChatViewState;
    capabilities: InteractionCapabilities;
    viewPrefs: ViewPreferences;
    emit(command: string, extra?: Record<string, unknown>): void;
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
      presentation: capabilities.presentation,
      hostDiffReview: capabilities.hostDiffReview,
      emit: intent => {
        if (intent.t === "review-diff") ctx.emit("tool/review-diff", { chatId: chatId(), toolCallId: intent.toolCallId, diffIndex: intent.diffIndex });
      },
    },
  });
  viewState.handles.reviewPanel.setWaiting(permissionPending.length + pendingElicitations.length > 0);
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

export function tearDownChatView(
  viewState: ChatViewState,
  childStrip: ReturnType<typeof createChildStrip>,
  disposeChildRecovery: () => void,
): void {
  disposeAnchorReporter(viewState);
  viewState.handles.timelineView?.dispose();
  viewState.handles.timelineView = null;
  disposeJumpToLatest(viewState);
  viewState.handles.reviewPanel?.dispose();
  viewState.handles.reviewPanel = null;
  viewState.handles.promptSearch?.dispose();
  viewState.handles.promptSearch = null;
  viewState.handles.savedPrompts?.dispose();
  viewState.handles.savedPrompts = null;
  viewState.handles.ownPrompts?.dispose();
  viewState.handles.ownPrompts = null;
  viewState.handles.findBar?.dispose();
  viewState.handles.findBar = null;
  viewState.handles.quoteButton?.dispose();
  viewState.handles.quoteButton = null;
  viewState.handles.contextNotice = null;
  viewState.handles.visibilityControls?.dispose();
  viewState.handles.visibilityControls = null;
  childStrip.disposeChildStrip();
  disposeChildRecovery();
}
