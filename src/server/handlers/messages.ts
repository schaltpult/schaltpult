// 3A: the host MessageCenter intents. A tab dismissed a host-owned message or
// pressed one of its buttons; the project's own center is the only authority
// (the key is looked up there, so a forged key changes nothing). No module-scope
// mutable state.

import { handleMessageIntent } from "../../messages/messageActions.js";
import type { MessageActionTable } from "../../messages/messageActions.js";
import type { ConnectionAccess } from "../connectionAccess.js";
import type { AuthorizedCommand } from "../authority/types.js";

import type { Log } from "../../util/log.js";
export const MESSAGES_COMMANDS = [
  "message/dismiss",
  "message/action",
] as const;

export type MessagesCommand = (typeof MESSAGES_COMMANDS)[number];
type MessagesAuthorized = Extract<AuthorizedCommand, { command: MessagesCommand }>;

export type MessagesHandlersCtx = {
  /** The `message/action` dispatch table (web app: the diagnostics drawer). */
  readonly actions: MessageActionTable;
  readonly log: Log;
} & Pick<ConnectionAccess, "centerOf">;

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
