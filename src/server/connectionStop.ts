// The connection's stop/launch presentation state and wording: the draft view
// of one chat, the retained-stop frame, the stop consequences, the launch
// outcome record and the "holds no project state" predicate.

import type { StopCapture } from "../application/stopGuard.js";
import { backgroundRunningText } from "../presentation/backgroundText.js";
import type { RetainedDraft } from "../application/stoppedWork.js";
import type { ServerFrame } from "../wire/standaloneFrames.js";
import type { TabLaunch } from "./tabContext.js";
import type { ConnectionState } from "./connectionState.js";
import type { ProjectRuntime } from "./projectTypes.js";
import { isStopIdle } from "./stopFlowState.js";

type ConnectionStopCtx = {
  readonly conn: ConnectionState;
  consentPending(): unknown;
  pendingRuntime(): ProjectRuntime | undefined;
  send(message: ServerFrame): void;
};

export function createConnectionStop(ctx: ConnectionStopCtx) {
  const { conn, consentPending, pendingRuntime, send } = ctx;

  /** True while this connection presents nothing and holds no launch/consent. */
  function holdsNoProjectState(): boolean {
    return conn.view === "welcome"
      && conn.focusedChatId === ""
      && consentPending() === undefined
      && conn.context?.launch === undefined
      && conn.launchingChatId === undefined
      && isStopIdle(conn.stopFlow)
      // Retained work is recoverable through this project's runtime only.
      && conn.retainedStop.size === 0;
  }

  /** The tab's own per-chat draft for retention (contents never leave the host). */
  function draftOfChat(chatId: string): RetainedDraft {
    const text = conn.viewContext.displayStore.draftOf(chatId);
    const revision = conn.viewContext.displayStore.draftRevisionOf(chatId);
    return text === "" ? { kind: "absent", revision } : { kind: "present", text, revision };
  }

  /** Human-readable consequence lines — identities only, never text. */
  function stopConsequences(capture: StopCapture): string[] {
    const lines: string[] = [];
    if (capture.turn.kind === "present") {
      lines.push(capture.turn.phase === "cancelling" ? "a cancellation is still in progress" : "a turn is still running");
    }
    if (capture.requests.length > 0) lines.push(`${capture.requests.length} pending request(s)`);
    if (capture.queue.length > 0) lines.push(`${capture.queue.length} queued message(s)`);
    if (capture.queueNext.length > 0) lines.push(`${capture.queueNext.length} message(s) about to send`);
    const background = backgroundRunningText(capture.background.length);
    if (background !== undefined) lines.push(background);
    // The unsent-text line describes only the RECEIVING
    // connection's own draft; another tab's presence never appears here.
    if (draftOfChat(capture.chatId).kind === "present") lines.push("unsent text in this tab is retained privately");
    if (capture.lifecycle !== "ready") lines.push(`the agent is ${capture.lifecycle}`);
    return lines;
  }

  /** Owner-only retained-work response after a successful retirement. */
  function postStopped(chatId: string, clearedQueued?: number, clearedNext?: number): void {
    const runtime = pendingRuntime();
    const recordId = conn.retainedStop.get(chatId);
    const record = runtime !== undefined && recordId !== undefined ? runtime.stoppedChats.stoppedRecord(conn.context!.token, recordId) : undefined;
    // The truthful queue clearance and the chat's failed
    // work ride every stop surface, live or resumed.
    const cleared = clearedQueued ?? runtime?.stoppedChats.stopClearedCount(chatId) ?? 0;
    const next = clearedNext ?? runtime?.stoppedChats.stopClearedNextCount(chatId) ?? 0;
    const failedWork = runtime !== undefined && runtime.failedWorkRows(chatId).length > 0;
    if (record === undefined) {
      send({
        t: "stop/stopped",
        chatId,
        recordId: null,
        draft: { kind: "absent" },
        clearedQueued: cleared,
        ...(next > 0 ? { clearedNext: next } : {}),
        failedWork,
      });
      return;
    }
    send({
      t: "stop/stopped",
      chatId,
      recordId: record.recordId,
      draft: record.draft.kind === "present" ? { kind: "present" } : { kind: "absent" },
      clearedQueued: cleared,
      ...(next > 0 ? { clearedNext: next } : {}),
      failedWork,
    });
  }

  /** A launch outcome is consumed once. While this
   * closure still owns the context and is active, the promise presents in
   * place and the attempt is cleared; a disconnected closure records the
   * outcome for the resumed connection instead. */
  function recordLaunchOutcome(
    launch: TabLaunch,
    outcome: NonNullable<TabLaunch["outcome"]>,
  ): boolean {
    if (conn.context?.launch !== launch) return false;
    if (conn.lease === "active") {
      conn.context.launch = undefined;
      return false;
    }
    launch.outcome = outcome;
    return true;
  }

  return { holdsNoProjectState, draftOfChat, stopConsequences, postStopped, recordLaunchOutcome };
}
