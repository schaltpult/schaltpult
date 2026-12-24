// The refused-verdict answers of dispatch: the generic notices run first, then
// the command-keyed answer from one table. Each branch keeps the frame and
// effect it had in the dispatch block.

import type { ViewChannelDeps } from "./channelDeps.js";
import type { ConnectionState } from "./connectionState.js";
import type { AgentsSession } from "./agentsSession.js";
import type { CapturedSide } from "./handlers/filesCaptured.js";
import type { ConnectionAccess } from "./connectionAccess.js";
import type { HostMessage } from "../wire/protocol.js";
import type { PanelHostState } from "../wire/intentValidator.js";
import type { Log } from "../util/log.js";
import { AGENTS_STATUS_TEXT } from "./agentsCopy.js";
import { clearNewSession, newSessionChatIdOf } from "./confirmationState.js";
import { noticeFrame } from "../messages/noticeFrames.js";
import { raiseFailure } from "../messages/boundary.js";
import {
  filesRefusedFailure,
  raiseAttachmentRefused,
  raiseSubmissionAttachmentRefusal,
  submissionRefusalCode,
  raiseCapturedCopyOutcome,
  raiseCapturedRefused,
  capturedCopyFailedKey,
  capturedRefusedKey,
} from "../messages/refusalMessages.js";
import { deliveryStatusKey, raiseDeliveryNotAccepted } from "../messages/deliveryMessages.js";
import { validateRelPath } from "../files/filesPath.js";
import { openSessionOutcomeEffects } from "../sessionTree/openSession.js";
import { newSessionStaleNotice } from "../application/chatCommands.js";

export type RefusalAnswersCtx = {
  readonly conn: ConnectionState;
  readonly deps: Pick<ViewChannelDeps, "projects" | "catalogFor" | "messages">;
  readonly tabId: string;
  send(message: unknown): void;
  post(message: HostMessage): void;
  readonly agentsSession: AgentsSession;
  postAgents(force?: boolean): void;
  readonly log: Log;
  maybeChildTargetRefusedNotice(envelope: Record<string, unknown>, state: PanelHostState): void;
  maybeChildAnswerStaleNotice(envelope: Record<string, unknown>): void;
} & Pick<ConnectionAccess, "displayedChildIdFor" | "messageSinkOf" | "statusSinkFor">;

export function createRefusalAnswers(ctx: RefusalAnswersCtx) {
  const {
    conn, deps, tabId, send, post, agentsSession, postAgents, log,
    displayedChildIdFor, messageSinkOf, statusSinkFor,
    maybeChildTargetRefusedNotice, maybeChildAnswerStaleNotice,
  } = ctx;

  function capturedRefusal(
    projectId: string,
    chatId: string,
    toolCallId: string,
    side: CapturedSide,
    reason: "missing" | "truncated" | "unavailable" | "stale" | "child-scope-unavailable",
  ): void {
    // Reason codes only: never a body, captured path or agent-reported text.
    log.warn(`channel: captured body refused (${reason})`);
    const childId = displayedChildIdFor(chatId);
    post({
      t: "captured/refused",
      projectId,
      chatId,
      ...(childId !== undefined ? { childId } : {}),
      toolCallId,
      reason,
      ...(side.kind === "diff" ? { kind: "diff", diffIndex: side.diffIndex } : { kind: "raw", field: side.field }),
    });
    // The row keeps its retryable state; the bar carries the refusal sentence (4F).
    const sink = messageSinkOf(projectId);
    if (sink !== undefined) {
      raiseCapturedRefused(sink, { chatId, toolCallId, side, reason, targetTabId: tabId, ...(childId !== undefined ? { childId } : {}) });
    }
  }

  /** Review diff / Copy again: the side's previous refusal is no longer the news. */
  function capturedRetry(projectId: string, chatId: string, toolCallId: string, side: CapturedSide): void {
    const sink = messageSinkOf(projectId);
    if (sink === undefined) return;
    sink.clear(capturedRefusedKey(chatId, toolCallId, side, tabId));
    if (side.kind === "raw") sink.clear(capturedCopyFailedKey(chatId, toolCallId, side.field, tabId));
  }

  /** The armed copy control's verdict: the row state stays, a failure is one chat message. */
  function capturedCopyOutcome(
    projectId: string,
    chatId: string,
    toolCallId: string,
    field: "input" | "output",
    outcome: "copied" | "missing" | "no-adapter" | "failed",
  ): void {
    const sink = messageSinkOf(projectId);
    if (sink === undefined) return;
    if (outcome === "copied") {
      sink.clear(capturedCopyFailedKey(chatId, toolCallId, field, tabId));
      return;
    }
    const childId = displayedChildIdFor(chatId);
    raiseCapturedCopyOutcome(sink, {
      chatId,
      toolCallId,
      field,
      outcome,
      targetTabId: tabId,
      ...(childId !== undefined ? { childId } : {}),
    });
  }

  /** A refusal may echo only a lexically valid project-relative path. */
  function projectPathField(raw: unknown): { path?: string } {
    if (typeof raw !== "string") return {};
    return validateRelPath(raw).ok ? { path: raw } : {};
  }

  /** Answer a `chat/send` that can no longer be accepted, so the
   * acting composer leaves its pending state. Correlates by the client-minted
   * action id; an envelope without one has nothing to answer. */
  function refuseSend(envelope: Record<string, unknown>, reason: string): void {
    if (envelope.command !== "chat/send") return;
    const { chatId, actionId } = envelope;
    if (typeof chatId !== "string" || typeof actionId !== "string" || actionId.length === 0) return;
    post({ t: "submission-refused", chatId, actionId, reason });
    if (conn.focusedChatId !== chatId) return;
    const sink = statusSinkFor(conn.boundProjectId);
    if (sink === undefined) return;
    const key = deliveryStatusKey(tabId, chatId);
    sink.clear(key);
    // An attachment refusal keeps its own sentence; every other refusal is the generic one (4F).
    if (submissionRefusalCode(reason) !== undefined) {
      raiseSubmissionAttachmentRefusal(sink, { chatId, reason, targetTabId: tabId });
    } else {
      raiseDeliveryNotAccepted(sink, key, chatId, tabId);
    }
  }

  /** A refused URI paste still gets exactly one answer
   * so the composer never waits forever. Only a bounded chat id is echoed. */
  function refusePasteUri(envelope: Record<string, unknown>): void {
    if (envelope.command !== "chat/attach-paste-uri") return;
    const chatId = envelope.chatId;
    if (typeof chatId !== "string" || chatId.length === 0 || chatId.length > 128) return;
    post({ t: "attachment-refused", chatId, reason: "uri-only" });
    // An authorized connection is bound; a malformed first envelope still names a
    // real project, so the refusal is visible there too (never a silent frame).
    const claimed = typeof envelope.projectId === "string" && deps.projects.get(envelope.projectId) !== undefined
      ? envelope.projectId
      : undefined;
    const sink = statusSinkFor(claimed ?? conn.boundProjectId);
    if (sink !== undefined) raiseAttachmentRefused(sink, { chatId, reason: "uri-only", targetTabId: tabId });
  }

  function answerFilesRefused(envelope: Record<string, unknown>, request: "read" | "list"): void {
    const projectId = typeof envelope.projectId === "string" ? envelope.projectId : "";
    const path = projectPathField(envelope.path).path;
    send({
      t: "files/refused",
      projectId,
      request,
      ...(path === undefined ? {} : { path }),
      reason: "malformed",
    });
    // The drawer keeps its state; the project message says what happened (4F).
    const center = projectId !== "" && deps.projects.get(projectId) !== undefined
      ? deps.messages?.forProject(projectId)
      : undefined;
    if (center !== undefined) {
      raiseFailure(center, filesRefusedFailure(tabId, projectId, request, path, "malformed"), { kind: "project", projectId }, { targetTabId: tabId });
    }
  }

  function answerCapturedRefused(envelope: Record<string, unknown>): void {
    const projectId = typeof envelope.projectId === "string" ? envelope.projectId : "";
    const chatId = typeof envelope.chatId === "string" ? envelope.chatId : "";
    const toolCallId = typeof envelope.toolCallId === "string" ? envelope.toolCallId : "";
    const side: CapturedSide = "diffIndex" in envelope && Number.isInteger(envelope.diffIndex)
      ? { kind: "diff", diffIndex: envelope.diffIndex as number }
      : { kind: "raw", field: envelope.field === "output" ? "output" : "input" };
    // A child claim that the authority refused can only
    // be a claim for a scope this connection does not display — stale.
    const childClaim = envelope.childId !== undefined;
    capturedRefusal(projectId, chatId, toolCallId, side, childClaim ? "stale" : "unavailable");
  }

  function answerCapturedCopyResult(envelope: Record<string, unknown>): void {
    const projectId = typeof envelope.projectId === "string" ? envelope.projectId : "";
    const chatId = typeof envelope.chatId === "string" ? envelope.chatId : "";
    const known = deps.projects.get(projectId)?.application()?.registry.get(chatId) !== undefined;
    if (known) {
      const childId = displayedChildIdFor(chatId);
      const field = envelope.field === "output" ? "output" as const : "input" as const;
      post({
        t: "captured/copy-outcome",
        chatId,
        ...(childId !== undefined ? { childId } : {}),
        toolCallId: typeof envelope.toolCallId === "string" ? envelope.toolCallId : "",
        field,
        outcome: "failed",
      });
      capturedCopyOutcome(projectId, chatId, typeof envelope.toolCallId === "string" ? envelope.toolCallId : "", field, "failed");
    }
  }

  const ANSWERS: Record<string, (envelope: Record<string, unknown>, reason: string) => void> = {
    "overview/activate": (_envelope, reason) => {
      // Activating a chat id this start does not own is
      // answered once, so a stale selection click terminates truthfully.
      if (/unknown chat|not an open chat/.test(reason)) {
        send(noticeFrame("chat.previous-not-live"));
      }
    },
    "agents/open-session": (envelope) => {
      // An open the authority chain refused is still
      // answered — the row status when its agent is listed, always one
      // notice, and a fresh snapshot. Never a silent click.
      const agentName = typeof envelope.agentName === "string" && envelope.agentName.length <= 256
        ? envelope.agentName
        : undefined;
      // The live catalog decides the sentence: a row whose agent left the
      // catalog is "no longer configured", a still-listed agent's row is stale.
      const listed = agentName !== undefined
        && deps.catalogFor(conn.boundProjectId).some(candidate => candidate.name === agentName);
      const effects = openSessionOutcomeEffects({ kind: "refusal", reason: listed ? "stale" : "unknown-agent" });
      const text = effects.rowStatus === undefined ? undefined : AGENTS_STATUS_TEXT[effects.rowStatus];
      if (agentName !== undefined && text !== undefined) agentsSession.noteStatus(agentName, text);
      if (effects.noticeKey !== undefined) send({ ...noticeFrame(effects.noticeKey), tone: "error" });
    },
    "chat/cancel-load": () => {
      // A refused cancel-load is answered with a snapshot; nothing is
      // mutated and no other tab's overlay is touched.
      postAgents(true);
    },
    "tab/clone": () => {
      // A clone refusal is an explicit frame on this
      // connection. No binding, no context and no effect on any source.
      send({ t: "tab/clone-refused", reason: "foreign" });
    },
    "tab/duplicate": () => {
      // A refused duplicate is answered too, so the source tab never
      // stays busy with an orphaned blank tab waiting for a ticket.
      send({ t: "tab/clone-result", outcome: "failed" });
    },
    "recovery/new-session-confirm": (envelope) => {
      // A new-session confirmation the host no longer holds
      // is stale — answer the click once instead of dropping it silently.
      const chatId = envelope.chatId;
      if (typeof chatId === "string" && newSessionChatIdOf(conn.recoveryConfirmations) !== chatId) {
        conn.recoveryConfirmations = clearNewSession(conn.recoveryConfirmations);
        send(newSessionStaleNotice(chatId));
      }
    },
    "files/read": envelope => {
      // A refused files command must still answer, or the client's
      // "Loading…" state never resolves. The frame carries the request kind
      // and a stable reason code only.
      answerFilesRefused(envelope, "read");
    },
    "files/list": envelope => answerFilesRefused(envelope, "list"),
    "captured/body": envelope => {
      // A refused captured command must still answer with a stable
      // code — never body text, a captured path or the client's envelope.
      answerCapturedRefused(envelope);
    },
    "captured/resolve": envelope => answerCapturedRefused(envelope),
    "captured/copy": envelope => answerCapturedRefused(envelope),
    "captured/copy-result": (envelope) => {
      // A malformed copy verdict must still terminate the armed
      // row, or it stays at `Copy…` forever. The chat is rechecked here because
      // the authority refusal gives no reason; a chat this connection cannot
      // present has no row to terminate, so it gets no frame.
      answerCapturedCopyResult(envelope);
    },
  };

  /** The generic four notices run first, then the command-keyed answer. */
  function answerRefusal(envelope: Record<string, unknown>, reason: string, hostView: PanelHostState): void {
    // A child-named or child-view-shaped refusal
    // shows the one host sentence in the row-local notice sink.
    maybeChildTargetRefusedNotice(envelope, hostView);
    // A refused child answer for an already-gone request is
    // answered once with the stale-action sentence.
    maybeChildAnswerStaleNotice(envelope);
    // The shared composer is read-only until the host answers its
    // chat/send, so an authority refusal must be answered too.
    refuseSend(envelope, reason);
    refusePasteUri(envelope);
    const command = envelope.command;
    if (typeof command !== "string") return;
    const answer = ANSWERS[command];
    if (answer !== undefined) {
      answer(envelope, reason);
      return;
    }
    // A refused agents command is still answered —
    // a fresh snapshot plus (when the envelope names a bounded agent) the
    // one-shot stale status. Never a silent drop.
    if (command.startsWith("agents/")) agentsSession.refused(command, envelope);
  }

  return { answerRefusal, capturedRefusal, capturedRetry, capturedCopyOutcome, projectPathField, refuseSend, refusePasteUri };
}
