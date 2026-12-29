// Shared browser-test waits: explicit conditions (locator auto-waiting,
// expect.poll, received frames) are preferred. These helpers exist for the
// event-driven cases that need a frame/task flush or a documented negative
// observation window instead of an ad-hoc sleep.
import { expect, type Page } from "@playwright/test";
import { createWaitForValue } from "../../support/waitFor.js";

/** Default quiescence window for an event-driven negative assertion that has no
 *  positive completion signal: one paint plus a handful of task turns, with
 *  margin for 4 workers. Prefer a real barrier (frame, marker, predicate). */
export const QUIESCENCE_MS = 300;

/** Wait `count` animation frames (default 2): layout/paint ran and any
 *  rAF-scheduled follow-up (e.g. the read-ack afterPaint hook) has flushed. */
export async function nextFrames(page: Page, count = 2): Promise<void> {
  await page.evaluate((frames) => new Promise<void>((resolve) => {
    let left = frames;
    const step = (): void => {
      left -= 1;
      if (left <= 0) resolve();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }), count);
}

/** Drain one page task turn: already-queued timers and microtasks run. */
export async function flushPageTasks(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

/** A documented window for a genuinely time-based negative assertion (the
 *  opposite change would have happened by now if it could). `what` names the
 *  assertion in the (discarded) wait; callers still state the failure message. */
export function settleWindow(page: Page, ms: number = QUIESCENCE_MS, what = "quiescence"): Promise<void> {
  void page;
  void what;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type SentFrame = { command?: string; [key: string]: unknown };

/** Poll a collected sent-frame array until a frame matches; names the wait on timeout. */
export function waitForSentCommand<T extends SentFrame>(
  frames: readonly T[],
  command: string | ((frame: T) => boolean),
  what?: string,
  timeoutMs = 15_000,
): Promise<T> {
  const predicate = typeof command === "string" ? (frame: T): boolean => frame.command === command : command;
  const label = what ?? (typeof command === "string" ? `sent command ${command}` : "sent frame");
  return createWaitForValue(25, timeoutMs)(() => frames.find(predicate), label);
}

/** Negative read-ack assertion: wait one shared quiescence window, then assert
 *  no ack frame was posted. The tolerance is defined here once. */
export async function expectNoAck(
  page: Page,
  acks: () => readonly unknown[],
  reason: string,
  windowMs: number = QUIESCENCE_MS,
): Promise<void> {
  await settleWindow(page, windowMs, reason);
  expect(acks(), reason).toEqual([]);
}
