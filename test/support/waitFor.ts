// Predicate polls shared by the suites that wait on host state. The copies
// differed only in their poll interval and predicate shape, so the interval is
// a parameter and each shape has one implementation:
//   waitFor        — boolean predicate, one turn at a time
//   waitForAsync   — boolean (sync or promised) predicate, wall-clock window
//   waitForValue   — probe returning a value or undefined; resolves with it
//   waitUntil      — truthy predicate (a boolean or a value), boolean result

export type WaitForOptions = { intervalMs?: number; timeoutMs?: number };

type PollSettings = { intervalMs: number; timeoutMs: number };

/** Timer used between polls; injectable for suites that fake globals. */
export type PollSleep = (ms: number) => Promise<void>;

const timerSleep: PollSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pollSettings(pollMs: number, defaultTimeoutMs: number, timeout: number | WaitForOptions | undefined): PollSettings {
  if (typeof timeout === "number") return { intervalMs: pollMs, timeoutMs: timeout };
  return {
    intervalMs: timeout?.intervalMs ?? pollMs,
    timeoutMs: timeout?.timeoutMs ?? defaultTimeoutMs,
  };
}

const waitLabel = (what: string | (() => string) | undefined): string =>
  what === undefined ? "condition" : typeof what === "function" ? what() : what;

export type WaitFor = (
  predicate: () => boolean,
  what?: string | (() => string),
  timeout?: number | WaitForOptions,
) => Promise<void>;

/** Polls `predicate` every `pollMs`; rejects once `timeoutMs` (default 3000) has passed. */
export function createWaitFor(pollMs: number, defaultTimeoutMs = 3000, sleep: PollSleep = timerSleep): WaitFor {
  return async (predicate, what, timeout) => {
    const { intervalMs, timeoutMs } = pollSettings(pollMs, defaultTimeoutMs, timeout);
    const started = Date.now();
    while (!predicate()) {
      if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${waitLabel(what)}`);
      await sleep(intervalMs);
    }
  };
}

export const waitFor: WaitFor = createWaitFor(10);

export type WaitForAsync = (
  predicate: () => boolean | Promise<boolean>,
  what?: string | (() => string),
  timeout?: number | WaitForOptions,
) => Promise<void>;

/** Polls a boolean predicate that may read an async source (a screen, a file,
 *  a process); rejects once the wall-clock window (default 3000 ms) expires. */
export function createWaitForAsync(pollMs: number, defaultTimeoutMs = 3000): WaitForAsync {
  return async (predicate, what, timeout) => {
    const { intervalMs, timeoutMs } = pollSettings(pollMs, defaultTimeoutMs, timeout);
    const started = Date.now();
    for (;;) {
      if (await predicate()) return;
      if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${waitLabel(what)}`);
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  };
}

export const waitForAsync: WaitForAsync = createWaitForAsync(25);

export type WaitForValue = <T>(
  probe: () => T | undefined,
  what?: string | (() => string),
  timeout?: number | WaitForOptions,
) => Promise<T>;

/** Polls `probe` until it returns a value other than undefined, then resolves
 *  with that value. Defaults match the panel-host harness: 0 ms poll, 1000 ms
 *  window. */
export function createWaitForValue(pollMs: number, defaultTimeoutMs = 1000): WaitForValue {
  const poll = async <T>(
    probe: () => T | undefined,
    what?: string | (() => string),
    timeout?: number | WaitForOptions,
  ): Promise<T> => {
    const { intervalMs, timeoutMs } = pollSettings(pollMs, defaultTimeoutMs, timeout);
    const started = Date.now();
    for (;;) {
      const value = probe();
      if (value !== undefined) return value;
      if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${waitLabel(what)}`);
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  };
  return poll;
}

export const waitForValue: WaitForValue = createWaitForValue(0, 1000);

export type WaitUntil = (
  predicate: () => unknown,
  what?: string | (() => string),
  timeout?: number | WaitForOptions,
) => Promise<void>;

/** Truthy variant of `waitFor`: a bare boolean is honoured (unlike a value
 *  probe, where `false` would count as a value). */
export function createWaitUntil(pollMs: number, defaultTimeoutMs = 3000): WaitUntil {
  return async (predicate, what, timeout) => {
    const { intervalMs, timeoutMs } = pollSettings(pollMs, defaultTimeoutMs, timeout);
    const started = Date.now();
    while (!predicate()) {
      if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${waitLabel(what)}`);
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  };
}

export const waitUntil: WaitUntil = createWaitUntil(0, 1000);
