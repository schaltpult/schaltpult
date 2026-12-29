// The composer's session-option and model-favorite commands (S08-F8).

import { selectSessionOption } from "../../application/chatCommands.js";
import {
  clearFavoriteFailure,
  clearOptionFailure,
  favoriteFailure,
} from "../../messages/optionFailures.js";
import type { AuthorizedOf } from "../authority/types.js";
import type { ChatComposerHandlersCtx } from "./chatComposerCtx.js";
import { requireBoundChat, withLiveChat } from "./chatComposerGuards.js";

export const CHAT_COMPOSER_OPTION_COMMANDS = [
  "chat/option-select",
  "chat/option-favorite",
] as const;

type OptionCommand = (typeof CHAT_COMPOSER_OPTION_COMMANDS)[number];
type OptionAuthorized = AuthorizedOf<OptionCommand>;

type ChatComposerOptionCtx = Pick<
  ChatComposerHandlersCtx,
  | "deps" | "state" | "log" | "centerOf" | "tabId" | "send" | "favoritesFor" | "authorizedRuntime"
>;

export type ChatComposerOptionHandlers = {
  handle(authorized: OptionAuthorized): unknown;
};

export function createChatComposerOptionHandlers(ctx: ChatComposerOptionCtx): ChatComposerOptionHandlers {
  function handle(authorized: OptionAuthorized): unknown {
    switch (authorized.command) {
      case "chat/option-select": {
        // The aggregate's per-chat FIFO owns the RPC and
        // its own onSessionInfo fact is the authoritative cascade/rollback.
        // This case answers a rejection on the acting connection: the rollback
        // frame keeps its state role, the sentence travels as a field message.
        const chatId = authorized.target.chatId;
        const intent = authorized.intent;
        const center = ctx.centerOf(authorized.target.projectId);
        return (async () => withLiveChat(ctx, "chat/option-select", authorized.target, chat => selectSessionOption(
          chat,
          { chatId, configId: intent.configId, value: intent.value, tabId: ctx.tabId },
          {
            clearFailure: () => { if (center !== undefined) clearOptionFailure(center, chatId, ctx.tabId); }, // a new pick clears the old failure
            post: (frame) => ctx.send(frame),
          },
        )))();
      }
      case "chat/option-favorite": {
        // Await the durable write, then publish one
        // project-scoped echo. A failure reaches only the acting connection and
        // is never reported as saved. The agent name is registry-derived.
        const bound = requireBoundChat(ctx, "chat/option-favorite", authorized.target);
        if (bound === undefined) return undefined;
        const runtime = bound.runtime;
        const entry = bound.entry;
        const center = ctx.centerOf(runtime.projectId);
        if (center !== undefined) clearFavoriteFailure(center, entry.chatId, ctx.tabId); // the new intent settles the old failure
        const store = ctx.deps.modelFavorites;
        if (store === undefined) {
          ctx.log.warn("channel: chat/option-favorite without a favorites store");
          return { ok: false as const, failure: favoriteFailure(entry.chatId, authorized.intent.configId, "unavailable", ctx.tabId) };
        }
        return (async () => {
          const result = await store.set({
            projectId: runtime.projectId,
            agentName: entry.agentName,
            configId: authorized.intent.configId,
            value: authorized.intent.value,
            favorite: authorized.intent.favorite,
          });
          if (!result.ok) {
            ctx.log.error(`channel: chat/option-favorite failed (${result.reason}${result.diagnostic === undefined ? "" : `: ${result.diagnostic}`})`);
            return { ok: false as const, failure: favoriteFailure(entry.chatId, authorized.intent.configId, result.reason, ctx.tabId) };
          }
          // The echo is the settled moment: any held failure for this chat goes.
          if (center !== undefined) clearFavoriteFailure(center, entry.chatId, ctx.tabId);
          ctx.deps.projectEvents.publish(runtime.projectId, {
            t: "model-favorites/effective",
            projectId: runtime.projectId,
            agentName: entry.agentName,
            favorites: ctx.favoritesFor(runtime, entry),
          });
          return undefined;
        })();
      }
    }
  }

  return { handle };
}
