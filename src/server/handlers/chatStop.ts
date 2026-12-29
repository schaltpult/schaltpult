// 8E2: the stop, close and resync chat handlers out of attachView. The
// moved bodies are the pre-extraction text; only closure access became
// `ctx.*`. The 8B stop flow is read through `ctx.state.stopFlow` and written
// through it too, so a later command sees the live value. No
// module-scope mutable state.

import { hostStatusSink, raiseTabStatus, tabStatusKey } from "../../messages/deliveryMessages.js";
import { runStopTransaction } from "../stopTransaction.js";
import type { TargetedOf } from "../authority/types.js";
import type { ViewChannelDeps, ViewPort } from "../channelDeps.js";

export const CHAT_STOP_COMMANDS = [
  "chat/stop",
  "chat/close-stop",
  "chat/close-keep",
  "chat/resync",
] as const;

type ChatStopCommand = (typeof CHAT_STOP_COMMANDS)[number];

type ChatStopAuthorized = TargetedOf<ChatStopCommand>;

/** The connection facts this family reads. The reassigned connection facts are the shared
 * `state` record (N-2), so a read is always the live value. */
export type ChatStopHandlersCtx = {
  readonly deps: Pick<ViewChannelDeps, "projects">;
  readonly state: Pick<ViewPort["state"], "stopFlow" | "rootsPresentation" | "context">;
} & Pick<
  ViewPort,
  | "send" | "log" | "publishRoots" | "draftOfChat" | "applyStopOutcome"
  | "presentResumedChat" | "tabId" | "runSafely" | "authorizedRuntime" | "centerOf"
>;

export type ChatStopHandlers = {
  handle(authorized: ChatStopAuthorized): void;
};

export function createChatStopHandlers(ctx: ChatStopHandlersCtx): ChatStopHandlers {
  function handle(authorized: ChatStopAuthorized): void {
    switch (authorized.command) {
      case "chat/stop": {
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const chatId = authorized.target.chatId;
        // The primary scoped stop and the decision's
        // Stop & close both capture the pre-removal order for the successor.
        runStopTransaction(ctx, "request", "chat/stop", runtime, chatId);
        return;
      }
      case "chat/close-stop": {
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const chatId = authorized.target.chatId;
        runStopTransaction(ctx, "confirm", "chat/close-stop", runtime, chatId);
        return;
      }
      case "chat/close-keep": {
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        runStopTransaction(ctx, "cancel", "chat/close-keep", runtime, authorized.target.chatId);
        return;
      }
      case "chat/resync": {
        // A fresh snapshot pair for the presented root. Silent,
        // zero ACP requests, and never a user-action replay; a root that
        // retired meanwhile is answered explicitly instead.
        const target = authorized.target;
        const runtime = ctx.authorizedRuntime(target.projectId);
        const application = runtime.application();
        if (application !== undefined && application.registry.get(target.chatId) !== undefined) {
          ctx.presentResumedChat(runtime, application, target.chatId);
        } else {
          ctx.send({ t: "resync-failed", chatId: target.chatId });
          // The silent resync had no fresh snapshot pair; the tab is stale
          // until a reload, and the bar says so (4C).
          const center = ctx.centerOf(target.projectId);
          if (center !== undefined) {
            raiseTabStatus(hostStatusSink(center), tabStatusKey(ctx.tabId), "tab.stale", ctx.tabId);
          }
        }
        return;
      }
    }
  }
  return { handle };
}
