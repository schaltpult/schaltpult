// One macrotask turn: lets every already-queued promise callback and
// setImmediate-scheduled step run. Shared by the suites that drive an async
// fixture to quiescence; `tick` is the same function under the name some
// suites already use.

export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export const tick = settle;

/** One wall-clock wait (ms). */
export const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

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
