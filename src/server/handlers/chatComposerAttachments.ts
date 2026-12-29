// The composer's draft and attachment commands (S08-F8): their only shared
// state is the per-chat set of refused attachment handles retired by the next
// attach or send.

import { hostStatusSink } from "../../messages/deliveryMessages.js";
import {
  attachmentRefusedKey,
  raiseAttachmentRefused,
} from "../../messages/refusalMessages.js";
import type { AuthorizedOf } from "../authority/types.js";
import type { ChatComposerHandlersCtx } from "./chatComposerCtx.js";
import { requireBoundChat } from "./chatComposerGuards.js";

export const CHAT_COMPOSER_ATTACHMENT_COMMANDS = [
  "chat/draft",
  "chat/attach-client-file",
  "chat/attach-paste-image",
  "chat/attach-paste-uri",
  "chat/attach-remove",
] as const;

type AttachmentCommand = (typeof CHAT_COMPOSER_ATTACHMENT_COMMANDS)[number];
type AttachmentAuthorized = AuthorizedOf<AttachmentCommand>;

type ChatComposerAttachmentCtx = Pick<
  ChatComposerHandlersCtx,
  | "deps" | "ingress" | "state" | "post" | "log" | "publishRoots"
  | "runSafely" | "centerOf" | "tabId" | "authorizedRuntime"
>;

export type ChatComposerAttachmentHandlers = {
  handle(authorized: AttachmentAuthorized): unknown;
  /** The user attached, removed or sent again: earlier attachment refusals are no longer the news. */
  retireAttachmentRefusals(projectId: string, chatId: string): void;
};

export function createChatComposerAttachmentHandlers(ctx: ChatComposerAttachmentCtx): ChatComposerAttachmentHandlers {
  /** Handles this tab was told were refused, per chat: their sticky marks wait for the next attach or send. */
  const refusedHandles = new Map<string, Set<string>>();

  function retireAttachmentRefusals(projectId: string, chatId: string): void {
    const center = ctx.centerOf(projectId);
    const handles = refusedHandles.get(chatId);
    refusedHandles.delete(chatId);
    if (center === undefined) return;
    center.clear(attachmentRefusedKey(chatId, undefined, ctx.tabId));
    for (const id of handles ?? []) center.clear(attachmentRefusedKey(chatId, id, ctx.tabId));
  }

  function handle(authorized: AttachmentAuthorized): unknown {
    switch (authorized.command) {
      case "chat/draft": {
        const bound = requireBoundChat(ctx, "chat/draft", authorized.target);
        if (bound === undefined) return;
        ctx.state.viewContext.setDraft(authorized.intent.text.length === 0 ? { kind: "absent" } : { kind: "present", text: authorized.intent.text });
        // The card's per-connection Draft chip follows the same fact.
        ctx.publishRoots();
        return;
      }
      case "chat/attach-client-file": {
        const bound = requireBoundChat(ctx, "chat/attach-client-file", authorized.target, { requireContext: true });
        if (bound === undefined) return;
        const chatId = authorized.target.chatId;
        retireAttachmentRefusals(authorized.target.projectId, chatId);
        const intent = authorized.intent;
        ctx.runSafely("chat/attach-client-file", ctx.ingress.ingestClientFile(chatId, bound.tabContext.token, {
          bytesBase64: intent.bytesBase64,
          fileName: intent.name,
          ...(intent.mimeType !== undefined ? { declaredMime: intent.mimeType } : {}),
        }));
        return;
      }
      case "chat/attach-paste-image": {
        // Paste authority is the same strict policy as the
        // picker; only the accept path and the notice kind differ.
        const bound = requireBoundChat(ctx, "chat/attach-paste-image", authorized.target, { requireContext: true });
        if (bound === undefined) return;
        const chatId = authorized.target.chatId;
        retireAttachmentRefusals(authorized.target.projectId, chatId);
        const intent = authorized.intent;
        ctx.runSafely("chat/attach-paste-image", ctx.ingress.ingestPastedImage(chatId, bound.tabContext.token, {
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
        const bound = requireBoundChat(ctx, "chat/attach-remove", authorized.target, { requireContext: true });
        if (bound === undefined) return;
        const chatId = authorized.target.chatId;
        const attachmentId = authorized.intent.attachmentId;
        const outcome = ctx.ingress.removeAttachment(chatId, bound.tabContext.token, attachmentId);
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
        return;
      }
    }
  }

  return { handle, retireAttachmentRefusals };
}
