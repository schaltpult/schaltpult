// Process pid probes shared by the real-server suites.

import { readFileSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import { delay } from "./ticks.js";

/** A failed `kill(pid, 0)` still proves the process exists when it is EPERM. */
export function killProbeAlive(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "EPERM";
}

/** `kill(pid, 0)` probe: true while the process exists (EPERM included). */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return killProbeAlive(error);
  }
}

/** `kill(-pid, 0)` probe: true while the process group exists. */
export function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Like `alive`, but a Linux zombie (exited, not yet reaped) is not running. */
export function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0] !== "Z";
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH" || (error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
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

/** Best-effort SIGKILL of a detached child's process group; ESRCH is already gone. */
export function killGroup(child: Pick<ChildProcess, "pid">): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

/** Live (unkilled) ChildProcess handles in this process (leak backstop). */
export function liveChildProcessCount(): number {
  const handles = (process as unknown as {
    _getActiveHandles?(): unknown[];
  })._getActiveHandles?.() ?? [];
  return handles.filter(
    (h) =>
      (h as { constructor?: { name?: string } })?.constructor?.name === "ChildProcess" &&
      (h as { killed?: boolean })?.killed === false,
  ).length;
}
