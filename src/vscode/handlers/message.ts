// The message family: `message/dismiss` and `message/action`, mirroring `server/handlers/messages.ts`.
// The moved bodies are the pre-extraction text; only closure access became `ctx.*`.

import type { FamilyHandlers } from "./types.js";
import type { MessageActionTable } from "../../messages/messageActions.js";
import type { MessageCenter } from "../../messages/messageCenter.js";
import type { PanelDeps } from "../panelTypes.js";
import { MESSAGE_COMMANDS } from "./families.js";
import { handleMessageIntent } from "../../messages/messageActions.js";

export type MessageHandlerCtx = {
  readonly deps: PanelDeps;
  readonly messageActionTable: MessageActionTable;
  readonly messageCenter: MessageCenter;
};

export function createMessageHandlers(ctx: MessageHandlerCtx): FamilyHandlers<typeof MESSAGE_COMMANDS> {
  return {
      "message/dismiss": (intent) => {
        // The center is the authority: a key it does not hold changes nothing.
        handleMessageIntent(ctx.messageCenter, ctx.messageActionTable, intent, ctx.deps.log, "panel");
        return;
      },
      "message/action": (intent) => {
        handleMessageIntent(ctx.messageCenter, ctx.messageActionTable, intent, ctx.deps.log, "panel");
        return;
      },
  };
}
