// The pending-request strip out of searchFeature: rows project from the SAME
// roots snapshot the cards render. Open requests the one existing selection
// intent; the strip itself never answers, declines, cancels or selects. No
// module-scope mutable state.

import { projectOtherPending, projectPendingStrip } from "../../agentOverview/pendingStrip.js";
import { createPendingRequestsStrip } from "../pendingRequestsStrip.js";
import type { ProjectGroup } from "../../agentOverview/projectFeed.js";
import type { OtherTarget } from "../../webview/overviewGroups.js";
import { cardById } from "../../client/overviewLookup.js";
import type {
  ViewPort,
  HostPort,
  ConnectionPort,
} from "../featurePorts.js";

type PendingRequestsFeatureCtx = ViewPort & HostPort
  & Pick<ConnectionPort, "lastOverviewSnapshot" | "connectionState" | "connectionIsLive"> & {
  setPendingStripFocusChatId(next: string | undefined): void;
  requestRootActivation(chatId: string): void;
  closeLauncher(restoreFocus: boolean): void;
  /** The chats of the other projects and the way to them. */
  otherProjects?(): readonly ProjectGroup[];
  openOther?(target: OtherTarget): void;
};

export type PendingRequestsFeature = {
  renderPendingStrip(): void;
  openPendingRequest(chatId: string, childId?: string): void;
};

export function createPendingRequestsFeature(ctx: PendingRequestsFeatureCtx): PendingRequestsFeature {
  const shell = ctx.shell;

  /** The pending-request strip. Rows come from the same roots
   * snapshot the cards do; Open requests the one existing selection intent and
   * the strip itself never answers, declines, cancels or selects. */
  const pendingRequests = createPendingRequestsStrip({
    region: shell.regions.pendingRequests,
    list: shell.regions.pendingRequestList,
    overflow: shell.regions.pendingRequestsOverflow,
    status: shell.regions.pendingRequestsStatus,
    onOpen: (chatId: string, childId?: string, projectId?: string) => {
      if (projectId === undefined) return openPendingRequest(chatId, childId);
      if (ctx.otherProjects?.().find(group => group.projectId === projectId)?.cards.some(card => card.chatId === chatId) !== true) return pendingRequests.staleOpen();
      ctx.openOther?.({ projectId, chatId, ...(childId === undefined ? {} : { childId }) });
    },
    focusFallback: () => document.getElementById("new-conversation"),
  });

  /** The strip reveals, never answers. A row whose root left the
   * current snapshot is inert apart from the one status sentence. */
  function openPendingRequest(chatId: string, childId?: string): void {
    const lastOverviewSnapshot = ctx.lastOverviewSnapshot();
    const card = lastOverviewSnapshot === undefined ? undefined : cardById(lastOverviewSnapshot.cards, chatId);
    if (card === undefined) {
      pendingRequests.staleOpen();
      return;
    }
    // A child row opens the child itself through the shipped
    // local selection intent — zero ACP calls, membership revalidated host-side.
    if (childId !== undefined) {
      if (!(card.children ?? []).some((row) => row.childId === childId)) {
        pendingRequests.staleOpen();
        return;
      }
      if (ctx.escapeStack.isOpen("launcher")) ctx.closeLauncher(false);
      ctx.postToHost({ command: "overview/select-child", chatId, childId });
      ctx.setPendingStripFocusChatId(chatId);
      return;
    }
    // The launcher closes through its own Cancel-launch path: no launch, no
    // cancel-turn and no stored values are sent anywhere.
    if (ctx.escapeStack.isOpen("launcher")) ctx.closeLauncher(false);
    ctx.requestRootActivation(chatId);
    ctx.setPendingStripFocusChatId(chatId);
  }

  /** The strip is a projection of the SAME roots snapshot the cards render. */
  function renderPendingStrip(): void {
    const snapshot = ctx.lastOverviewSnapshot();
    const projected = snapshot === undefined
      ? { rows: [], overflow: false }
      : projectPendingStrip(snapshot, ctx.session.currentChatId, ctx.session.currentChildId);
    const rows = [...projected.rows, ...projectOtherPending(ctx.otherProjects?.() ?? [])];
    pendingRequests.render(
      rows,
      projected.overflow || rows.length > 2,
      // The display state is the only consent flag.
      // No strip row while the connection is not live; it is
      // recomputed here again once the base installs.
      ctx.connectionState() === "authorized" && ctx.connectionIsLive() && ctx.session.selection.kind === "present"
        && shell.regions.chat.dataset.display !== "consent",
    );
  }

  return { renderPendingStrip, openPendingRequest };
}
