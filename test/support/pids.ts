// Process pid probes shared by the real-server suites.

import { delay } from "./ticks.js";

/** `kill(pid, 0)` probe: true while the process exists and is signalable. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Poll until `alive(pid)` is false or the timeout expires. */
export async function waitGone(pid: number, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (!alive(pid)) return;
    await delay(25);
  }
  throw new Error(`pid ${pid} is still alive`);
}
