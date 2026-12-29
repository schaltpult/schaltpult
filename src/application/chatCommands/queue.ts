// Queue, prompts and session options: the host-neutral command bodies for
// chat/queue-*, chat/prompts, chat/option-select and teardown queue clearing.

import type { ChatAggregate } from "../../chat/chatTypes.js";
import type { PromptHistory } from "../../chat/promptHistory.js";
import { nextPromptIds, queuedPromptIds, waitingPromptIds } from "../../chat/promptQueue.js";
import { closeQueuePlan, queueClosedNoticeText } from "../../chat/queueClosePolicy.js";
import type { FieldFailure } from "../../messages/optionFailures.js";
import { optionFailure } from "../../messages/optionFailures.js";
import { optionNameFor } from "../../presentation/sessionOptionName.js";
import type { AutoContinue, HostMessage } from "../../wire/protocol.js";

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

type QueueRemoveOutcome =
  | { acted: true }
  /** `unknown-id`: the aggregate refused the remove (not a queued or delivering row). */
  | { acted: false; reason: "unknown-id" };

/** `chat/queue-remove`: a waiting row is removed, a delivering row asks the agent to cancel it.
 * `removeQueued` already refuses an id that is not in the queue; the host logs `acted: false`. */
export function removeQueuedPrompt(chat: Pick<ChatAggregate, "removeQueued">, id: string): QueueRemoveOutcome {
  return chat.removeQueued(id) ? { acted: true } : { acted: false, reason: "unknown-id" };
}

type QueueShowOutcome =
  | { present: true; text: string }
  | { present: false };

/** `chat/queue-show`: read the full text of one queued/handoff row. Unknown or
 * forged ids are absent, never an error surface. */
export function readQueuedPromptText(
  chat: Pick<ChatAggregate, "queuedPromptText">,
  id: string,
): QueueShowOutcome {
  const result = chat.queuedPromptText(id);
  return result.found ? { present: true, text: result.text } : { present: false };
}

/** `chat/prompts`: what was sent earlier in this project, with the chat's title. */
export function earlierPromptsFrame(
  chatId: string,
  prompts: Pick<PromptHistory, "list" | "enabled">,
  titleOf: (agentName: string, cwd: string, sessionId: string) => string | undefined,
): Extract<HostMessage, { t: "chat-prompts" }> {
  return {
    t: "chat-prompts", chatId, saving: prompts.enabled(),
    prompts: prompts.list().map(({ text, at, agentName, cwd, sessionId }) => {
      const title = titleOf(agentName, cwd, sessionId);
      return { text, at, ...(title === undefined ? {} : { title }) };
    }),
  };
}

type QueueClearOutcome = { acted: true } | { acted: false; reason: "none-queued" };

type SelectSessionOptionResult = { ok: false; failure: FieldFailure } | undefined;

/** `chat/option-select`: clear the old failure, name the option, set it, and
 * answer a rejection on the acting connection. Host differences stay explicit
 * callbacks (the message-center clear and the frame channel). */
export async function selectSessionOption(
  chat: Pick<ChatAggregate, "sessionOptions" | "setOption">,
  request: { chatId: string; configId: string; value: string; tabId?: string },
  host: {
    clearFailure?(): void;
    post(frame: HostMessage): void;
  },
): Promise<SelectSessionOptionResult> {
  host.clearFailure?.();
  const optionName = optionNameFor(chat.sessionOptions(), request.configId);
  const result = await chat.setOption(request.configId, request.value);
  if (!result.ok) {
    host.post({ t: "option-error", chatId: request.chatId, optionName, reason: result.reason });
    return {
      ok: false as const,
      failure: optionFailure(request.chatId, request.configId, optionName, result.reason, request.tabId),
    };
  }
  return undefined;
}

type QueueResumeOutcome = { acted: true } | { acted: false; reason: "not-paused" };

/** `chat/queue-clear`: Clear all clears only still-queued rows (`state === undefined`);
 * Discard (`includeNext: true`) also clears next rows. The delivering/sent row left
 * the queue at shift(), so an empty clear never fires the queue notify. */
export function clearQueuedPrompts(
  chat: Pick<ChatAggregate, "clearQueued" | "queuedProjection">,
  includeNext = false,
): QueueClearOutcome {
  const items = chat.queuedProjection().items;
  const stillQueued = queuedPromptIds(items).length;
  const stillNext = includeNext ? nextPromptIds(items).length : 0;
  if (stillQueued === 0 && stillNext === 0) return { acted: false, reason: "none-queued" };
  chat.clearQueued(includeNext);
  return { acted: true };
}

/** `chat/queue-resume`: Send queued clears a Stop pause; not paused is a no-op. */
export function resumeQueuedPrompts(chat: Pick<ChatAggregate, "resumeQueue">): QueueResumeOutcome {
  return chat.resumeQueue() ? { acted: true } : { acted: false, reason: "not-paused" };
}

type ScheduledEditOutcome = { acted: true } | { acted: false; reason: "unknown-id" };

/** `chat/queue-update`: a new text or time for a scheduled message. */
export function updateScheduledPrompt(
  chat: Pick<ChatAggregate, "updateScheduled">,
  { id, text, sendAt }: { id: string; text?: string; sendAt?: number },
): ScheduledEditOutcome {
  const change = { ...(text !== undefined ? { text } : {}), ...(sendAt !== undefined ? { sendAt } : {}) };
  return chat.updateScheduled(id, change) ? { acted: true } : { acted: false, reason: "unknown-id" };
}

/** `chat/queue-send`: send a scheduled or queued message now. */
export function sendWaitingPrompt(chat: Pick<ChatAggregate, "sendWaiting">, id: string): ScheduledEditOutcome {
  return chat.sendWaiting(id) ? { acted: true } : { acted: false, reason: "unknown-id" };
}

/** `chat/limit-continue` and `chat/limit-dismiss`: answer the offer to go on
 * after a usage limit. */
export function answerUsageLimit(
  chat: Pick<ChatAggregate, "continueAfterLimit" | "dismissLimit">,
  intent: { command: "chat/limit-continue"; sendAt?: number } | { command: "chat/limit-dismiss" },
): { acted: boolean } {
  return { acted: intent.command === "chat/limit-dismiss" ? chat.dismissLimit() : chat.continueAfterLimit(intent.sendAt) };
}

/** `chat/limit-auto`: go on after a usage limit without being asked. */
export function setChatAutoContinue(chat: Pick<ChatAggregate, "setAutoContinue">, mode: "off" | AutoContinue): void {
  chat.setAutoContinue(mode === "off" ? undefined : mode);
}

/** Teardown of a chat (close, stop): queued and next rows die with the chat, visibly.
 * The notice rows are appended BEFORE the clear so they are posted while the view still
 * shows the chat; an empty queue stays silent. Returns the counts it cleared. */
export function clearQueueForTeardown(
  chat: Pick<ChatAggregate, "appendNotice" | "clearQueued" | "queuedProjection">,
): { cleared: number; clearedNext: number } {
  const items = chat.queuedProjection().items;
  const queued = queuedPromptIds(items).length;
  const cleared = waitingPromptIds(items).length; // scheduled rows go with the chat itself
  const clearedNext = nextPromptIds(items).length;
  const plan = closeQueuePlan({ queued, scheduled: cleared - queued, next: clearedNext });
  if (plan.cleared === 0 && plan.clearedNext === 0) return { cleared: plan.cleared, clearedNext: plan.clearedNext };
  for (const notice of plan.notices) chat.appendNotice(queueClosedNoticeText(notice));
  chat.clearQueued(true);
  return { cleared: plan.cleared, clearedNext: plan.clearedNext };
}
