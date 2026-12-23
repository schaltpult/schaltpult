// Only one client at a time may look for a server and start its own: two that
// both find none would start two servers on one state directory, and each
// server would save over the other's chats.

import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const START_LOCK_FILE = "tui-start.lock";
/** Longer than a server may take to start and to be stopped again. */
const STALE_MS = 60_000;

const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return codeOf(error) === "EPERM";
  }
}

/** The owner died, or the file is too old to belong to a start. */
function isStale(path: string): boolean {
  const pid = Number(readFileSync(path, "utf8").split(" ")[0]);
  // An empty file is one whose owner is about to write its number.
  return Date.now() - statSync(path).mtimeMs > STALE_MS || (Number.isInteger(pid) && pid > 0 && !alive(pid));
}

/** The function that gives the lock back, or undefined while another client has it. */
export function takeStartLock(stateDir: string): (() => void) | undefined {
  const path = join(stateDir, START_LOCK_FILE);
  const mine = `${process.pid} ${randomUUID()}`;
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  let fd: number;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (error) {
    if (codeOf(error) !== "EEXIST") throw error;
    try {
      // The next try takes it. A rename lets only one client remove the file.
      if (isStale(path)) {
        const old = `${path}.${randomUUID()}`;
        renameSync(path, old);
        unlinkSync(old);
      }
    } catch (failure) {
      if (codeOf(failure) !== "ENOENT") throw failure;
    }
    return undefined;
  }
  try { writeSync(fd, mine); } finally { closeSync(fd); }
  return () => {
    try {
      if (readFileSync(path, "utf8") === mine) unlinkSync(path);
    } catch { /* It is gone already. */ }
  };
}
