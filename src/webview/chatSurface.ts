// The one chat-surface teardown shared by the mount, the chat shell and the
// child shell: drop the mounted timeline, anchor reporter, jump control, child
// strip and recovery banner. The shells keep their own extra steps around it.

import type { ChatViewState } from "./chatViewState.js";
import type { createChildStrip } from "./childStrip.js";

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

export function tearDownChatView(
  viewState: ChatViewState,
  childStrip: ReturnType<typeof createChildStrip>,
  disposeChildRecovery: () => void,
): void {
  disposeAnchorReporter(viewState);
  viewState.handles.timelineView?.dispose();
  viewState.handles.timelineView = null;
  disposeJumpToLatest(viewState);
  viewState.handles.visibilityControls?.dispose();
  viewState.handles.visibilityControls = null;
  childStrip.disposeChildStrip();
  disposeChildRecovery();
}
