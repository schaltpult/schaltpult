// 8E2: the stop, close and resync chat handlers out of attachView. The
// moved bodies are the pre-extraction text; only closure access became
// `ctx.*`. The 8B stop flow is read through `ctx.state.stopFlow` and written
// through it too, so a later command sees the live value. No
// module-scope mutable state.

import type { ChatApplication } from "../../application/chatApplication.js";
import type { RetainedDraft } from "../../application/stoppedWork.js";
import { hostStatusSink, raiseTabStatus, tabStatusKey } from "../../messages/deliveryMessages.js";
import type { ProjectRuntimes } from "../projects.js";
import type { ProjectRuntime, StopOutcome } from "../projectTypes.js";
import { runStopTransaction } from "../stopTransaction.js";
import type { AuthorizedMemberFor } from "./authorizedMember.js";
import type { ConnectionState } from "../connectionState.js";
import type { ConnectionAccess } from "../connectionAccess.js";


import type { Log } from "../../util/log.js";
export const CHAT_STOP_COMMANDS = [
  "chat/stop",
  "chat/close-stop",
  "chat/close-keep",
  "chat/resync",
] as const;

export type ChatStopCommand = (typeof CHAT_STOP_COMMANDS)[number];

/** The family commands with `intent` optional: no body here reads it, but the
 * grouped AuthorizedCommand members require it for the stop verbs and the
 * characterisation tests build only `command` + `target`. */
type RelaxedIntent<T> = T extends { intent: infer Intent }
  ? Omit<T, "intent"> & { intent?: Intent }
  : T;

type ChatStopAuthorized = RelaxedIntent<AuthorizedMemberFor<ChatStopCommand>>;

/** The connection facts this family reads. The reassigned connection facts are the shared
 * `state` record (N-2), so a read is always the live value. */
export type ChatStopHandlersCtx = {
  readonly deps: {
    readonly projects: ProjectRuntimes;
  };
  readonly send: (message: unknown) => void;
  readonly log: Log;
  publishRoots(): void;
  readonly state: Pick<ConnectionState, "stopFlow" | "rootsPresentation" | "context">;
  draftOfChat(chatId: string): RetainedDraft;
  applyStopOutcome(chatId: string, outcome: StopOutcome): void;
  presentResumedChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string): void;
  /** This connection's tab identity (4C: per-tab status keys). */
  readonly tabId: string;
} & Pick<ConnectionAccess, "runSafely" | "authorizedRuntime" | "centerOf">;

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
