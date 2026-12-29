// The composer's per-connection anchor and child viewport commands (S08-F8).

import type { AuthorizedOf } from "../authority/types.js";
import type { ChatComposerHandlersCtx } from "./chatComposerCtx.js";

export const CHAT_COMPOSER_ANCHOR_COMMANDS = [
  "chat/anchor",
  "child/viewport",
] as const;

type AnchorCommand = (typeof CHAT_COMPOSER_ANCHOR_COMMANDS)[number];
type AnchorAuthorized = AuthorizedOf<AnchorCommand>;

type ChatComposerAnchorCtx = Pick<ChatComposerHandlersCtx, "state">;

export type ChatComposerAnchorHandlers = {
  handle(authorized: AnchorAuthorized): void;
};

export function createChatComposerAnchorHandlers(ctx: ChatComposerAnchorCtx): ChatComposerAnchorHandlers {
  function handle(authorized: AnchorAuthorized): void {
    switch (authorized.command) {
      case "chat/anchor": {
        // The viewport is this connection's own fact for the
        // named chat — no frame to anyone, no roots publish, no project event.
        const intent = authorized.intent;
        ctx.state.viewContext.setViewportOf(intent.chatId, intent.anchorItemId === undefined
          ? { kind: "absent" }
          : { kind: "present", anchorItemId: intent.anchorItemId, pinned: intent.pinned });
        return;
      }
      case "child/viewport": {
        // This connection's own reading position for
        // one announced child — never the root's entry, never a frame.
        const payload = authorized.payload;
        ctx.state.viewContext.setViewportOf(
          authorized.target.chatId,
          payload.anchorItemId === undefined
            ? { kind: "absent" }
            : { kind: "present", anchorItemId: payload.anchorItemId, pinned: payload.pinned },
          payload.childId,
        );
        return;
      }
    }
  }

  return { handle };
}
