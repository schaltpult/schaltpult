// The SpawnedAgent double the chat-aggregate suites share: records kill calls,
// never exits on its own, and lets a test fire stderr lines and crashes.
import type { ChildProcess } from "node:child_process";
import type { CrashInfo, ExitInfo, SpawnedAgent } from "../../src/connection/spawnTypes.js";

export type FakeSpawnedOptions = {
  /** The child-process handle the transport reads; default an empty object. */
  child?: ChildProcess;
  /** Called once when the process retires (kill work settled or forceKill). */
  onRetired?: () => void;
  /** Called when `kill()` is counted. */
  onKill?: () => void;
  /** Called when `forceKill()` is counted. */
  onForceKill?: () => void;
  /** The work `kill()` awaits; defaults to resolving at once. */
  kill?: () => Promise<void> | void;
  /** Repeated `kill()` calls share one completion and count once. */
  idempotentKill?: boolean;
  /** Resolve `exited` with code 0 when the process is killed or force-killed. */
  exitOnKill?: boolean;
};

/** Fake SpawnedAgent: records kill calls, lets tests fire stderr/crash. */
export function fakeSpawned(options: FakeSpawnedOptions = {}) {
  const stderrCbs: Array<(line: string) => void> = [];
  const crashCbs: Array<(info: CrashInfo) => void> = [];
  let resolveExited: ((info: ExitInfo) => void) | undefined;
  const exited: Promise<ExitInfo> = options.exitOnKill === true
    ? new Promise<ExitInfo>((resolve) => { resolveExited = resolve; })
    : new Promise<never>(() => {}); // never exits on its own
  let retired = false;
  let killCompletion: Promise<void> | undefined;
  const retire = (): void => {
    if (retired) return;
    retired = true;
    resolveExited?.({ code: 0, signal: null });
    options.onRetired?.();
  };
  return {
    child: options.child ?? ({} as ChildProcess),
    mechanism: "posix" as const,
    exited,
    killCount: 0,
    kill(this: { killCount: number }): Promise<void> {
      if (options.idempotentKill === true) {
        if (killCompletion !== undefined) return killCompletion;
        this.killCount++;
        options.onKill?.();
        killCompletion = Promise.resolve(options.kill?.());
        void killCompletion.then(retire, retire);
        return killCompletion;
      }
      this.killCount++;
      options.onKill?.();
      const work = options.kill?.();
      if (work === undefined) {
        retire();
        return Promise.resolve();
      }
      return Promise.resolve(work).then(retire, (error) => { retire(); throw error; });
    },
    // Required force signature ahead of the public contract (28-05); force
    // shares the double's termination result.
    forceKill(this: { killCount: number }) {
      this.killCount++;
      options.onForceKill?.();
      retire();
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
}
