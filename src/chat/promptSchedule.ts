// Messages that wait for a time of their own, and the offer to go on after a
// usage limit: taking it makes such a message.

import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import { continueTime } from "../presentation/usageLimit.js";
import type { ReachedLimit } from "../util/errors.js";
import type { AutoContinue, UsageLimitView } from "../wire/protocol.js";
import { chatNow } from "./chatDebug.js";
import type { ChatAggregateDeps } from "./chatTypes.js";
import type { createPromptQueue, QueuedPromptItem } from "./promptQueue.js";
import type { Submission } from "./submission.js";

/** A scheduled message this much past its time is held instead of sent: the
 * computer slept, or the chat was not ready. */
const SCHEDULE_LATE_MS = 15 * 60_000;
/** "Short limits only": the limit resets within this time. */
const SHORT_LIMIT_MS = 24 * 60 * 60_000;
/** The agent ran into a limit this often in a row: ask again, so that a chat
 * nobody watches does not go on for ever. */
const MAX_LIMITS_IN_A_ROW = 3;
/** The longest wait between two looks at the clock. A timer does not run while
 * the computer sleeps, and the clock can be changed. */
const SCHEDULE_CHECK_MS = 30_000;

export type PromptScheduleCtx = {
  readonly chatId: string;
  readonly deps: Pick<ChatAggregateDeps, "wakeAfter" | "now" | "log">;
  readonly queue: Pick<
    ReturnType<typeof createPromptQueue>,
    "schedule" | "scheduledItems" | "updateScheduled" | "holdLate" | "takeScheduled" | "pause" | "noteNothing"
  >;
  isDisposed(): boolean;
  /** The chat is ready to take a message. */
  sendable(): boolean;
  limitName(limit: ReachedLimit): string | undefined;
  /** The rows or the offer changed. */
  changed(): void;
  /** The time of this row has come; it is out of the schedule. */
  dueRow(item: QueuedPromptItem): void;
};

export type PromptSchedule = {
  add(submission: Submission, sendAt: number): void;
  updateScheduled(id: string, change: { text?: string; sendAt?: number }): boolean;
  /** The scheduled rows changed: set the clock for the next one. */
  arm(): void;
  /** The chat closes. */
  stop(): void;
  limit(): UsageLimitView | undefined;
  noteUsageLimit(limit: ReachedLimit, message: Submission): void;
  autoContinue(): AutoContinue | undefined;
  setAutoContinue(mode: AutoContinue | undefined): void;
  noteTurnDone(): void;
  continueAfterLimit(sendAt?: number): boolean;
  dismissLimit(): boolean;
};

export function createPromptSchedule(ctx: PromptScheduleCtx): PromptSchedule {
  const { queue } = ctx;
  /** The offer to go on after a usage limit, until it is taken, dismissed or
   * overtaken by another message. */
  let limit: { view: UsageLimitView; text: string; attachments: readonly AttachmentDraft[] } | undefined;
  let auto: AutoContinue | undefined;
  let limitsInARow = 0;

  let cancelWake: (() => void) | undefined;
  function wakeAfter(ms: number, run: () => void): () => void {
    if (ctx.deps.wakeAfter !== undefined) return ctx.deps.wakeAfter(ms, run);
    const timer = setTimeout(run, ms);
    timer.unref?.();
    return () => clearTimeout(timer);
  }
  function stop(): void {
    cancelWake?.();
    cancelWake = undefined;
  }
  /** Look at the clock: send what is due, hold what is too late, sleep until the next. */
  function checkSchedule(): void {
    stop();
    if (ctx.isDisposed()) return;
    const now = chatNow(ctx.deps);
    const sendable = ctx.sendable();
    for (const item of queue.scheduledItems()) {
      if (item.held !== undefined || item.sendAt! > now) continue;
      if (now - item.sendAt! > SCHEDULE_LATE_MS) {
        queue.holdLate(item.id);
        ctx.changed();
      } else if (sendable) {
        ctx.dueRow(queue.takeScheduled(item.id)!);
      }
    }
    arm();
  }
  function arm(): void {
    stop();
    if (ctx.isDisposed()) return;
    const next = queue.scheduledItems().find((item) => item.held === undefined);
    if (next === undefined) return;
    const left = next.sendAt! - chatNow(ctx.deps);
    // An overdue row waits for a ready chat; look again soon.
    cancelWake = wakeAfter(left <= 0 ? 1_000 : Math.min(left, SCHEDULE_CHECK_MS), checkSchedule);
  }
  function add(submission: Submission, sendAt: number): void {
    queue.schedule(submission, sendAt);
    ctx.changed();
    arm();
  }
  function updateScheduled(id: string, change: { text?: string; sendAt?: number }): boolean {
    const item = queue.updateScheduled(id, change);
    if (item === undefined) return false;
    if (change.text !== undefined) item.owner?.edited?.(item.text);
    ctx.changed();
    arm();
    return true;
  }
  /** May this chat go on after the limit without asking? Never without a reset time. */
  function goesOnByItself(): boolean {
    const resetsAt = limit?.view.resetsAt;
    if (auto === undefined || resetsAt === undefined || limitsInARow >= MAX_LIMITS_IN_A_ROW) return false;
    return auto === "any" || resetsAt - chatNow(ctx.deps) <= SHORT_LIMIT_MS;
  }
  function noteUsageLimit(reached: ReachedLimit, message: Submission): void {
    const { resetsAt } = reached;
    const name = ctx.limitName(reached);
    limitsInARow++;
    limit = {
      view: {
        ...(name === undefined ? {} : { name }),
        ...(resetsAt === undefined ? {} : { resetsAt, continueAt: continueTime(resetsAt, chatNow(ctx.deps), ctx.chatId) }),
      },
      text: message.text,
      attachments: message.attachments ?? [],
    };
    // Every queued message would run into the same limit.
    if (!queue.pause()) queue.noteNothing();
    if (goesOnByItself()) {
      ctx.deps.log.info(`[chat=${ctx.chatId}] usage limit: the chat goes on by itself`);
      continueAfterLimit();
    } else ctx.changed();
  }
  function setAutoContinue(mode: AutoContinue | undefined): void {
    auto = mode;
    limitsInARow = 0;
    if (goesOnByItself()) return void continueAfterLimit();
    queue.noteNothing();
    ctx.changed();
  }
  function continueAfterLimit(sendAt?: number): boolean {
    // An offer taken long after the reset goes out at once; its own time would be too late.
    const at = sendAt ?? (limit?.view.continueAt === undefined ? undefined : Math.max(limit.view.continueAt, chatNow(ctx.deps)));
    if (limit === undefined || at === undefined) return false;
    const { text, attachments } = limit;
    limit = undefined;
    queue.schedule({ text, attachments }, at, true);
    ctx.changed();
    arm();
    return true;
  }
  function dismissLimit(): boolean {
    if (limit === undefined) return false;
    limit = undefined;
    queue.noteNothing();
    ctx.changed();
    return true;
  }
  return { add, updateScheduled, arm, stop, limit: () => limit?.view, noteUsageLimit, continueAfterLimit, dismissLimit,
    autoContinue: () => auto, setAutoContinue, noteTurnDone: () => { limitsInARow = 0; } };
}
