// Q-6: the server's `chat/send` handler out of chatComposer. The body is the
// pre-split text of the `chat/send` case; it runs as named phases —
// `resolveSendAttachments` (draft handles and the representability check),
// `onSendAccepted` (the synchronous acceptance verdict) and `settleSendOutcome`
// (the settled outcome) — over one per-send `SendRun` record. No module-scope
// mutable state.

import type { DraftOwner } from "../../application/byteOwnership.js";
import type { AttachmentDescriptor, SubmissionAcceptanceRecord } from "../../application/submissionAcceptance.js";
import type { AcceptSubmitOutcome } from "../../application/submissionTypes.js";
import type { AttachmentDraft } from "../../attachments/attachmentDraft.js";
import { PromptTooLargeError } from "../../attachments/promptBudget.js";
import { preflightUpload } from "../../attachments/uploadPreflight.js";
import {
  deliveryStatusKey,
  raiseDeliveryNotAccepted,
  raiseDeliverySending,
  type StatusSink,
} from "../../messages/deliveryMessages.js";
import { noticeFrame } from "../../messages/noticeFrames.js";
import {
  raiseSubmissionAttachmentRefusal,
  submissionRefusalCode,
  submissionRefusalKey,
} from "../../messages/refusalMessages.js";
import type { AuthorizedOf } from "../authority/types.js";
import type { ProjectRuntime } from "../projectTypes.js";
import type { TabContext } from "../tabContext.js";
import type { ChatComposerHandlersCtx } from "./chatComposerCtx.js";
import type { SubmissionRoute } from "../../application/submissionRouting.js";

type ChatSendAuthorized = AuthorizedOf<"chat/send">;

/** The composer context plus the two family-local helpers the send reads. */
export type ChatSendCtx = ChatComposerHandlersCtx & {
  deliverySink(projectId: string): StatusSink | undefined;
  retireAttachmentRefusals(projectId: string, chatId: string): void;
};

/** What the phases of one send share: the facts `chat/send` fixed before its first await. */
type SendRun = {
  readonly ctx: ChatSendCtx;
  readonly runtime: ProjectRuntime;
  readonly sink: StatusSink | undefined;
  readonly tabId: string;
  readonly chatId: string;
  readonly actionId: string;
  readonly intent: ChatSendAuthorized["intent"];
  readonly tabContext: TabContext;
  readonly draftOwner: DraftOwner;
  readonly refuseSubmission: (chatId: string, actionId: string, reason: string, ids?: readonly string[]) => void;
  readonly settleDelivery: (chatId: string) => void;
  readonly claims: Map<string, string>;
};

type SendAttachmentResolution =
  | { readonly refused: true }
  | { readonly refused: false; readonly drafts: readonly AttachmentDraft[] | undefined };

/** Every id resolves against this tab's draft, then the whole-send representability check; a refusal ends the send. */
function resolveSendAttachments(run: SendRun): SendAttachmentResolution {
  const { ctx, runtime, chatId, actionId, intent, draftOwner, refuseSubmission } = run;

  // Every id must resolve against THIS tab's live draft
  // for THIS chat before any acceptance — a foreign or forged handle is
  // refused whole, with no receipt and no agent effect.
  const requestedIds = intent.attachmentIds ?? [];
  const resolved = requestedIds.length > 0
    ? runtime.bytes().resolveDraft(draftOwner, requestedIds)
    : undefined;
  if (resolved !== undefined && !resolved.ok) {
    // A handle minted by an earlier runtime is
    // its own truthful refusal; every other unusable claim keeps the
    // unavailable class. The ids echoed are the bounded strings this
    // connection just sent.
    const refusal = resolved.reason === "old-runtime" ? "attachment-old-runtime" : "attachment-unavailable";
    ctx.log.warn(`channel: chat/send refused — an attachment handle is unusable (${refusal})`);
    refuseSubmission(chatId, actionId, refusal, requestedIds);
    // An old-runtime refusal leaves the displayed list alone: the client
    // still shows its stale chips and marks them from this frame, so a
    // re-projection here would silently resurrect a dead handle.
    if (refusal === "attachment-unavailable") ctx.postAttachments(chatId);
    return { refused: true };
  }
  const attachmentDrafts = resolved?.drafts;
  // The whole-send representability check runs
  // before any acceptance — a byte this connection cannot represent
  // leaves no owner, no receipt and no prompt behind.
  const liveCaps = ctx.entryOf(chatId)?.chat.promptCapabilities();
  const preflight = preflightUpload({
    text: intent.text,
    drafts: attachmentDrafts ?? [],
    capabilities: liveCaps === null || liveCaps === undefined
      ? { embeddedContext: false }
      : {
          embeddedContext: liveCaps.embeddedContext,
          promptImage: liveCaps.image,
          promptAudio: liveCaps.audio,
        },
    ...(ctx.deps.maxPromptFrameBytes !== undefined ? { maxFrameBytes: ctx.deps.maxPromptFrameBytes } : {}),
  });
  if (!preflight.ok && preflight.refusal === "unrepresentable") {
    ctx.log.warn(`channel: chat/send refused — attachment ${preflight.attachmentId} is unrepresentable (${preflight.reason})`);
    refuseSubmission(chatId, actionId, "attachment-unrepresentable");
    ctx.postAttachments(chatId);
    return { refused: true };
  }
  if (!preflight.ok && preflight.refusal === "too-large") {
    ctx.log.warn("channel: chat/send refused — the prompt frame exceeds the budget");
    refuseSubmission(chatId, actionId, "prompt-too-large");
    // Our own refusal, not an agent's answer: the catalog sentence, unchanged.
    ctx.post(noticeFrame("prompt.failed", { detail: new PromptTooLargeError(preflight.frameBytes).message }, { chatId, tone: "error" }));
    ctx.postAttachments(chatId);
    return { refused: true };
  }
  return { refused: false, drafts: attachmentDrafts };
}

/** The synchronous acceptance verdict: the accepted receipt, `Sending…`, the draft clear and the byte transfer. */
function onSendAccepted(run: SendRun, record: SubmissionAcceptanceRecord, attachmentDrafts: readonly AttachmentDraft[] | undefined, route: SubmissionRoute): void {
  const { ctx, runtime, sink, tabId, chatId, tabContext, draftOwner } = run;
  ctx.post({ t: "receipt", ...ctx.receiptOf(record) });
  // Only a direct send makes a sending claim; a queued submission waits.
  if (route === "send" && sink !== undefined && ctx.state.focusedChatId === chatId) {
    const deliveryKey = deliveryStatusKey(tabId, chatId);
    sink.clear(deliveryKey);
    raiseDeliverySending(sink, deliveryKey, chatId, tabId);
    run.claims.set(chatId, record.actionId);
  }
  // The submission now owns the text. The composer's own empty
  // chat/draft follows the receipt and is lost on a reload or chat
  // switch, so clear here; a draft that differs or is newer stays.
  const drafts = ctx.state.viewContext.displayStore;
  if (record.text !== "" && drafts.draftRevisionOf(chatId) === record.draftRevision
    && drafts.draftOf(chatId) === record.text) {
    drafts.setDraft(chatId, "");
    ctx.state.rootsPresentation?.opened(chatId);
    ctx.publishRoots();
  }
  if (attachmentDrafts !== undefined) {
    // Draft owner → submission owner, all-or-nothing.
    // The host-confirmed empty list is the composer's clear.
    const moved = runtime.bytes().transfer(
      attachmentDrafts.map(draft => draft.id),
      draftOwner,
      { kind: "submission", chatId, actionId: record.actionId },
    );
    if (!moved) ctx.log.error("channel: chat/send could not transfer its draft bytes");
  }
  // An accepted send re-projects the chips for this chat,
  // exactly like the native panel's new attempt.
  ctx.ingress.projectAttachments(chatId, tabContext.token);
}

/** The settled outcome: a stale lease hands the receipt to the context's owner, otherwise refused, sent, replayed, uncertain or failed. */
function settleSendOutcome(run: SendRun, outcome: AcceptSubmitOutcome): void {
  const { ctx, chatId, actionId, intent, tabContext, refuseSubmission, settleDelivery } = run;
  if (ctx.state.lease !== "active") {
    // The submission is settled; deliver its receipt to the
    // context's current owner instead of the replaced channel.
    const settled = outcome.status === "accepted-and-sent" ? outcome.acceptance
      : outcome.status === "uncertain" ? outcome.acceptance
      : outcome.status === "failed" ? outcome.acceptance
      : outcome.status === "replayed" ? outcome.acceptance
      : undefined;
    if (settled !== undefined && settled.outcome !== "accepted") {
      // Failed/uncertain work is transferred to the
      // failed-work store, so the new owner must not treat it as
      // legacy rejected work.
      ctx.deliverSettledReceipt(
        tabContext,
        settled.outcome === "failed" || settled.outcome === "uncertain"
          ? { ...ctx.receiptOf(settled), failedWork: true as const }
          : ctx.receiptOf(settled),
      );
    }
    return;
  }
  if (outcome.status === "refused") {
    // A host refusal reaches the
    // acting connection only. Nothing was queued and no draft was
    // consumed, so no rejected row or failed work exists.
    refuseSubmission(chatId, actionId, outcome.reason);
    if (outcome.reason === "action-conflict") {
      ctx.post({ t: "prompt-error", chatId, reason: `send refused (${outcome.reason})`, draft: intent.text });
    }
    ctx.log.warn(`channel: chat/send refused (${outcome.reason})`);
    return;
  }
  if (outcome.status === "queued" || outcome.status === "next" || outcome.status === "scheduled") {
    // Defensive: a queued/next/scheduled submission never keeps a `Sending…` claim.
    settleDelivery(chatId);
    return;
  }
  if (outcome.status === "accepted-and-sent") {
    ctx.post({ t: "receipt", ...ctx.receiptOf(outcome.acceptance) });
    settleDelivery(chatId);
    return;
  }
  if (outcome.status === "replayed") {
    // A settled replay reports the same settled outcome once more; an
    // in-flight replay adds no receipt (the original call will).
    if (outcome.acceptance.outcome !== "accepted") {
      ctx.post({ t: "receipt", ...ctx.receiptOf(outcome.acceptance) });
      settleDelivery(chatId);
    }
    return;
  }
  if (outcome.status === "uncertain") {
    // The row is the single record — no ack, no
    // tombstone, no inherited prompt-error or draft restore.
    ctx.post({ t: "receipt", ...ctx.receiptOf(outcome.acceptance), failedWork: true });
    settleDelivery(chatId);
    return;
  }
  if (outcome.status === "failed") {
    ctx.post({ t: "receipt", ...ctx.receiptOf(outcome.acceptance), failedWork: true });
    settleDelivery(chatId);
  }
}

export function createChatSendHandler(ctx: ChatSendCtx): (authorized: ChatSendAuthorized, envelope: Record<string, unknown>) => void {
  /** The send whose `Sending…` each chat shows. */
  const claims = new Map<string, string>();
  return function handleSend(authorized, envelope): void {
    const runtime = ctx.authorizedRuntime(authorized.target.projectId);
    const application = runtime.application();
    const tabId = ctx.tabId;
    const sink = ctx.deliverySink(runtime.projectId);
    /** One refusal frame plus its delivery status, when this tab shows the chat. */
    const refuseSubmission = (chatId: string, actionId: string, reason: string, ids?: readonly string[]): void => {
      ctx.post({
        t: "submission-refused",
        chatId,
        actionId,
        reason,
        ...(ids === undefined ? {} : { ids: [...ids] }),
      });
      if (claims.get(chatId) === actionId) claims.delete(chatId);
      if (sink === undefined || ctx.state.focusedChatId !== chatId) return;
      const deliveryKey = deliveryStatusKey(tabId, chatId);
      sink.clear(deliveryKey);
      if (submissionRefusalCode(reason) !== undefined) {
        raiseSubmissionAttachmentRefusal(sink, { chatId, reason, targetTabId: tabId });
      } else {
        raiseDeliveryNotAccepted(sink, deliveryKey, chatId, tabId);
      }
    };
    /** The submission settled: `Sending…` has nothing left to wait for. */
    const settleDelivery = (chatId: string): void => {
      // One that only waits in the queue does not end the claim of another.
      const claim = claims.get(chatId);
      if (claim !== undefined && claim !== actionId) return;
      claims.delete(chatId);
      if (sink === undefined) return;
      sink.clear(deliveryStatusKey(tabId, chatId));
    };
    if (!application || !application.registry.get(authorized.target.chatId)) {
      ctx.log.warn("channel: chat/send for an unknown chat");
      ctx.refuseSend(envelope, "unknown-chat");
      return;
    }
    // A new attempt retires the previous refusal sentence, as the browser's
    // one delivery slot did before 4F.
    sink?.clear(submissionRefusalKey(authorized.target.chatId, tabId));
    ctx.retireAttachmentRefusals(runtime.projectId, authorized.target.chatId);
    // Capture the view's CURRENT draft revision synchronously — before
    // any await — so a late failure can never inject stale text over
    // newer input. The action id is client-minted (retries
    // dedupe) or runtime-minted here.
    const clientActionId = envelope.actionId;
    const actionId = typeof clientActionId === "string" && clientActionId.length > 0
      ? clientActionId
      : application.service.acceptance().mintActionId();
    if (actionId === "counter-exhausted") {
      ctx.log.warn("channel: acceptance counter exhausted");
      ctx.refuseSend(envelope, "counter-exhausted");
      return;
    }
    const intent = authorized.intent;
    const chatId = authorized.target.chatId;
    const tabContext = ctx.state.context!;
    const identity = ctx.submissionIdentity(runtime, chatId)!;
    const draftOwner: DraftOwner = { kind: "draft", tabId: tabContext.token, chatId };
    // An in-flight action id replays through its
    // live acceptance record. Its drafts already moved to the submission
    // owner, so re-resolving them against the draft would refuse a retry
    // that must be inert. Same text still replays; a changed payload keeps
    // the shipped action-conflict refusal.
    const liveRecord = application.service.acceptance().record(identity, actionId);
    // A tombstoned action replays through its tombstone, never
    // through the draft owner — its bytes may already live under the
    // failed owner, and a lost-response retry must stay inert instead of
    // surfacing a false attachment-unavailable refusal.
    const tombstoned = application.service.acceptance().tombstone(identity, actionId) !== undefined;
    if (liveRecord !== undefined) {
      // A live replay must carry the same attachment ids — a
      // changed id list is a changed payload and keeps the shipped
      // action-conflict refusal.
      const replayedIds = liveRecord.attachments.map(attachment => attachment.id);
      const requestedIds = intent.attachmentIds ?? [];
      if (replayedIds.length !== requestedIds.length || replayedIds.some((id, index) => id !== requestedIds[index])) {
        ctx.log.warn("channel: chat/send refused (action-conflict)");
        refuseSubmission(chatId, actionId, "action-conflict");
        ctx.post({ t: "prompt-error", chatId, reason: "send refused (action-conflict)", draft: intent.text });
        return;
      }
    }
    const run: SendRun = {
      ctx, runtime, sink, tabId, chatId, actionId, intent, tabContext, draftOwner, refuseSubmission, settleDelivery, claims,
    };
    let attachmentDrafts: readonly AttachmentDraft[] | undefined;
    if (liveRecord === undefined && !tombstoned) {
      const resolution = resolveSendAttachments(run);
      if (resolution.refused) return;
      attachmentDrafts = resolution.drafts;
    }
    const descriptors: readonly AttachmentDescriptor[] | undefined = liveRecord !== undefined
      ? liveRecord.attachments
      : attachmentDrafts?.map(ctx.descriptorOf);
    ctx.runSafely("chat/send", application.service.acceptSubmission({
      chatId,
      text: intent.text,
      ...(intent.mode !== undefined ? { mode: intent.mode } : {}),
      ...(intent.sendAt !== undefined ? { sendAt: intent.sendAt } : {}),
      actionId,
      draftRevision: liveRecord !== undefined ? liveRecord.draftRevision : ctx.state.viewContext.draft().revision,
      identity,
      ...(descriptors !== undefined ? { attachments: descriptors } : {}),
      ...(attachmentDrafts !== undefined ? { attachmentDrafts } : {}),
      // The accepted receipt is posted at the synchronous
      // verdict, before any delivery await; the settled one follows it.
      onAccepted: (record, route) => {
        onSendAccepted(run, record, attachmentDrafts, route);
      },
    }).then(outcome => {
      settleSendOutcome(run, outcome);
    }, error => {
      // A thrown acceptance must not strand the pending composer.
      if (ctx.state.lease === "active") refuseSubmission(chatId, actionId, "internal-error");
      throw error;
    }));
    return;
  };
}
