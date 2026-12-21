// 8E3: the failed-work recovery and retained-stop handlers out of
// attachView. The moved bodies are the pre-extraction text; only closure
// access became `ctx.*`. `postFailedOutcome`, `draftDescriptorsOf` and
// `stoppedDraft` move with their only callers; every other helper is reached
// through ctx. No module-scope mutable state.

import type { AttachmentDescriptor } from "../../application/submissionAcceptance.js";
import type { RetainedDraft } from "../../application/stoppedWork.js";
import type { AttachmentDraft } from "../../attachments/attachmentDraft.js";
import type { AuthorizedCommand } from "../authority/types.js";
import type {
  FailedRecoveryOutcome,
  FailedRecoveryStateOutcome,
  FailedRetryResult,
  ProjectRuntime,
} from "../projectTypes.js";
import type { ConnectionState } from "../connectionState.js";
import type { ConnectionAccess } from "../connectionAccess.js";

import type { Log } from "../../util/log.js";
export const FAILED_STOP_COMMANDS = [
  "failed/recover",
  "failed/discard",
  "failed/retry",
  "failed/recovery-state",
  "stop/recover",
  "stop/discard",
] as const;

export type FailedStopCommand = (typeof FAILED_STOP_COMMANDS)[number];
type FailedStopAuthorized = Extract<AuthorizedCommand, { command: FailedStopCommand }>;

/** The connection facts this family reads. The reassigned connection facts are the shared
 * `state` record (N-2), so a read is always the live value. */
export type FailedStopHandlersCtx = {
  readonly send: (message: unknown) => void;
  readonly log: Log;
  postAttachments(chatId: string): void;
  readonly state: Pick<ConnectionState, "context" | "view" | "focusedChatId" | "viewContext">;
  draftOfChat(chatId: string): RetainedDraft;
  descriptorOf(draft: AttachmentDraft): AttachmentDescriptor;
} & Pick<ConnectionAccess, "runSafely" | "authorizedRuntime">;

export type FailedStopHandlers = {
  handle(authorized: FailedStopAuthorized): void;
};

export function createFailedStopHandlers(ctx: FailedStopHandlersCtx): FailedStopHandlers {
  /** Exactly one `failed-work-outcome` for the acting socket. */
  function postFailedOutcome(chatId: string, outcome: FailedRecoveryOutcome | FailedRecoveryStateOutcome | FailedRetryResult): void {
    const base = { t: "failed-work-outcome" as const, chatId, recoveryId: outcome.recoveryId, kind: outcome.kind };
    switch (outcome.kind) {
      case "recovered":
        ctx.send({
          ...base,
          itemId: outcome.itemId,
          destination: outcome.destination,
          text: outcome.text,
          resolution: outcome.resolution,
          ...(outcome.recordId !== undefined ? { recordId: outcome.recordId } : {}),
        });
        return;
      case "discarded":
        ctx.send({ ...base, itemId: outcome.itemId });
        return;
      case "retried":
      case "pending":
        ctx.send({ ...base, itemId: outcome.itemId });
        return;
      case "conflict":
        ctx.send({ ...base, itemId: outcome.itemId, destination: outcome.destination, destinationRevision: outcome.destinationRevision });
        return;
      case "failed":
        ctx.send({ ...base, itemId: outcome.itemId, reason: outcome.reason });
        return;
      case "refused":
        ctx.send({
          ...base,
          ...("itemId" in outcome && typeof outcome.itemId === "string" ? { itemId: outcome.itemId } : {}),
          reason: outcome.reason,
        });
        return;
      case "unknown":
        // A live round trip names the consumed item; a lookup does not.
        ctx.send({ ...base, ...("itemId" in outcome && typeof outcome.itemId === "string" ? { itemId: outcome.itemId } : {}) });
        return;
    }
  }

  /** One push of every unacknowledged receipt of this tab
   * context across chats plus its rejected rows. Acknowledged actions are
   * tombstoned, so they never reappear — except an `uncertain` one, whose
  /** This connection's own draft chips as recovery destination
   * descriptors — opaque ids and safe display fields only, never bytes. */
  function draftDescriptorsOf(runtime: ProjectRuntime, chatId: string): readonly AttachmentDescriptor[] {
    const tabContext = ctx.state.context;
    if (tabContext === undefined) return [];
    return runtime.bytes().draftsOf({ kind: "draft", tabId: tabContext.token, chatId }).map(ctx.descriptorOf);
  }
  /** The stopped-work view's destination draft (never a live chat's composer). */
  function stoppedDraft(): { kind: "absent"; revision: number } | { kind: "present"; text: string; revision: number } {
    const text = ctx.state.viewContext.displayStore.draftOf(":stopped");
    const revision = ctx.state.viewContext.displayStore.draftRevisionOf(":stopped");
    return text === "" ? { kind: "absent", revision } : { kind: "present", text, revision };
  }


  function handle(authorized: FailedStopAuthorized): void {
    const tabContext = ctx.state.context;
    if (tabContext === undefined) throw new Error("channel: failed/stop handler requires a bound tab context");
    switch (authorized.command) {
      case "failed/recover": {
        // The destination is built here from this
        // connection's own presentation and draft store — never from the
        // envelope.
        const target = authorized.target;
        const runtime = ctx.authorizedRuntime(target.projectId);
        const chatId = target.chatId;
        const presented = ctx.state.view === "show-chat" && ctx.state.focusedChatId === chatId;
        const draft = ctx.draftOfChat(chatId);
        const live = presented && runtime.application()?.registry.get(chatId) !== undefined
          ? {
              destination: {
                text: draft.kind === "present" ? draft.text : "",
                // This tab's own draft chips are the destination the
                // recovery merges into, so Append keeps them and Replace
                // releases them only after the new set is held.
                attachments: draftDescriptorsOf(runtime, chatId),
                revision: draft.revision,
              },
              commit: (text: string) => { ctx.state.viewContext.displayStore.setDraft(chatId, text); },
            }
          : undefined;
        const outcome = runtime.recoverFailed({
          tabId: tabContext.token,
          chatId,
          itemId: target.itemId,
          recoveryId: target.recoveryId,
          ...(target.resolution !== undefined ? { resolution: target.resolution } : {}),
          ...(target.expectedRevision !== undefined ? { expectedRevision: target.expectedRevision } : {}),
          ...(live !== undefined ? { live } : {}),
        });
        postFailedOutcome(chatId, outcome);
        // The acting tab sees its recovered chips; no other tab is pushed.
        if (outcome.kind === "recovered" && outcome.destination === "draft") ctx.postAttachments(chatId);
        return;
      }
      case "failed/discard": {
        const target = authorized.target;
        const runtime = ctx.authorizedRuntime(target.projectId);
        const outcome = runtime.discardFailed({
          tabId: tabContext.token,
          chatId: target.chatId,
          itemId: target.itemId,
          recoveryId: target.recoveryId,
        });
        postFailedOutcome(target.chatId, outcome);
        return;
      }
      case "failed/retry": {
        // V9 (D6c): resend one uncertain row with its stored key on the
        // current session; the row leaves only after insertion is accepted.
        const target = authorized.target;
        const runtime = ctx.authorizedRuntime(target.projectId);
        const chatId = target.chatId;
        ctx.runSafely("failed/retry", runtime.retryFailed({
          tabId: tabContext.token,
          chatId,
          itemId: target.itemId,
          recoveryId: target.recoveryId,
        }).then(outcome => postFailedOutcome(chatId, outcome)));
        return;
      }
      case "failed/recovery-state": {
        const target = authorized.target;
        const runtime = ctx.authorizedRuntime(target.projectId);
        postFailedOutcome(target.chatId, runtime.failedRecoveryState(tabContext.token, target.recoveryId));
        return;
      }
      case "stop/recover": {
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const outcome = runtime.stoppedChats.recoverStopped({
          tabId: tabContext.token,
          recordId: authorized.target.recordId,
          destination: stoppedDraft(),
          resolution: authorized.target.resolution,
          commit: draft => { ctx.state.viewContext.select({ kind: "stopped" }); ctx.state.viewContext.displayStore.setDraft(":stopped", draft.text); },
        });
        if (outcome.kind === "recovered") ctx.send({ t: "stop/recovered", recordId: outcome.recordId, text: outcome.text, revision: outcome.revision });
        else if (outcome.kind === "conflict") ctx.send({ t: "stop/conflict", recordId: outcome.recordId });
        else if (outcome.kind === "bytes-unavailable") ctx.send({ t: "stop/bytes-unavailable", recordId: outcome.recordId });
        else if (outcome.kind === "no-work") ctx.send({ t: "stop/no-work", recordId: outcome.recordId });
        else ctx.log.warn("channel: stop/recover for an unknown or non-owned record");
        return;
      }
      case "stop/discard": {
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const outcome = runtime.stoppedChats.discardStopped(tabContext.token, authorized.target.recordId);
        if (outcome.kind === "discarded") ctx.send({ t: "stop/discarded", recordId: outcome.recordId });
        else ctx.log.warn("channel: stop/discard for an unknown or non-owned record");
        return;
      }
    }
  }
  return { handle };
}
