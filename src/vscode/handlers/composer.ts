// The composer family out of createPanel's INTENT_HANDLERS: `chat/send`, the draft
// mirror and the `chat/attach*` handlers, mirroring `server/handlers/chatComposer.ts`.
// The moved bodies are the pre-extraction text; only closure access became `ctx.*`.
// No module-scope mutable state: the notice maps are owned by createPanel.

import * as vscode from "vscode";
import { appendPicked, markSendErrors, removeAttachment, removeAttachments, resolveIds, restoreSubmission } from "../../attachments/attachmentDraft.js";
import { appendPastedImage, MAX_PASTED_IMAGE_BYTES } from "../../attachments/pasteImage.js";
import { appendClientFile } from "../../attachments/clientFile.js";
import { messageText } from "../../messages/catalog.js";
import { attachmentCapKey, attachmentUnknownKey, raiseAttachmentCap, raiseAttachmentUnknown } from "../../messages/refusalMessages.js";
import { deliveryStatusKey, raiseDeliveryAccepted, raiseDeliveryNotAccepted, raiseDeliverySending, raiseDeliveryUncertain } from "../../messages/deliveryMessages.js";
import { chatMarkdown, hasMessages, markdownFileName } from "../../presentation/chatMarkdown.js";
import { COMPOSER_COMMANDS } from "./families.js";
import type { FamilyHandlers } from "./types.js";
import type { PanelDeps } from "../panelTypes.js";
import type { ChatDisplayStore } from "../../wire/panelState.js";
import type { HostMessage } from "../../wire/protocol.js";
import type { StatusSink } from "../../messages/deliveryMessages.js";
import type { recoveryKindOf as recoveryKindOfBinding } from "../../host/recoveryProjection.js";
import { routeChatSubmission } from "../../application/submissionRouting.js";
import { reportAttachmentNotAdded, type AttachmentNoticeLedger } from "../../messages/attachmentNoticeLedger.js";

export type ComposerHandlerCtx = {
  readonly deps: PanelDeps;
  readonly display: ChatDisplayStore;
  readonly statusSink: StatusSink;
  readonly STATUS_ID: string;
  /** Last-send notices per chat, owned by createPanel (also read by its snapshot builder). */
  readonly attachmentNotices: Map<string, { id: string; name: string; text: string }[]>;
  /** Shared per-chat attachment notice ledger (file/image kinds). */
  readonly attachmentLedger: AttachmentNoticeLedger;
  post(frame: HostMessage): void;
  titleOf(chatId: string, agentName: string): string;
  postAttachments(chatId: string): void;
  postQueuedPrompts(chatId: string): void;
  recoveryKindOf(chatId: string): ReturnType<typeof recoveryKindOfBinding>;
};

export function createComposerHandlers(ctx: ComposerHandlerCtx): FamilyHandlers<typeof COMPOSER_COMMANDS> {
  return {
      "chat/send": async (intent) => {
        // Resolve strictly by the validated chatId — never fall back to
        // a different focused chat when the live handle is detached.
        if (!ctx.deps.registry.get(intent.chatId)) return;
        // The CURRENT host binding is the send
        // authority — a non-none recovery card blocks every send before the
        // draft clear, attachment resolution, telemetry, queueing or prompt.
        // The renderer's projection is presentation, never authorization; the
        // draft and chips stay intact for the explicit recovery choices.
        const recovery = ctx.recoveryKindOf(intent.chatId);
        if (recovery !== "none") {
          ctx.deps.log.warn(`panel: chat/send refused for ${intent.chatId} — recovery ${recovery} is unresolved`);
          return;
        }
        ctx.display.setDraft(intent.chatId, ""); // the draft was consumed by the send
        ctx.post({ t: "unseen", chatId: intent.chatId, firstUnseen: null }); // whoever answers has read
        // Ids resolve against THIS chat's draft only; unknown ids
        // are skipped with a visible notice — one forged id must not
        // strip the whole set (the draft itself stays intact).
        const { resolved: attachments, unknown: unknownIds } = intent.attachmentIds !== undefined
          ? resolveIds(ctx.display.attachmentsOf(intent.chatId), intent.attachmentIds)
          : { resolved: [], unknown: [] as string[] };
        // Corner: an attachments-only send whose every id failed to
        // resolve must not ship an empty prompt — restore the draft instead.
        if (intent.text.length === 0 && attachments.length === 0) {
          ctx.post({
            t: "prompt-error",
            chatId: intent.chatId,
            reason: "attachments could not be resolved",
            draft: intent.text,
          });
          ctx.postAttachments(intent.chatId);
          return;
        }
        ctx.deps.telemetry?.event("message_sent"); // count only — never text
        // The service owns the prompt + first-send history effects.
        ctx.attachmentNotices.delete(intent.chatId); // a new attempt retires the last send notices
        ctx.attachmentLedger.clear(intent.chatId);
        if (unknownIds.length > 0) {
          raiseAttachmentUnknown(ctx.statusSink, { chatId: intent.chatId, count: unknownIds.length });
          ctx.attachmentLedger.remember(intent.chatId, attachmentUnknownKey(intent.chatId), "file");
        }
        // HOST truth decides queue-vs-send — the
        // webview's turnPhase is a projection and a stale one must never mint
        // a second session/prompt. Busy turn (or the first-send operation in
        // flight) enqueues; the drafts were already snapshotted above.
        const sendChat = ctx.deps.registry.get(intent.chatId)!.chat;
        const route = routeChatSubmission(sendChat, {
          mode: intent.mode ?? "queue",
          queueAvailable: true,
        });
        const consumeAttachments = (): void => {
          if (attachments.length === 0) return;
          ctx.display.setAttachments(
            intent.chatId,
            removeAttachments(ctx.display.attachmentsOf(intent.chatId), attachments.map((a) => a.id)),
          );
          ctx.postAttachments(intent.chatId);
        };
        if (intent.sendAt !== undefined) {
          sendChat.schedulePrompt(intent.text, attachments, intent.sendAt);
          consumeAttachments();
          ctx.postQueuedPrompts(intent.chatId);
          return;
        }
        if (route === "queue") {
          sendChat.enqueuePrompt(intent.text, attachments);
          consumeAttachments();
          ctx.postQueuedPrompts(intent.chatId);
          return; // never falls into the prompt-error draft-restore branch
        }
        if (route === "next") {
          sendChat.enqueueNextPrompt(intent.text, attachments);
          consumeAttachments();
          ctx.postQueuedPrompts(intent.chatId);
          return;
        }
        // 4C: the host knows the acceptance and the settlement; the bar says
        // so in both surfaces (proposal 3.7). The key is per chat.
        const deliveryKey = deliveryStatusKey(ctx.STATUS_ID, intent.chatId);
        ctx.statusSink.clear(deliveryKey);
        raiseDeliverySending(ctx.statusSink, deliveryKey, intent.chatId);
        // The send consumes its chips now, not at settlement: on v1 the prompt
        // settles only when the turn ends, and files attached meanwhile belong
        // to the next message.
        consumeAttachments();
        const restoreFailed = (): string => {
          const restored = restoreSubmission(
            { text: intent.text, attachments },
            { text: ctx.display.draftOf(intent.chatId), attachments: ctx.display.attachmentsOf(intent.chatId) },
          );
          ctx.display.setAttachments(intent.chatId, restored.attachments);
          ctx.display.setDraft(intent.chatId, restored.text);
          return restored.text;
        };
        let outcome: Awaited<ReturnType<typeof ctx.deps.chatService.submitPrompt>>;
        try {
          outcome = await ctx.deps.chatService.submitPrompt(intent.chatId, intent.text, attachments);
        } catch (error) {
          // The boundary reports the failure; `Sending…` must not outlive it.
          ctx.statusSink.clear(deliveryKey);
          restoreFailed();
          ctx.postAttachments(intent.chatId);
          throw error;
        }
        // An uncertain delivery may already have run. The echo row
        // stays as its record, so restoring the draft would invite a second run.
        if (outcome.status === "failed" && outcome.delivery === "uncertain") {
          ctx.statusSink.clear(deliveryKey);
          raiseDeliveryUncertain(ctx.statusSink, deliveryKey, intent.chatId, 1);
          ctx.deps.registry.get(intent.chatId)?.chat.appendNotice(
            // V9 (D6c): a v2 response that never arrived is the one case the
            // client cannot rule out; v1 keeps its shipped sentence.
            messageText(outcome.settlementReason !== undefined ? "delivery.uncertain-ran" : "delivery.uncertain-not-restored"),
            "warning",
          );
        } else if (outcome.status === "failed") {
          ctx.statusSink.clear(deliveryKey);
          raiseDeliveryNotAccepted(ctx.statusSink, deliveryKey, intent.chatId);
          // The restored text is a draft again — the webview's input
          // event does not re-fire, so the host set is authoritative here.
          const draft = restoreFailed();
          if (outcome.attachmentFailures !== undefined) {
            ctx.display.setAttachments(
              intent.chatId,
              markSendErrors(ctx.display.attachmentsOf(intent.chatId), outcome.attachmentFailures),
            );
          }
          ctx.postAttachments(intent.chatId); // Chips restore on failed send
          ctx.post({
            t: "prompt-error",
            chatId: intent.chatId,
            reason: outcome.error instanceof Error ? outcome.error.message : String(outcome.error),
            draft,
          });
          return;
        }
        if (outcome.status === "unknown-chat") {
          ctx.statusSink.clear(deliveryKey);
          return;
        }
        if (outcome.status === "sent") {
          ctx.statusSink.clear(deliveryKey);
          raiseDeliveryAccepted(ctx.statusSink, deliveryKey, intent.chatId);
          // Merge — the skip notice stored above must survive the
          // sent outcome's fallback notices, not be replaced by them.
          const sent = outcome.attachmentNotices?.map((n) => ({ id: n.attachmentId, name: n.name, text: n.text })) ?? [];
          const prior = ctx.attachmentNotices.get(intent.chatId) ?? [];
          if (sent.length > 0 || prior.length > 0) ctx.attachmentNotices.set(intent.chatId, [...prior, ...sent]);
        }
        ctx.postAttachments(intent.chatId);
        return;
      },
      "chat/draft": (intent) => {
        // Belt-and-braces: a stale renderer emits draft("") immediately
        // before chat/send. While recovery owns this chat, never consume the
        // host draft — the send refusal above must leave it for the explicit
        // recovery choices. Non-empty edits still update the record.
        if (intent.text === "" && ctx.recoveryKindOf(intent.chatId) !== "none") {
          ctx.deps.log.warn(`panel: chat/draft clear refused for ${intent.chatId} — recovery is unresolved`);
          return;
        }
        ctx.display.setDraft(intent.chatId, intent.text); // "" clears the record's draft
        return;
      },
      "chat/new-chat": () => { void vscode.commands.executeCommand("schaltpult.newConversation"); },
      "chat/save-markdown": async (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry === undefined) return;
        const items = entry.chat.snapshot().items;
        const title = ctx.titleOf(intent.chatId, entry.agentName);
        const agent = ctx.deps.catalog().find((known) => known.name === entry.agentName)?.agentDefinition.displayName ?? entry.agentName;
        if (hasMessages(items)) await ctx.deps.saveFile?.(markdownFileName(title), chatMarkdown(items, { title, agent }));
      },
      "chat/edit-message": async (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry !== undefined) await ctx.deps.editMessage?.(intent.chatId, markdownFileName(ctx.titleOf(intent.chatId, entry.agentName)), intent.text);
      },
      "chat/attach": async (intent) => {
        // The ONLY file channel is the host-owned native
        // dialog. The chatId is captured at dialog-open; results are
        // discarded when the chat closed meanwhile.
        // The composer no longer emits this intent (the local picker
        // uses chat/attach-client-file). It is retained
        // deliberately as the host-dialog fallback path for hosts/tests that
        // drive the native file picker through the panel intent surface.
        if (ctx.deps.pickAttachments === undefined) {
          ctx.deps.log.warn("panel: chat/attach ignored (no attachment picker)");
          return;
        }
        const picked = await ctx.deps.pickAttachments();
        if (picked === undefined) return; // user cancelled the dialog
        if (ctx.deps.registry.get(intent.chatId) === undefined) return; // chat closed meanwhile
        // Retire the last notices only once the pick is real — on
        // cancel the host map keeps mirroring what the webview still shows.
        ctx.attachmentNotices.delete(intent.chatId);
        ctx.attachmentLedger.clear(intent.chatId);
        // Files beyond the per-chat cap are counted, never silently
        // dropped — a visible notice names the truncation.
        const { list, dropped } = appendPicked(
          ctx.display.attachmentsOf(intent.chatId),
          picked.map((f) => ({
            fsPath: f.fsPath,
            uri: vscode.Uri.file(f.fsPath).toString(),
            ...(f.size !== undefined ? { size: f.size } : {}),
          })),
        );
        ctx.display.setAttachments(intent.chatId, list);
        if (dropped > 0) {
          raiseAttachmentCap(ctx.statusSink, { chatId: intent.chatId, dropped });
          ctx.attachmentLedger.remember(intent.chatId, attachmentCapKey(intent.chatId), "file");
        }
        ctx.postAttachments(intent.chatId);
        return;
      },
      "chat/attach-remove": (intent) => {
        ctx.attachmentNotices.delete(intent.chatId);
        ctx.attachmentLedger.clear(intent.chatId);
        ctx.display.setAttachments(
          intent.chatId,
          removeAttachment(ctx.display.attachmentsOf(intent.chatId), intent.attachmentId),
        );
        ctx.postAttachments(intent.chatId);
        return;
      },
      "chat/attach-client-file": (intent) => {
        // Bytes are decoded here exactly once; the host holds
        // the only copy. Caps/sniff live in clientFile; rejections surface
        // through the same notice map as the paste path.
        if (ctx.deps.registry.get(intent.chatId) === undefined) return;
        const bytes = new Uint8Array(Buffer.from(intent.bytesBase64, "base64"));
        const { list, accepted, rejection } = appendClientFile(
          ctx.display.attachmentsOf(intent.chatId),
          {
            bytes,
            fileName: intent.name,
            ...(intent.mimeType !== undefined ? { declaredMime: intent.mimeType } : {}),
          },
        );
        if (rejection !== undefined) {
          // One pick batch can reject several files — one entry each (4F).
          reportAttachmentNotAdded(ctx.statusSink, ctx.attachmentLedger, { chatId: intent.chatId, kind: "file", reason: rejection });
        } else if (accepted !== undefined) {
          ctx.display.setAttachments(intent.chatId, list);
          ctx.attachmentLedger.clear(intent.chatId, "file");
        }
        ctx.postAttachments(intent.chatId);
        return;
      },
      "chat/attach-paste-image": (intent) => {
        // The bridge JSON-serializes, so bytes ride as base64 and
        // are decoded here exactly once — the host is the sole producer of
        // the wire base64; nothing byte-shaped persists webview-side.
        if (ctx.deps.registry.get(intent.chatId) === undefined) return;
        const bytes = new Uint8Array(Buffer.from(intent.bytesBase64, "base64"));
        const { list, accepted, rejection } = appendPastedImage(
          ctx.display.attachmentsOf(intent.chatId),
          {
            bytes,
            ...(intent.mime !== undefined ? { declaredMime: intent.mime } : {}),
            ...(intent.fileName !== undefined ? { fileName: intent.fileName } : {}),
          },
        );
        if (rejection !== undefined) {
          // Replace, never accumulate — only the latest paste rejection is current.
          reportAttachmentNotAdded(ctx.statusSink, ctx.attachmentLedger, { chatId: intent.chatId, kind: "image", reason: rejection });
        } else if (accepted !== undefined) {
          ctx.display.setAttachments(intent.chatId, list);
          ctx.attachmentLedger.clear(intent.chatId, "image");
        }
        ctx.postAttachments(intent.chatId);
        return;
      },
      "chat/attach-paste-uri": async (intent) => {
        // The webview cannot read host files — it sends
        // only the URI. Uri.parse is authoritative here: any
        // parsed scheme other than file is dropped; the stat-size gate runs
        // BEFORE readFile; every other cap/sniff/sanitize rule
        // comes from the shared appendPastedImage call, unchanged.
        if (ctx.deps.registry.get(intent.chatId) === undefined) return;
        const pasteNotice = (reason: string): void => {
          // Replace, never accumulate — the same slot as attach-paste-image (4F).
          reportAttachmentNotAdded(ctx.statusSink, ctx.attachmentLedger, { chatId: intent.chatId, kind: "image", reason });
        };
        const uri = vscode.Uri.parse(intent.uri);
        if (uri.scheme !== "file") {
          pasteNotice("couldn't read the image file.");
          return;
        }
        let size: number;
        try {
          size = (await vscode.workspace.fs.stat(uri)).size;
        } catch {
          pasteNotice("couldn't read the image file.");
          return;
        }
        if (size > MAX_PASTED_IMAGE_BYTES) {
          pasteNotice("larger than 8 MB.");
          return;
        }
        let bytes: Uint8Array;
        try {
          bytes = new Uint8Array(await vscode.workspace.fs.readFile(uri));
        } catch {
          pasteNotice("couldn't read the image file.");
          return;
        }
        if (ctx.deps.registry.get(intent.chatId) === undefined) return; // chat closed while reading
        const fallbackName = intent.uri.slice(intent.uri.lastIndexOf("/") + 1);
        let fallbackDecoded = fallbackName;
        try {
          fallbackDecoded = decodeURIComponent(fallbackName);
        } catch {
          fallbackDecoded = fallbackName; // malformed escape — keep raw, sanitizeBasename cleans it
        }
        const { list, accepted, rejection } = appendPastedImage(
          ctx.display.attachmentsOf(intent.chatId),
          { bytes, fileName: intent.fileName ?? fallbackDecoded },
        );
        if (rejection !== undefined) {
          pasteNotice(rejection);
          return;
        }
        if (accepted !== undefined) {
          ctx.display.setAttachments(intent.chatId, list);
          ctx.attachmentLedger.clear(intent.chatId, "image");
        }
        ctx.postAttachments(intent.chatId);
        return;
      },
  };
}
