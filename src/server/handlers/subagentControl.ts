// 8E3: the directed-message and child-selection handlers out of
// attachView. The moved bodies are the pre-extraction text; only closure
// access became `ctx.*`. The aggregate revalidates every child grant; this
// module only navigates and maps one cancel activation to its visible effect
// through the shared `childCancelEffect` (a channel export, hence ctx). No
// module-scope mutable state.

import type { ChatApplication } from "../../application/chatApplication.js";
import type { ConnectionAccess } from "../connectionAccess.js";
import { childCancelSendFailedNotice, resolveDirectedCounterpart } from "../../application/chatCommands.js";
import type { CancelActivation } from "../../subagents/cancellation.js";
import type { PanelIntent } from "../../wire/intentValidator.js";
import type { AuthorizedCommand } from "../authority/types.js";
import type { ProjectRuntimes } from "../projects.js";
import type { ProjectRuntime } from "../projectTypes.js";


export const SUBAGENT_CONTROL_COMMANDS = [
  "directed/open",
  "child/select",
  "child/cancel-work",
] as const;

export type SubagentControlCommand = (typeof SUBAGENT_CONTROL_COMMANDS)[number];
type SubagentControlAuthorized = Extract<AuthorizedCommand, { command: SubagentControlCommand }>;

/** The connection facts this family reads. Reassigned closure variables are
 * functions, so the call site reads the live value. */
export type SubagentControlHandlersCtx = {
  readonly deps: {
    readonly projects: ProjectRuntimes;
  };
  readonly send: (message: unknown) => void;
  presentChild(
    runtime: ProjectRuntime,
    application: ChatApplication,
    chatId: string,
    childId: string,
    recovery?: "auto" | "defer",
    restored?: boolean,
  ): void;
  presentLiveChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string): void;
  postChildStaleNotice(chatId: string, childId: string | undefined): void;
  childCancelEffect(activation: CancelActivation): "none" | "stale-action" | "send-failed";
} & Pick<ConnectionAccess, "authorizedRuntime">;

export type SubagentControlHandlers = {
  handle(authorized: SubagentControlAuthorized): void;
};

export function createSubagentControlHandlers(ctx: SubagentControlHandlersCtx): SubagentControlHandlers {
  function handle(authorized: SubagentControlAuthorized): void {
    switch (authorized.command) {
      case "directed/open": {
        // Click-time counterpart resolution. The
        // entry is re-read from the owning root's store by bounded message id;
        // the counterpart is resolved through the LIVE announced tree, never
        // from a client-supplied session id, and the switch is selection only.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const application = runtime.application();
        const chatId = authorized.target.chatId;
        const messageId = (authorized.intent as Extract<PanelIntent, { command: "directed/open" }>).messageId;
        if (application === undefined) return;
        const chat = application.registry.get(chatId)?.chat;
        if (chat === undefined) return;
        // Conflicting references and disabled (unannounced) peers stay
        // unlinked in the store; a forged click can never widen that. A linked
        // pair is anchored on the root: a child↔child exchange on the root
        // store has no zero-RPC destination and stays inert.
        const target = resolveDirectedCounterpart(chat, messageId);
        if (!target.acted) return; // stale, historical or never announced
        ctx.presentChild(runtime, application, chatId, target.childId);
        return;
      }
      case "child/select": {
        // Local breadcrumb/root selection — zero ACP calls.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const application = runtime.application();
        const chatId = authorized.target.chatId;
        const childId = (authorized.intent as Extract<PanelIntent, { command: "child/select" }>).childId;
        if (application === undefined || application.registry.get(chatId) === undefined) return;
        if (childId !== undefined) ctx.presentChild(runtime, application, chatId, childId);
        else ctx.presentLiveChat(runtime, application, chatId);
        return;
      }
      case "child/cancel-work": {
        // The shared validator admitted only an
        // announced child of this chat. The aggregate revalidates member,
        // generation, restore, the plain-object grant and the cancellable work
        // state, then performs the ONE session/cancel. No tree iteration and no
        // second send path exists here.
        const application = ctx.deps.projects.get(authorized.target.projectId)?.application();
        const chatId = authorized.target.chatId;
        const childId = (authorized.intent as Extract<PanelIntent, { command: "child/cancel-work" }>).childId;
        const chat = application?.registry.get(chatId)?.chat;
        if (chat === undefined) return;
        switch (ctx.childCancelEffect(chat.cancelChildWork(childId))) {
          case "none":
            return;
          case "stale-action":
            ctx.postChildStaleNotice(chatId, childId);
            return;
          case "send-failed":
            // The row-local failure sentence; the renderer's persistent
            // status carries the same one sentence for this chat.
            ctx.send(childCancelSendFailedNotice(chatId, childId));
            return;
        }
      }
    }
  }
  return { handle };
}
