// 8E3: the overview root navigation, disclosure and close handlers out
// of attachView. The moved bodies are the pre-extraction text; only closure
// access became `ctx.*`. The per-connection roots presentation, expansion
// stores, binding and stop flow stay on the connection and are read/written
// through ctx. No module-scope mutable state.

import { childRowOf } from "../../agentOverview/treeProjection.js";
import { hasRealChildRow, idleGroupParentKeyOf } from "../../agentOverview/childRows.js";
import { noticeFrame } from "../../messages/noticeFrames.js";
import { nextInputOwner } from "../../subagents/attention.js";
import { runStopTransaction } from "../stopTransaction.js";
import type { AuthorizedOf } from "../authority/types.js";
import type { ViewChannelDeps, ViewPort } from "../channelDeps.js";

export const OVERVIEW_ROOTS_COMMANDS = [
  "roots/ack",
  "overview/activate",
  "overview/select-child",
  "overview/toggle-expand",
  "overview/toggle-idle-group",
  "overview/rename",
  "overview/pin",
  "overview/mark-unread",
  "overview/mark-all-read",
  "overview/next-input",
  "overview/start",
  "overview/close-request",
  "overview/close-confirm",
  "overview/close-cancel",
] as const;

type OverviewRootsCommand = (typeof OVERVIEW_ROOTS_COMMANDS)[number];

type OverviewRootsAuthorized = AuthorizedOf<OverviewRootsCommand>;

/** The connection facts this family reads. The reassigned connection facts are the shared
 * `state` record (N-2), so a read is always the live value. */
export type OverviewRootsHandlersCtx = {
  readonly deps: Pick<ViewChannelDeps, "projects" | "projectEvents">;
  readonly state: Pick<ViewPort["state"], "rootsPresentation" | "boundProjectId" | "stopFlow" | "context">;
} & Pick<
  ViewPort,
  | "tabId" | "send" | "post" | "log" | "childExpansion" | "idleGroupExpansion"
  | "presentChild" | "presentLiveChat" | "publishRoots" | "scheduleRoots"
  | "childRowsOf" | "bindProject" | "draftOfChat" | "applyStopOutcome" | "runSafely" | "authorizedRuntime"
>;

export type OverviewRootsHandlers = {
  handle(authorized: OverviewRootsAuthorized): void;
};

export function createOverviewRootsHandlers(ctx: OverviewRootsHandlersCtx): OverviewRootsHandlers {
  function handle(authorized: OverviewRootsAuthorized): void {
    switch (authorized.command) {
      case "roots/ack": {
        // The only read acknowledgment. It touches this
        // connection's read state only — no project event, no other tab.
        // A child ack names the displayed child and clears
        // only that child's own slot; it never posts a root marker or a notice.
        const target = authorized.target;
        const change = target.childId !== undefined
          ? ctx.state.rootsPresentation?.ackChild(target.chatId, target.childId, target.revision)
          : ctx.state.rootsPresentation?.ack(target.chatId, target.revision);
        if (change?.changed === true) {
          if (target.childId === undefined) {
            ctx.post({ t: "unseen", chatId: target.chatId, firstUnseen: change.firstUnseen ?? null });
          }
          ctx.scheduleRoots();
        }
        return;
      }
      case "overview/activate": {
        // Switch the presented root through the one
        // presentation primitive — zero ACP navigation calls.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const application = runtime.application();
        const chatId = authorized.target.chatId;
        if (!application || application.registry.get(chatId) === undefined) {
          // A previous lifetime's chat id (or any unknown one) is answered
          // once, so the click terminates without revealing whose chat it was.
          ctx.log.warn("channel: overview/activate for an unknown chat");
          ctx.send(noticeFrame("chat.previous-not-live"));
          return;
        }
        ctx.state.rootsPresentation?.opened(chatId);
        ctx.presentLiveChat(runtime, application, chatId);
        ctx.scheduleRoots();
        return;
      }
      case "overview/select-child": {
        // Announced-child membership was revalidated
        // by the shared validator; presence revalidates it again.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const application = runtime.application();
        const chatId = authorized.target.chatId;
        const childId = authorized.intent.childId;
        if (application === undefined || application.registry.get(chatId) === undefined) {
          ctx.log.warn("channel: overview/select-child for an unknown chat");
          return;
        }
        ctx.presentChild(runtime, application, chatId, childId);
        return;
      }
      case "overview/toggle-expand": {
        // Host-owned branch disclosure for THIS
        // connection — the republished snapshot is the only truth and no ACP
        // call is made. Group ids are not branch targets.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const chatId = authorized.target.chatId;
        const childId = authorized.intent.childId;
        const tree = runtime.application()?.registry.get(chatId)?.chat.subagentTree();
        if (!hasRealChildRow(tree, childId)) {
          ctx.log.warn("channel: overview/toggle-expand refused — no longer an announced child");
          return;
        }
        ctx.childExpansion.toggle(chatId, childId);
        ctx.publishRoots();
        return;
      }
      case "overview/toggle-idle-group": {
        // The shared validator admitted only a live
        // `ig:` row of this chat; the parent key is carried by that id.
        const chatId = authorized.target.chatId;
        const groupId = authorized.intent.childId;
        const groupRow = ctx.childRowsOf(chatId).find(row => row.childId === groupId && row.idleGroup !== undefined);
        if (groupRow === undefined) {
          ctx.log.warn("channel: overview/toggle-idle-group refused — no live idle group");
          return;
        }
        const parentKey = idleGroupParentKeyOf(groupId);
        if (parentKey === undefined) {
          ctx.log.warn("channel: overview/toggle-idle-group refused — no live idle group");
          return;
        }
        ctx.idleGroupExpansion.toggle(chatId, parentKey);
        ctx.publishRoots();
        return;
      }
      case "overview/rename": {
        // One runtime write; onTitleChange re-projects every
        // bound connection.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const chatId = authorized.target.chatId;
        runtime.application()?.service.renameChat(chatId, authorized.intent.title, runtime.titles());
        // Only a committed user rename is other-tab news. An
        // agent-side session-title update never publishes an origin event.
        ctx.deps.projectEvents.publish(runtime.projectId, {
          t: "tab/origin",
          projectId: runtime.projectId,
          kind: "renamed",
          chatId,
          originTabId: ctx.tabId,
        });
        return;
      }
      case "overview/pin": {
        // The recorder announces the change to every connection.
        const { projectId, chatId } = authorized.target;
        ctx.authorizedRuntime(projectId).application()?.service.pinChat(chatId, authorized.intent.pinned);
        return;
      }
      case "overview/mark-unread": {
        // This connection's read state only, like roots/ack.
        ctx.state.rootsPresentation?.markUnread(authorized.target.chatId);
        ctx.publishRoots();
        return;
      }
      case "overview/mark-all-read": {
        // This connection's read state only. An open transcript drops its marker.
        for (const chatId of ctx.state.rootsPresentation?.markAllRead() ?? []) {
          ctx.post({ t: "unseen", chatId, firstUnseen: null });
        }
        ctx.publishRoots();
        return;
      }
      case "overview/next-input": {
        // Reveal the next pending/sign-in owner; never answer.
        const projectId = authorized.target.projectId;
        const runtime = projectId !== null ? ctx.deps.projects.get(projectId) : undefined;
        const application = runtime?.application();
        if (runtime === undefined || application === undefined) {
          ctx.post(noticeFrame("overview.none-need-input"));
          return;
        }
        if (ctx.state.boundProjectId === undefined) ctx.bindProject(runtime.projectId);
        const roots = ctx.state.rootsPresentation;
        if (roots === undefined) {
          ctx.post(noticeFrame("overview.none-need-input"));
          return;
        }
        const owner = nextInputOwner(roots.attention(), roots.lastOwner());
        if (owner === undefined) {
          ctx.post(noticeFrame("overview.none-need-input"));
          return;
        }
        // Revalidate the typed owner against live
        // membership before presenting — a settled request or a retired child
        // is inert, and a root owner never presents a child (or the reverse).
        const entry = application.registry.get(owner.chatId);
        if (entry === undefined) {
          ctx.post(noticeFrame("overview.none-need-input"));
          return;
        }
        if (owner.childId !== undefined) {
          const tree = entry.chat.subagentTree();
          const row = childRowOf(tree, owner.childId);
          if (row?.needsInput !== true) {
            ctx.post(noticeFrame("overview.none-need-input"));
            return;
          }
        }
        roots.setLastOwner(owner);
        if (owner.childId !== undefined) ctx.presentChild(runtime, application, owner.chatId, owner.childId);
        else {
          roots.opened(owner.chatId);
          ctx.presentLiveChat(runtime, application, owner.chatId);
          ctx.scheduleRoots();
        }
        return;
      }
      case "overview/start": {
        // The launcher is browser-local; the server has no work beyond
        // authorizing the intent. Starting still travels through welcome/click.
        return;
      }
      case "overview/close-request": {
        // The one stop transaction, exactly as chat/stop.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const chatId = authorized.target.chatId;
        runStopTransaction(ctx, "request", "overview/close-request", runtime, chatId);
        return;
      }
      case "overview/close-confirm": {
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const chatId = authorized.target.chatId;
        runStopTransaction(ctx, "confirm", "overview/close-confirm", runtime, chatId);
        return;
      }
      case "overview/close-cancel": {
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        runStopTransaction(ctx, "cancel", "overview/close-cancel", runtime, authorized.target.chatId);
        return;
      }
    }
  }
  return { handle };
}
