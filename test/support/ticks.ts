// One macrotask turn: lets every already-queued promise callback and
// setImmediate-scheduled step run. Shared by the suites that drive an async
// fixture to quiescence; `tick` is the same function under the name some
// suites already use.

export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export const tick = settle;

/** Two macrotask turns in a row: a queued follow-up task has started and settled. */
export const settleTwice = async (): Promise<void> => {
  await settle();
  await settle();
};

/** Flush microtasks only (no macrotask): the renderer's microtask-scheduled
 *  burst compensation. Distinct from `settle`, which yields a whole turn. */
export const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

/** Flush `count` macrotask turns in a row (default 8: the server suites' "let
 *  the host settle" budget). A negative assertion still states its own count. */
export async function settleTicks(count = 8): Promise<void> {
  for (let i = 0; i < count; i += 1) await settle();
}

/** Two timer turns (setTimeout 0 twice): lets a timer-queued host step and
 *  its follow-up task run. */
export const flushTurns = async (): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

/** One wall-clock wait (ms). */
export const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** A deliberate negative observation window for a real child process or
 *  external transition, where no request/response barrier exists: waits `ms` so
 *  the opposite change would have happened, then the caller asserts it did not.
 *  Prefer a socket `sync` barrier whenever there is a connection. */
export const observationWindow = (ms: number, _what: string): Promise<void> => delay(ms);

/** Settle turn by turn until `ready()` holds; fails with the named condition
 * when the tick budget runs out. */
export async function until(ready: () => boolean, what = "condition", maxTicks = 600): Promise<void> {
  for (let i = 0; i < maxTicks && !ready(); i += 1) await settle();
  if (!ready()) throw new Error(`timed out waiting for ${what}`);
}

/** Wall-clock wait for conditions that depend on a real child process,
 * socket or file: a tick budget is microseconds of spinning, so CPU load on
 * the other test workers would exhaust it before the child answers. */
export async function untilTime(ready: () => boolean, ms: number, what = "condition"): Promise<void> {
  const deadline = Date.now() + ms;
  while (!ready() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  if (!ready()) throw new Error(`timed out after ${ms}ms waiting for ${what}`);
}

/** Resolves with `promise`, or rejects after `ms` with the named timeout. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, what = "operation"): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms waiting for ${what}`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
