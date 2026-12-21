// 8E3: the receipt handlers out of attachView. The moved bodies are the
// pre-extraction text; only closure access became `ctx.*`. The acceptance
// store itself belongs to the runtime; the handlers re-read the owner tuple on
// every command and never treat an action id as a credential. No module-scope
// mutable state.

import type { SubmissionAcceptanceRecord, SubmissionIdentity } from "../../application/submissionAcceptance.js";
import type { RetainedDraft } from "../../application/stoppedWork.js";
import type { ReceiptView } from "../../application/submissionReceipts.js";
import {
  deliveryStatusKey,
  hostStatusSink,
  raiseDeliveryUncertain,
  raiseRestoreStatus,
  restoreStatusKey,
  type RestoreOutcome,
  type StatusSink,
} from "../../messages/deliveryMessages.js";
import type { HostMessage } from "../../wire/protocol.js";
import type { AuthorizedCommand } from "../authority/types.js";
import type { ProjectRuntime } from "../projectTypes.js";
import type { ConnectionState } from "../connectionState.js";
import type { ConnectionAccess } from "../connectionAccess.js";

export const RECEIPTS_COMMANDS = [
  "receipt/read",
  "receipt/ack",
  "receipt/restore",
] as const;

export type ReceiptsCommand = (typeof RECEIPTS_COMMANDS)[number];
type ReceiptsAuthorized = Extract<AuthorizedCommand, { command: ReceiptsCommand }>;

/** The connection facts this family reads. The reassigned connection facts are the shared
 * `state` record (N-2), so a read is always the live value. */
export type ReceiptsHandlersCtx = {
  readonly post: (message: HostMessage) => void;
  submissionIdentity(runtime: ProjectRuntime, chatId: string): SubmissionIdentity | undefined;
  receiptOf(record: SubmissionAcceptanceRecord): ReceiptView;
  readonly state: Pick<ConnectionState, "focusedChatId" | "viewContext">;
  draftOfChat(chatId: string): RetainedDraft;
  /** This connection's tab identity (4C: per-tab status keys). */
  readonly tabId: string;
} & Pick<ConnectionAccess, "authorizedRuntime" | "centerOf">;

export type ReceiptsHandlers = {
  handle(authorized: ReceiptsAuthorized): void;
};

export function createReceiptsHandlers(ctx: ReceiptsHandlersCtx): ReceiptsHandlers {
  /** The delivery/restore status port of one project (4C). */
  function statusSink(projectId: string): StatusSink | undefined {
    const center = ctx.centerOf(projectId);
    return center === undefined ? undefined : hostStatusSink(center);
  }

  const RESTORE_CODES = {
    "draft-newer": "restore.refused-draft",
    "not-presented": "restore.origin-gone",
    "origin-ended": "restore.origin-ended",
  } as const satisfies Record<string, RestoreOutcome>;

  function handle(authorized: ReceiptsAuthorized): void {
    switch (authorized.command) {
      case "receipt/read": {
        const target = authorized.target;
        const runtime = ctx.authorizedRuntime(target.projectId);
        const application = runtime.application();
        const identity = application === undefined ? undefined : ctx.submissionIdentity(runtime, target.chatId);
        const absent = () => ctx.post({ t: "receipt-absent", chatId: target.chatId, actionId: target.actionId });
        if (application === undefined || identity === undefined) { absent(); return; }
        const acceptance = application.service.acceptance();
        const record = acceptance.record(identity, target.actionId);
        const sink = statusSink(target.projectId);
        // The lookup settles the delivery status this tab raised (4C).
        const deliveryKey = deliveryStatusKey(ctx.tabId, target.chatId);
        if (sink !== undefined) sink.clear(deliveryKey);
        if (record !== undefined && record.identity.tabId === identity.tabId) {
          ctx.post({ t: "receipt", ...ctx.receiptOf(record) });
          // An uncertain outcome is the count's current truth for this chat —
          // live records and tombstones each once (the old page-load notice).
          if (sink !== undefined && record.outcome === "uncertain") {
            const uncertain = acceptance.byOwner(identity.tabId)
              .filter(candidate => candidate.identity.chatId === target.chatId && candidate.outcome === "uncertain").length;
            raiseDeliveryUncertain(sink, deliveryKey, target.chatId, uncertain, ctx.tabId);
          }
          return;
        }
        // A tombstone of THIS owner still answers its outcome; an id
        // minted by another tab context is indistinguishable from an unknown
        // one — an action id is never a credential.
        const tombstone = acceptance.tombstone(identity, target.actionId);
        if (tombstone !== undefined && tombstone.identity.tabId === identity.tabId) {
          // A transferred tombstone's payload is a failed-work row.
          ctx.post({
            t: "receipt",
            chatId: target.chatId,
            actionId: target.actionId,
            outcome: tombstone.outcome,
            ...(tombstone.transferred === true ? { failedWork: true as const } : {}),
          });
          return;
        }
        absent();
        return;
      }
      case "receipt/ack": {
        const target = authorized.target;
        const runtime = ctx.authorizedRuntime(target.projectId);
        const application = runtime.application();
        const identity = application === undefined ? undefined : ctx.submissionIdentity(runtime, target.chatId);
        if (application === undefined || identity === undefined) return;
        const acceptance = application.service.acceptance();
        const record = acceptance.record(identity, target.actionId);
        // Only this owner's SETTLED record tombstones. An in-flight,
        // foreign or unknown id changes nothing and is never echoed.
        if (record === undefined || record.identity.tabId !== identity.tabId) return;
        if (record.outcome === "accepted") return;
        acceptance.ack(identity, target.actionId);
        return;
      }
      case "receipt/restore": {
        const target = authorized.target;
        const chatId = target.chatId;
        const actionId = target.actionId;
        const runtime = ctx.authorizedRuntime(target.projectId);
        const application = runtime.application();
        const sink = statusSink(target.projectId);
        // A restore that already succeeded must not be reported as a refusal
        // when a duplicate request arrives (the row is gone in this tab too).
        const identity = application === undefined ? undefined : ctx.submissionIdentity(runtime, chatId);
        const restored = application !== undefined && identity !== undefined
          && application.service.acceptance().tombstone(identity, actionId) !== undefined;
        const refused = (reason: "draft-newer" | "not-presented" | "origin-ended") => {
          ctx.post({ t: "receipt-restore-refused", chatId, actionId, reason });
          if (sink !== undefined && !restored) {
            raiseRestoreStatus(sink, restoreStatusKey(ctx.tabId, chatId), chatId, RESTORE_CODES[reason], ctx.tabId);
          }
        };
        if (application === undefined || identity === undefined) { refused("not-presented"); return; }
        const acceptance = application.service.acceptance();
        const record = acceptance.record(identity, actionId);
        // Only this owner's rejected row is restorable. Another tab's
        // id and a nonexistent one answer identically.
        if (record === undefined || record.identity.tabId !== identity.tabId || record.outcome !== "failed") {
          refused("not-presented");
          return;
        }
        if (application.registry.get(chatId) === undefined) { refused("origin-ended"); return; }
        if (ctx.state.focusedChatId !== chatId) { refused("not-presented"); return; }
        if (ctx.draftOfChat(chatId).kind !== "absent") { refused("draft-newer"); return; }
        // Set the draft and tombstone the row in one synchronous step,
        // so two restores can never both win and no newer draft is overwritten.
        ctx.state.viewContext.displayStore.setDraft(chatId, record.text);
        acceptance.ack(identity, actionId);
        ctx.post({ t: "receipt-restored", chatId, actionId, text: record.text });
        if (sink !== undefined) {
          const key = restoreStatusKey(ctx.tabId, chatId);
          sink.clear(key);
          raiseRestoreStatus(sink, key, chatId, "restore.success", ctx.tabId);
        }
        return;
      }
    }
  }
  return { handle };
}
