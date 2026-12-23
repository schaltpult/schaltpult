// The attachment/queue/health and receipts/failed-work posters out of
// attachView. The two per-connection dedup caches live here, one instance per
// connection; the connection state is read through the shared `conn` record.

import type { AttachmentDescriptor, SubmissionAcceptanceRecord, SubmissionIdentity } from "../application/submissionAcceptance.js";
import type { ReceiptView } from "../application/submissionReceipts.js";
import { projectReceipts, projectRejected, uncertainCount } from "../application/submissionReceipts.js";
import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import { draftKind } from "../application/byteOwnership.js";
import { projectQueuedPrompts, sendNowFactsOf } from "../presentation/chatSemantics.js";
import { turnHealthFrame } from "../presentation/turnHealth.js";
import { deliveryStatusKey, raiseDeliverySending, raiseDeliveryUncertain, turnShowsWork } from "../messages/deliveryMessages.js";
import type { HostMessage } from "../wire/protocol.js";
import type { ConnectionState } from "./connectionState.js";
import type { ProjectRuntime } from "./projectTypes.js";
import type { UploadIngress } from "./uploadIngress.js";
import type { TabContext, TabOwner } from "./tabContext.js";
import type { ConnectionAccess } from "./connectionAccess.js";

export type ChatPostersCtx = {
  readonly conn: ConnectionState;
  readonly deps: { readonly runtimeId: string };
  readonly ingress: UploadIngress;
  readonly tabId: string;
  post(message: HostMessage): void;
  readonly owner: TabOwner;
} & Pick<ConnectionAccess, "pendingRuntime" | "entryOf" | "statusSinkFor">;

export function createChatPosters(ctx: ChatPostersCtx) {
  const { conn, deps, ingress, tabId, post, pendingRuntime, entryOf, statusSinkFor, owner } = ctx;
  /** This connection's host attachment notices (copy only). */
  /** Last `supported` value this connection posted per chat, so a capability
   * arrival pushes exactly one update. */
  const postedAttachSupport = new Map<string, boolean | null>();

  /** One chat's current health frame — the aggregate is the source,
   * and the dismissed fact rides every frame so a reload rehydrates silently. */
  function postTurnHealthNow(chatId: string): void {
    const chat = pendingRuntime()?.application()?.registry.get(chatId)?.chat;
    post(turnHealthFrame(chatId, chat));
  }

  /** The chat's queued-prompt projection with the composer's host facts. */
  function postQueuedPrompts(chatId: string): void {
    const chat = pendingRuntime()?.application()?.registry.get(chatId)?.chat;
    if (chat === undefined) return;
    post(projectQueuedPrompts(chatId, chat.queuedProjection(), sendNowFactsOf(chat)));
  }

  /** This connection's attachment projection. Drafts are read
   * from the runtime byte store under the exact draft owner (this tab context
   * plus the authorized chat); only opaque ids, sanitized names, sizes and
   * host copy reach the frame — never bytes, base64, a path or the owner. */
  function postAttachments(chatId: string): void {
    const runtime = pendingRuntime();
    const entry = entryOf(chatId);
    if (runtime === undefined || entry === undefined || conn.context === undefined) return;
    const caps = entry.chat.promptCapabilities();
    const supported = caps === null ? null : true;
    postedAttachSupport.set(chatId, supported);
    post(ingress.project(chatId, { kind: "draft", tabId: conn.context.token, chatId }) as HostMessage);
  }

  /** The one descriptor mapper — `draftKind` keeps a pasted bitmap
   * an image instead of the default `file` fallback. */
  const descriptorOf = (draft: AttachmentDraft): AttachmentDescriptor => ({
    id: draft.id,
    name: draft.name,
    kind: draftKind(draft),
    ...(draft.size !== undefined ? { size: draft.size } : {}),
  });

  /** A capability arriving (or a chat becoming presentable) is the one push
   * that must follow a state change rather than a command. */
  function refreshAttachSupport(chatId: string): void {
    const chat = entryOf(chatId)?.chat;
    if (chat === undefined) return;
    const supported = chat.promptCapabilities() === null ? null : true;
    if (postedAttachSupport.get(chatId) === supported) return;
    postAttachments(chatId);
  }

  /** This tab context is the acceptance owner of a chat; the
   * identity is rebuilt from host facts only, never from an envelope. */
  function submissionIdentity(runtime: ProjectRuntime, chatId: string): SubmissionIdentity | undefined {
    return conn.context === undefined
      ? undefined
      : { runtimeId: deps.runtimeId, projectId: runtime.projectId, chatId, tabId: conn.context.token };
  }

  /** The presence-only receipt projection of one record. */
  function receiptOf(record: SubmissionAcceptanceRecord): ReceiptView {
    return projectReceipts([record])[0]!;
  }

  /** V9 (D6c): Retry is host-gated to a live, established v2 connection. */
  function retryAllowedOf(chatId: string): boolean {
    const chat = entryOf(chatId)?.chat;
    if (chat === undefined) return false;
    const state = chat.state();
    // Hand-built view fixtures may predate the getter; absent = v1.
    return chat.protocolVersion() === 2
      && state.binding.state === "established"
      && state.lifecycle.phase === "ready";
  }
  /** The last posted gate per chat — a state change only re-posts on a flip. */
  const postedFailedRetry = new Map<string, boolean>();
  function refreshFailedRetry(chatId: string): void {
    const next = retryAllowedOf(chatId);
    if ((postedFailedRetry.get(chatId) ?? false) === next) return;
    postFailedWork(chatId);
  }

  /** Post the chat-owned failed rows for one chat.
   * Chat-scoped by construction: rows come from `failedWorkRows(chatId)`, and
   * the wire row never carries the action owner identity. */
  function postFailedWork(chatId: string, extra: { live?: true; inserted?: { itemId: string; outcome: "failed" | "uncertain"; via: "queued" | "direct" } } = {}): void {
    const runtime = pendingRuntime();
    if (runtime === undefined) return;
    const retry = retryAllowedOf(chatId);
    postedFailedRetry.set(chatId, retry);
    post({ t: "failed-work", chatId, rows: runtime.failedWorkRows(chatId), ...(retry ? { retry: true as const } : {}), ...extra });
  }

  /** One push of every unacknowledged receipt of this tab
   * context across chats plus its rejected rows. Acknowledged actions are
   * tombstoned, so they never reappear — except an `uncertain` one, whose
   * payload-free tombstone IS its persistent notice. */
  function postReceipts(): void {
    const application = pendingRuntime()?.application();
    if (application === undefined || conn.context === undefined) return;
    const projectId = pendingRuntime()?.projectId;
    const acceptance = application.service.acceptance();
    const records = acceptance.byOwner(conn.context.token);
    // The notice survives a resume. A retired chat's tombstone is not
    // listed — the client ends the notice with its root.
    const uncertain = acceptance.uncertainTombstonesByOwner(conn.context.token)
      .filter(tombstone => application.registry.get(tombstone.identity.chatId) !== undefined)
      .map(tombstone => ({
        actionId: tombstone.actionId,
        chatId: tombstone.identity.chatId,
        outcome: "uncertain" as const,
      }));
    post({
      t: "receipts",
      receipts: [...projectReceipts(records), ...uncertain],
      rejected: projectRejected(records),
    });
    // The push is the authority for this tab's receipt line (4C): an accepted
    // record still shows `Sending…` until the agent works on it, an uncertain one
    // its count, and neither survives an acknowledged action.
    const sink = statusSinkFor(projectId);
    if (sink !== undefined && conn.focusedChatId !== "") {
      const key = deliveryStatusKey(tabId, conn.focusedChatId);
      sink.clear(key);
      const accepted = records.filter(record =>
        record.identity.chatId === conn.focusedChatId
        && record.outcome === "accepted"
        && !application.service.isQueuedSubmission(record.identity.chatId, record.actionId)).length;
      const chat = application.registry.get(conn.focusedChatId)?.chat;
      const working = chat !== undefined && turnShowsWork(chat.snapshot().items, chat.state().turn.phase !== "idle");
      if (accepted > 0 && !working) raiseDeliverySending(sink, key, conn.focusedChatId, tabId);
      else {
        // A live uncertain record and an uncertain tombstone each count once.
        const count = uncertainCount(records, conn.focusedChatId)
          + uncertain.filter(entry => entry.chatId === conn.focusedChatId).length;
        raiseDeliveryUncertain(sink, key, conn.focusedChatId, count, tabId);
      }
    }
  }

  /** After a settlement the originating connection may already be
   * replaced. Deliver the settled receipt to the current owner only — a
   * still-live origin keeps its own normal post. */
  function deliverSettledReceipt(tabContext: TabContext, receipt: ReceiptView): void {
    const current = tabContext.owner;
    if (current === undefined || current === owner) return;
    current.deliverReceipt(receipt);
  }

  return {
    postTurnHealthNow,
    postQueuedPrompts,
    postAttachments,
    descriptorOf,
    refreshAttachSupport,
    submissionIdentity,
    receiptOf,
    retryAllowedOf,
    refreshFailedRetry,
    postFailedWork,
    postReceipts,
    deliverSettledReceipt,
  };
}
