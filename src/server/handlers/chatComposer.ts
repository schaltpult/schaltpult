// 8E2: the composer, attachment, queue, option, anchor and send
// handlers out of attachView. The moved bodies are the pre-extraction text;
// only closure access became `ctx.*`. `chat/send` lives in chatSend.ts (Q-6) and keeps
// its original acceptance ordering. No module-scope mutable state.

import { answerUsageLimit, setChatAutoContinue, clearQueuedPrompts, earlierPromptsFrame, readQueuedPromptText, removeQueuedPrompt, resumeQueuedPrompts, sendWaitingPrompt, updateScheduledPrompt, selectSessionOption } from "../../application/chatCommands.js";
import { queuedPromptTextFrame } from "../../presentation/queueText.js";
import {
  hostStatusSink,
  type StatusSink,
} from "../../messages/deliveryMessages.js";
import {
  attachmentRefusedKey,
  raiseAttachmentRefused,
} from "../../messages/refusalMessages.js";
import {
  clearFavoriteFailure,
  clearOptionFailure,
  favoriteFailure,
} from "../../messages/optionFailures.js";
import type { AuthorizedOf } from "../authority/types.js";
import { createChatSendHandler } from "./chatSend.js";
import { chatFilesFrame } from "../../files/chatFiles.js";
import { savedPromptsAnswer } from "../../chat/savedPrompts.js";
import { liveChat } from "../liveChat.js";
import type { ChatComposerHandlersCtx } from "./chatComposerCtx.js";

export const CHAT_COMPOSER_COMMANDS = [
  "chat/draft",
  "chat/attach-client-file",
  "chat/attach-paste-image",
  "chat/attach-paste-uri",
  "chat/attach-remove",
  "chat/queue-remove",
  "chat/queue-clear",
  "chat/queue-resume",
  "chat/queue-update",
  "chat/queue-send",
  "chat/limit-continue",
  "chat/limit-dismiss",
  "chat/limit-auto",
  "chat/queue-show",
  "chat/prompts",
  "chat/list-files",
  "chat/saved-prompts",
  "chat/saved-prompt-set",
  "chat/saved-prompt-remove",
  "chat/option-select",
  "chat/option-favorite",
  "chat/anchor",
  "child/viewport",
  "chat/send",
] as const;

export type ChatComposerCommand = (typeof CHAT_COMPOSER_COMMANDS)[number];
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
    const center = ctx.centerOf(projectId);
    return center === undefined ? undefined : hostStatusSink(center);
  }

  /** Handles this tab was told were refused, per chat: their sticky marks wait for the next attach or send. */
  const refusedHandles = new Map<string, Set<string>>();

  /** The user attached, removed or sent again: the earlier attachment refusals are no longer the news. */
  function retireAttachmentRefusals(projectId: string, chatId: string): void {
    const center = ctx.centerOf(projectId);
    const handles = refusedHandles.get(chatId);
    refusedHandles.delete(chatId);
    if (center === undefined) return;
    center.clear(attachmentRefusedKey(chatId, undefined, ctx.tabId));
    for (const id of handles ?? []) center.clear(attachmentRefusedKey(chatId, id, ctx.tabId));
  }

  const sendHandler = createChatSendHandler({ ...ctx, deliverySink, retireAttachmentRefusals });

  function handle(authorized: ChatComposerAuthorized, envelope: Record<string, unknown>): unknown {
    switch (authorized.command) {
      case "chat/draft": {
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const application = runtime.application();
        if (!application || !application.registry.get(authorized.target.chatId)) { ctx.log.warn("channel: chat/draft for an unknown chat"); return; }
        ctx.state.viewContext.setDraft(authorized.intent.text.length === 0 ? { kind: "absent" } : { kind: "present", text: authorized.intent.text });
        // The card's per-connection Draft chip follows the same fact.
        ctx.publishRoots();
        return;
      }
      case "chat/attach-client-file": {
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const application = runtime.application();
        const chatId = authorized.target.chatId;
        const tabContext = ctx.state.context;
        if (!application || !application.registry.get(chatId) || tabContext === undefined) {
          ctx.log.warn("channel: chat/attach-client-file for an unknown chat");
          return;
        }
        retireAttachmentRefusals(authorized.target.projectId, chatId);
        const intent = authorized.intent;
        ctx.runSafely("chat/attach-client-file", ctx.ingress.ingestClientFile(chatId, tabContext.token, {
          bytesBase64: intent.bytesBase64,
          fileName: intent.name,
          ...(intent.mimeType !== undefined ? { declaredMime: intent.mimeType } : {}),
        }));
        return;
      }
      case "chat/attach-paste-image": {
        // Paste authority is the same strict policy as the
        // picker; only the accept path and the notice kind differ.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const application = runtime.application();
        const chatId = authorized.target.chatId;
        const tabContext = ctx.state.context;
        if (!application || !application.registry.get(chatId) || tabContext === undefined) {
          ctx.log.warn("channel: chat/attach-paste-image for an unknown chat");
          return;
        }
        retireAttachmentRefusals(authorized.target.projectId, chatId);
        const intent = authorized.intent;
        ctx.runSafely("chat/attach-paste-image", ctx.ingress.ingestPastedImage(chatId, tabContext.token, {
          bytesBase64: intent.bytesBase64,
          ...(intent.mime !== undefined ? { declaredMime: intent.mime } : {}),
          ...(intent.fileName !== undefined ? { fileName: intent.fileName } : {}),
        }));
        return;
      }
      case "chat/attach-paste-uri": {
        // Pure refusal. The uri and fileName are
        // deliberately never read — no filesystem, path or URL operation and
        // no store effect. The guaranteed answer is posted before dispatch.
        const chatId = authorized.target.chatId;
        ctx.post({ t: "attachment-refused", chatId, reason: "uri-only" });
        const center = ctx.centerOf(authorized.target.projectId);
        if (center !== undefined) {
          raiseAttachmentRefused(hostStatusSink(center), { chatId, reason: "uri-only", targetTabId: ctx.tabId });
        }
        return;
      }
      case "chat/attach-remove": {
        // Removal resolves against this draft owner only, so a
        // foreign or forged id changes nothing.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const application = runtime.application();
        const chatId = authorized.target.chatId;
        const tabContext = ctx.state.context;
        if (!application || !application.registry.get(chatId) || tabContext === undefined) {
          ctx.log.warn("channel: chat/attach-remove for an unknown chat");
          return;
        }
        {
          const attachmentId = authorized.intent.attachmentId;
          const outcome = ctx.ingress.removeAttachment(chatId, tabContext.token, attachmentId);
          if (outcome === "old-runtime") {
            // A previous runtime's handle is refused
            // truthfully; the client marks its stale chip instead of guessing.
            // The chip keeps its state; the bar marks that handle (4F).
            ctx.post({ t: "attachment-refused", chatId, reason: "old-runtime", ids: [attachmentId] });
            const center = ctx.centerOf(authorized.target.projectId);
            if (center !== undefined) {
              const handles = refusedHandles.get(chatId) ?? new Set<string>();
              handles.add(attachmentId);
              refusedHandles.set(chatId, handles);
              raiseAttachmentRefused(hostStatusSink(center), {
                chatId,
                reason: "old-runtime",
                ids: [attachmentId],
                targetTabId: ctx.tabId,
              });
            }
          } else if (outcome === "unknown") {
            ctx.log.warn("channel: chat/attach-remove for an unknown attachment id");
          } else {
            retireAttachmentRefusals(authorized.target.projectId, chatId);
          }
        }
        return;
      }
      case "chat/queue-remove": {
        // The chat-shared FIFO is the only authority;
        // a delivering id asks the agent to cancel that held prompt; an
        // unknown id is a logged no-op. The live push comes from the
        // aggregate's onQueuedChange fact.
        const chat = liveChat(ctx.deps.projects, authorized.target.projectId, authorized.target.chatId);
        if (!chat) { ctx.log.warn("channel: chat/queue-remove for an unknown chat"); return; }
        const id = authorized.intent.id;
        if (!removeQueuedPrompt(chat, id).acted) ctx.log.warn("channel: chat/queue-remove for an unknown queued id");
        return;
      }
      case "chat/queue-clear": {
        // Only still-queued rows are clearable; the
        // delivering/sent row left the queue at shift(), so an empty clear is silent.
        const chat = liveChat(ctx.deps.projects, authorized.target.projectId, authorized.target.chatId);
        if (!chat) { ctx.log.warn("channel: chat/queue-clear for an unknown chat"); return; }
        const intent = authorized.intent;
        clearQueuedPrompts(chat, intent.includeNext === true);
        return;
      }
      case "chat/queue-resume": {
        // Send queued clears a Stop pause; not paused is a silent no-op.
        const chat = liveChat(ctx.deps.projects, authorized.target.projectId, authorized.target.chatId);
        if (!chat) { ctx.log.warn("channel: chat/queue-resume for an unknown chat"); return; }
        resumeQueuedPrompts(chat);
        return;
      }
      case "chat/queue-update":
      case "chat/queue-send": {
        // The row's own id decides; an unknown or already sent one is a logged no-op.
        const chat = liveChat(ctx.deps.projects, authorized.target.projectId, authorized.target.chatId);
        if (!chat) { ctx.log.warn(`channel: ${authorized.command} for an unknown chat`); return; }
        const intent = authorized.intent;
        const outcome = intent.command === "chat/queue-update" ? updateScheduledPrompt(chat, intent) : sendWaitingPrompt(chat, intent.id);
        if (!outcome.acted) ctx.log.warn(`channel: ${authorized.command} for a message that is not waiting`);
        return;
      }
      case "chat/limit-continue":
      case "chat/limit-dismiss": {
        const chat = liveChat(ctx.deps.projects, authorized.target.projectId, authorized.target.chatId);
        if (!chat) { ctx.log.warn(`channel: ${authorized.command} for an unknown chat`); return; }
        const intent = authorized.intent;
        if (!answerUsageLimit(chat, intent).acted) ctx.log.warn(`channel: ${authorized.command} without an offer`);
        return;
      }
      case "chat/limit-auto": {
        const chat = liveChat(ctx.deps.projects, authorized.target.projectId, authorized.target.chatId);
        if (!chat) { ctx.log.warn("channel: chat/limit-auto for an unknown chat"); return; }
        setChatAutoContinue(chat, authorized.intent.mode);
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
      case "chat/option-select": {
        // The aggregate's per-chat FIFO owns the RPC and
        // its own onSessionInfo fact is the authoritative cascade/rollback.
        // This case answers a rejection on the acting connection: the rollback
        // frame keeps its state role, the sentence travels as a field message.
        const chatId = authorized.target.chatId;
        const intent = authorized.intent;
        const center = ctx.centerOf(authorized.target.projectId);
        return (async () => {
          const chat = liveChat(ctx.deps.projects, authorized.target.projectId, chatId);
          if (!chat) { ctx.log.warn("channel: chat/option-select for an unknown chat"); return undefined; }
          return selectSessionOption(
            chat,
            { chatId, configId: intent.configId, value: intent.value, tabId: ctx.tabId },
            {
              clearFailure: () => { if (center !== undefined) clearOptionFailure(center, chatId, ctx.tabId); }, // a new pick clears the old failure
              post: (frame) => ctx.send(frame),
            },
          );
        })();
      }
      case "chat/option-favorite": {
        // Await the durable write, then publish one
        // project-scoped echo. A failure reaches only the acting connection and
        // is never reported as saved. The agent name is registry-derived.
        const runtime = ctx.deps.projects.get(authorized.target.projectId);
        const entry = runtime?.application()?.registry.get(authorized.target.chatId);
        if (runtime === undefined || entry === undefined) { ctx.log.warn("channel: chat/option-favorite for an unknown chat"); return undefined; }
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
      case "chat/send":
        return sendHandler(authorized, envelope);
    }
  }
  return { handle };
}
