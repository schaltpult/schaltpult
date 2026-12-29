// The composer's queue and usage-limit commands (S08-F8): every one acts on
// the live chat aggregate and logs the command's unknown-chat warning.

import {
  answerUsageLimit,
  clearQueuedPrompts,
  readQueuedPromptText,
  removeQueuedPrompt,
  resumeQueuedPrompts,
  sendWaitingPrompt,
  setChatAutoContinue,
  updateScheduledPrompt,
} from "../../application/chatCommands.js";
import { queuedPromptTextFrame } from "../../presentation/queueText.js";
import type { AuthorizedOf } from "../authority/types.js";
import { liveChat } from "../liveChat.js";
import type { ChatComposerHandlersCtx } from "./chatComposerCtx.js";
import { withLiveChat } from "./chatComposerGuards.js";

export const CHAT_COMPOSER_QUEUE_COMMANDS = [
  "chat/queue-remove",
  "chat/queue-clear",
  "chat/queue-resume",
  "chat/queue-update",
  "chat/queue-send",
  "chat/limit-continue",
  "chat/limit-dismiss",
  "chat/limit-auto",
  "chat/queue-show",
] as const;

type QueueCommand = (typeof CHAT_COMPOSER_QUEUE_COMMANDS)[number];
type QueueAuthorized = AuthorizedOf<QueueCommand>;

type ChatComposerQueueCtx = Pick<ChatComposerHandlersCtx, "deps" | "post" | "log">;

export type ChatComposerQueueHandlers = {
  handle(authorized: QueueAuthorized): void;
};

export function createChatComposerQueueHandlers(ctx: ChatComposerQueueCtx): ChatComposerQueueHandlers {
  function handle(authorized: QueueAuthorized): void {
    switch (authorized.command) {
      case "chat/queue-remove": {
        // The chat-shared FIFO is the only authority;
        // a delivering id asks the agent to cancel that held prompt; an
        // unknown id is a logged no-op. The live push comes from the
        // aggregate's onQueuedChange fact.
        withLiveChat(ctx, "chat/queue-remove", authorized.target, chat => {
          const id = authorized.intent.id;
          if (!removeQueuedPrompt(chat, id).acted) ctx.log.warn("channel: chat/queue-remove for an unknown queued id");
        });
        return;
      }
      case "chat/queue-clear": {
        // Only still-queued rows are clearable; the
        // delivering/sent row left the queue at shift(), so an empty clear is silent.
        withLiveChat(ctx, "chat/queue-clear", authorized.target, chat => {
          clearQueuedPrompts(chat, authorized.intent.includeNext === true);
        });
        return;
      }
      case "chat/queue-resume": {
        // Send queued clears a Stop pause; not paused is a silent no-op.
        withLiveChat(ctx, "chat/queue-resume", authorized.target, chat => {
          resumeQueuedPrompts(chat);
        });
        return;
      }
      case "chat/queue-update":
      case "chat/queue-send": {
        // The row's own id decides; an unknown or already sent one is a logged no-op.
        withLiveChat(ctx, authorized.command, authorized.target, chat => {
          const intent = authorized.intent;
          const outcome = intent.command === "chat/queue-update" ? updateScheduledPrompt(chat, intent) : sendWaitingPrompt(chat, intent.id);
          if (!outcome.acted) ctx.log.warn(`channel: ${authorized.command} for a message that is not waiting`);
        });
        return;
      }
      case "chat/limit-continue":
      case "chat/limit-dismiss": {
        withLiveChat(ctx, authorized.command, authorized.target, chat => {
          if (!answerUsageLimit(chat, authorized.intent).acted) ctx.log.warn(`channel: ${authorized.command} without an offer`);
        });
        return;
      }
      case "chat/limit-auto": {
        withLiveChat(ctx, "chat/limit-auto", authorized.target, chat => {
          setChatAutoContinue(chat, authorized.intent.mode);
        });
        return;
      }
      case "chat/queue-show": {
        // Connection-scoped answer only: full text never broadcasts and
        // never pushes queued-prompts. Unknown/forged ids answer absent.
        const chatId = authorized.target.chatId;
        const id = authorized.intent.id;
        const chat = liveChat(ctx.deps.projects, authorized.target.projectId, chatId);
        const outcome = chat === undefined ? { present: false as const } : readQueuedPromptText(chat, id);
        ctx.post(queuedPromptTextFrame(chatId, id, outcome));
        return;
      }
    }
  }

  return { handle };
}
