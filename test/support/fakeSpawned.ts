// The SpawnedAgent double the chat-aggregate suites share: records kill calls,
// never exits on its own, and lets a test fire stderr lines and crashes.
import type { ChildProcess } from "node:child_process";
import type { CrashInfo, SpawnedAgent } from "../../src/connection/spawnTypes.js";

/** Fake SpawnedAgent: records kill calls, lets tests fire stderr/crash. */
export function fakeSpawned() {
  const stderrCbs: Array<(line: string) => void> = [];
  const crashCbs: Array<(info: CrashInfo) => void> = [];
  const spawned = {
    child: {} as ChildProcess,
    mechanism: "posix" as const,
    exited: new Promise<never>(() => {}), // never exits on its own
    killCount: 0,
    async kill() {
      this.killCount++;
    },
    // Required force signature ahead of the public contract (28-05); force
    // shares the double's termination result.
    forceKill() {
      this.killCount++;
    },
    onStderrLine(cb: (line: string) => void) {
      stderrCbs.push(cb);
    },
    onCrash(cb: (info: CrashInfo) => void) {
      crashCbs.push(cb);
    },
    emitStderr(line: string) {
      for (const cb of stderrCbs) cb(line);
    },
    emitCrash(info: CrashInfo) {
      for (const cb of crashCbs) cb(info);
    },
  } satisfies SpawnedAgent & {
    forceKill(): void;
    killCount: number;
    emitStderr(l: string): void;
    emitCrash(i: CrashInfo): void;
  };
  return spawned;
}
