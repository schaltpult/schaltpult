// Stopped chats of one project runtime: the stop transaction, the retention of
// each tab's draft and transcript, recovery and discard of retained work, and
// the scoped retirement of an agent's chats. Moved out of `createRuntime`; the
// runtime object delegates to the members returned here.

import type { ChatApplication } from "../application/chatApplication.js";
import type { ChatRetirement, StopOutcome, StopRequest, StoppedChatsContract } from "./projectTypes.js";
import type { ChatAggregate } from "../chat/chatTypes.js";
import type { StoppedWorkRecord, RetainedDraft, createStoppedWorkStore } from "../application/stoppedWork.js";
import { captureChatStop, createStopGuard, type StopCapture } from "../application/stopGuard.js";
import { nextPromptIds, waitingPromptIds } from "../chat/promptQueue.js";
import type { ByteOwnership } from "../application/byteOwnership.js";
import type { TabContextStore } from "./tabContext.js";

function captureOf(chatId: string, chat: ChatAggregate, draft: RetainedDraft): StopCapture {
  return captureChatStop(chatId, chat, draft.kind === "present" ? { kind: "present", text: draft.text } : { kind: "absent" });
}

export type StoppedChatsDeps = {
  projectId: string;
  /** The runtime's application, absent until activation. */
  app(): ChatApplication | undefined;
  stoppedWork: ReturnType<typeof createStoppedWorkStore>;
  bytes: ByteOwnership;
  tabContexts: TabContextStore;
};

export type StoppedChats = StoppedChatsContract & {
  /** This tab's existing retained record for the origin chat. */
  previousStoppedRecord(tabId: string, chatId: string): StoppedWorkRecord | undefined;
};

export function createStoppedChats(deps: StoppedChatsDeps): StoppedChats {
  const { projectId, stoppedWork, bytes, tabContexts } = deps;
  // The browser keeps every tab's draft privately, so one
  // tab's draft presence can neither renew nor abort another tab's stop.
  const stopDecision = createStopGuard({ draft: "retained" });
  // The stop transaction's still-queued count, readable by
  // every presenting connection's stop/ended projection.
  const stopCleared = new Map<string, number>();
  const stopClearedNext = new Map<string, number>();
  /** This tab's existing retained record for the origin chat. */
  function previousStoppedRecord(tabId: string, chatId: string): StoppedWorkRecord | undefined {
    const summary = stoppedWork.summaries(tabId).find(entry => entry.chatId === chatId);
    return summary === undefined ? undefined : stoppedWork.get(tabId, summary.recordId);
  }
  /** A tab that holds chips but typed no text still has work
   * to retain — an absent draft would take stopped-work's no-work deletion
   * path and strand the bytes. */
  function draftForRetention(tabId: string, chatId: string, draft: RetainedDraft): RetainedDraft {
    if (draft.kind === "present") return draft;
    const held = bytes.draftsOf({ kind: "draft", tabId, chatId }).length > 0;
    return held ? { kind: "present", text: "", revision: draft.revision } : draft;
  }
  /** A stopped chat's own draft bytes move to the tab's record. */
  function retainTabBytes(tabId: string, chatId: string, recordId: string): void {
    bytes.retainDrafts(tabId, chatId, recordId);
  }
  /** A reloading or offline tab gets no stopping event, so its draft is
   * retained here, before membership removal frees the chat's draft bytes. */
  function retainDetachedDrafts(chatId: string, agentName: string, transcript: StoppedWorkRecord["transcript"]): void {
    for (const context of tabContexts.detached()) {
      if (!context.seenChats.has(chatId) || previousStoppedRecord(context.token, chatId) !== undefined) continue;
      const text = context.viewContext.displayStore.draftOf(chatId);
      const revision = context.viewContext.displayStore.draftRevisionOf(chatId);
      const draft = draftForRetention(context.token, chatId, text === "" ? { kind: "absent", revision } : { kind: "present", text, revision });
      // Nothing unsent: the resumed tab keeps its plain ended surface.
      if (draft.kind === "absent") continue;
      const record = stoppedWork.retain({
        projectId,
        chatId,
        tabId: context.token,
        agentName,
        draft,
        transcript,
      });
      retainTabBytes(context.token, chatId, record.recordId);
      context.retainedStop.set(chatId, record.recordId);
    }
  }
  return {
    async stop(request: StopRequest): Promise<StopOutcome> {
      const app = deps.app();
      const entry = app?.registry.get(request.chatId);
      if (app === undefined || entry === undefined) return { kind: "unknown-chat" };
      const capture = captureOf(request.chatId, entry.chat, request.draft);
      // Revalidate the LIVE consequence set at both entry and confirmation —
      // a changed turn/process/request/queue renews the decision before any
      // destructive effect. A stale confirm has no pending decision: inert.
      const verdict = request.kind === "confirm" ? stopDecision.confirm(capture) : stopDecision.request(capture);
      switch (verdict.kind) {
        case "stale":
          return { kind: "stale" };
        case "closing":
          return { kind: "closing" };
        case "confirmation":
        case "duplicate":
        case "renewed":
          return { kind: "decision", status: verdict.kind, capture: verdict.capture };
        case "safe":
        case "confirmed":
          break;
      }
      stopDecision.beginClosing(request.chatId);
      // Retain BEFORE live retirement: every connected view of the project
      // retains its OWN draft + the shared transcript synchronously. The
      // owner's request draft is retained even if no view event ran.
      const transcript = entry.chat.snapshot();
      app.facts.notifyStop(request.chatId, transcript);
      retainDetachedDrafts(request.chatId, entry.agentName, transcript);
      // Only rows that never left the queue; the delivering
      // and v2 sent rows were shifted out, so they are never counted or cleared.
      const items = entry.chat.queuedProjection().items;
      const clearedQueued = waitingPromptIds(items).length;
      const clearedNext = nextPromptIds(items).length;
      stopCleared.set(request.chatId, clearedQueued);
      stopClearedNext.set(request.chatId, clearedNext);
      if (stoppedWork.summaries(request.tabId).every(summary => summary.chatId !== request.chatId)) {
        const record = stoppedWork.retain({
          projectId,
          chatId: request.chatId,
          tabId: request.tabId,
          agentName: entry.agentName,
          draft: draftForRetention(request.tabId, request.chatId, request.draft),
          transcript,
        });
        retainTabBytes(request.tabId, request.chatId, record.recordId);
      }
      try {
        await app.service.closeConversation(request.chatId);
        return { kind: "stopped", clearedQueued, ...(clearedNext > 0 ? { clearedNext } : {}) };
      } catch (error) {
        // Truthful failure: never claim a successful stop while process
        // ownership is still held (the registry/process tree keeps it).
        return { kind: "unconfirmed", reason: error instanceof Error ? error.message : String(error) };
      } finally {
        stopDecision.settle(request.chatId);
      }
    },
    cancelStop: chatId => stopDecision.cancel(chatId),
    async retireAgentChats(name: string, chatIds: readonly string[]): Promise<ChatRetirement> {
      const closed: string[] = [];
      const failed: Array<{ chatId: string; reason: string }> = [];
      const app = deps.app();
      if (app === undefined) return { closed, failed };
      // Sorted by chat id: the removed set is stable across plan/confirm.
      for (const chatId of [...chatIds].sort()) {
        const entry = app.registry.get(chatId);
        // Already retired by another connection — nothing left to stop.
        if (entry === undefined || entry.agentName !== name) continue;
        const transcript = entry.chat.snapshot();
        app.facts.notifyStop(chatId, transcript);
        retainDetachedDrafts(chatId, entry.agentName, transcript);
        try {
          await app.service.closeConversation(chatId);
          closed.push(chatId);
        } catch (error) {
          failed.push({ chatId, reason: error instanceof Error ? error.message : String(error) });
        }
      }
      return { closed, failed };
    },
    stoppedWork: tabId => stoppedWork.summaries(tabId),
    retainStopped: input => {
      const entry = deps.app()?.registry.get(input.chatId);
      if (entry === undefined) return undefined;
      const record = stoppedWork.retain({
        projectId,
        chatId: input.chatId,
        tabId: input.tabId,
        agentName: entry.agentName,
        draft: draftForRetention(input.tabId, input.chatId, input.draft),
        transcript: input.transcript,
      });
      retainTabBytes(input.tabId, input.chatId, record.recordId);
      return record;
    },
    stoppedRecord: (tabId, recordId) => stoppedWork.get(tabId, recordId),
    recoverStopped: request => {
      // A record that still holds retained bytes is never
      // recovered as text-only — the attachments would be bound to an
      // unreachable `:stopped` owner with no projection, no send and no
      // removal path. Refuse and keep the bytes until an explicit Discard.
      const retained = bytes.describeDrafts({
        kind: "retained",
        tabId: request.tabId,
        recordId: request.recordId,
      });
      if (retained.length > 0) return { kind: "bytes-unavailable", recordId: request.recordId };
      return stoppedWork.recover(
        request.tabId,
        request.recordId,
        request.destination,
        request.commit,
        request.resolution,
      );
    },
    discardStopped: (tabId, recordId) => {
      const outcome = stoppedWork.discard(tabId, recordId);
      // The explicit discard is the retained bytes' release point.
      if (outcome.kind === "discarded") bytes.releaseOwner({ kind: "retained", tabId, recordId });
      return outcome;
    },
    stopClearedCount: chatId => stopCleared.get(chatId) ?? 0,
    stopClearedNextCount: chatId => stopClearedNext.get(chatId) ?? 0,
    previousStoppedRecord,
  };
}
