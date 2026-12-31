// 8E2: the composer, attachment, queue, option, anchor and send
// handlers out of attachView. The moved bodies are the pre-extraction text;
// only closure access became `ctx.*`. The cohesive parts live in their own
// modules: attachments (chatComposerAttachments.ts), queue/limits
// (chatComposerQueue.ts), options/favorites (chatComposerOptions.ts), anchor
// and viewport (chatComposerAnchor.ts); `chat/send` lives in chatSend.ts (Q-6).
// No module-scope mutable state.

import { earlierPromptsFrame } from "../../application/chatCommands.js";
import {
  type StatusSink,
} from "../../messages/deliveryMessages.js";
import type { AuthorizedOf } from "../authority/types.js";
import { createChatSendHandler } from "./chatSend.js";
import { chatFilesFrame } from "../../files/chatFiles.js";
import { savedPromptsAnswer } from "../../chat/savedPrompts.js";
import type { ChatComposerHandlersCtx } from "./chatComposerCtx.js";
import { statusSinkOf } from "../messageSinks.js";
import {
  CHAT_COMPOSER_ATTACHMENT_COMMANDS,
  createChatComposerAttachmentHandlers,
} from "./chatComposerAttachments.js";
import {
  CHAT_COMPOSER_QUEUE_COMMANDS,
  createChatComposerQueueHandlers,
} from "./chatComposerQueue.js";
import {
  CHAT_COMPOSER_OPTION_COMMANDS,
  createChatComposerOptionHandlers,
} from "./chatComposerOptions.js";
import {
  CHAT_COMPOSER_ANCHOR_COMMANDS,
  createChatComposerAnchorHandlers,
} from "./chatComposerAnchor.js";
import {
  CHAT_COMPOSER_CONTINUE_COMMANDS,
  createChatComposerContinueHandlers,
} from "./chatComposerContinue.js";

export const CHAT_COMPOSER_COMMANDS = [
  ...CHAT_COMPOSER_ATTACHMENT_COMMANDS,
  ...CHAT_COMPOSER_QUEUE_COMMANDS,
  "chat/prompts",
  "chat/list-files",
  "chat/saved-prompts",
  "chat/saved-prompt-set",
  "chat/saved-prompt-remove",
  ...CHAT_COMPOSER_CONTINUE_COMMANDS,
  ...CHAT_COMPOSER_OPTION_COMMANDS,
  ...CHAT_COMPOSER_ANCHOR_COMMANDS,
  "chat/send",
] as const;

type ChatComposerCommand = (typeof CHAT_COMPOSER_COMMANDS)[number];
type ChatComposerAuthorized = AuthorizedOf<ChatComposerCommand>;


export type ChatComposerHandlers = {
  /** `envelope` is read by chat/send (its action id and refusal correlation).
   * A returned `Result`/`Failure` (4B option/favorite failures) goes to the
   * dispatcher boundary, which raises it through the project's center. */
  handle(authorized: ChatComposerAuthorized, envelope: Record<string, unknown>): unknown;
};

export function createChatComposerHandlers(ctx: ChatComposerHandlersCtx): ChatComposerHandlers {
  /** The delivery status port of one project (4C); undefined in hand-built channels. */
  function deliverySink(projectId: string): StatusSink | undefined {
    return statusSinkOf(ctx.centerOf(projectId));
  }

  const attachments = createChatComposerAttachmentHandlers(ctx);
  const queue = createChatComposerQueueHandlers(ctx);
  const options = createChatComposerOptionHandlers(ctx);
  const anchor = createChatComposerAnchorHandlers(ctx);
  const continueWith = createChatComposerContinueHandlers(ctx);

  const sendHandler = createChatSendHandler({
    ...ctx,
    deliverySink,
    retireAttachmentRefusals: attachments.retireAttachmentRefusals,
  });

  function handle(authorized: ChatComposerAuthorized, envelope: Record<string, unknown>): unknown {
    switch (authorized.command) {
      case "chat/draft":
      case "chat/attach-client-file":
      case "chat/attach-paste-image":
      case "chat/attach-paste-uri":
      case "chat/attach-remove":
        return attachments.handle(authorized);
      case "chat/queue-remove":
      case "chat/queue-clear":
      case "chat/queue-resume":
      case "chat/queue-update":
      case "chat/queue-send":
      case "chat/limit-continue":
      case "chat/limit-dismiss":
      case "chat/limit-auto":
      case "chat/queue-show":
        queue.handle(authorized);
        return;
      case "chat/prompts": {
        const { chatId, projectId } = authorized.target;
        const stores = ctx.deps.projects.get(projectId)?.stores();
        if (stores !== undefined) ctx.post(earlierPromptsFrame(chatId, stores.prompts, (...session) => stores.recorder.titleOf?.(...session)));
        return;
      }
      case "chat/list-files": {
        const { chatId } = authorized.target;
        const entry = ctx.entryOf(chatId);
        if (entry === undefined) { ctx.log.warn("channel: chat/list-files for an unknown chat"); return; }
        ctx.runSafely("chat/list-files", chatFilesFrame(chatId, entry.cwd, authorized.intent.path, ctx.deps.filesIo).then(ctx.post));
        return;
      }
      case "chat/saved-prompts":
      case "chat/saved-prompt-set":
      case "chat/saved-prompt-remove": {
        const { chatId } = authorized.target;
        const store = ctx.deps.savedPrompts;
        if (store === undefined) return;
        ctx.runSafely(authorized.command, savedPromptsAnswer(store, authorized.intent).then(answer => ctx.post({ t: "saved-prompts", chatId, ...answer })));
        return;
      }
      case "chat/continue-options":
      case "chat/continue-with":
        continueWith.handle(authorized);
        return;
      case "chat/option-select":
      case "chat/option-favorite":
        return options.handle(authorized);
      case "chat/anchor":
      case "child/viewport":
        anchor.handle(authorized);
        return;
      case "chat/send":
        return sendHandler(authorized, envelope);
    }
  }
  return { handle };
}
