// 3A: the host MessageCenter intents. A tab dismissed a host-owned message or
// pressed one of its buttons; the project's own center is the only authority
// (the key is looked up there, so a forged key changes nothing). No module-scope
// mutable state.

import { handleMessageIntent } from "../../messages/messageActions.js";
import type { MessageActionTable } from "../../messages/messageActions.js";
import type { ViewPort } from "../channelDeps.js";
import type { AuthorizedOf } from "../authority/types.js";

export const MESSAGES_COMMANDS = [
  "message/dismiss",
  "message/action",
] as const;

type MessagesCommand = (typeof MESSAGES_COMMANDS)[number];
type MessagesAuthorized = AuthorizedOf<MessagesCommand>;

type MessagesHandlersCtx = {
  /** The `message/action` dispatch table (web app: the diagnostics drawer). */
  readonly actions: MessageActionTable;
} & Pick<ViewPort, "log" | "centerOf">;

export type MessagesHandlers = {
  handle(authorized: MessagesAuthorized): void;
};

export function createMessagesHandlers(ctx: MessagesHandlersCtx): MessagesHandlers {
  function handle(authorized: MessagesAuthorized): void {
    const center = ctx.centerOf(authorized.target.projectId);
    if (center === undefined) return;
    switch (authorized.command) {
      case "message/dismiss": {
        const { key, episode } = authorized.payload;
        handleMessageIntent(center, ctx.actions, { command: "message/dismiss", key, ...(episode !== undefined ? { episode } : {}) }, ctx.log, "channel");
        return;
      }
      case "message/action": {
        const { key, actionId } = authorized.payload;
        handleMessageIntent(center, ctx.actions, { command: "message/action", key, actionId }, ctx.log, "channel");
        return;
      }
    }
  }
  return { handle };
}
