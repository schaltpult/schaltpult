// Generic durable-document file mechanics: atomic whole-document writes behind
// the reset-all write latch, one FIFO mutation queue per file, and state-root
// normalization. Server/storage only: imports Node builtins.

import { randomBytes } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { StateDirResult } from "../util/stateDir.js";

/** A caller-provided path or an already-resolved explicit state-root answer. */
export type StateDirInput = string | StateDirResult;

export type ResolvedStateDir = { ok: true; stateDir: string } | { ok: false; detail: string };

/** A normalized state root carrying the diagnostics of the input answer. */
type NormalizedStateDir =
  | { ok: true; stateDir: string; diagnostics: string[] }
  | { ok: false; detail: string; diagnostics: string[] };

/** The single state-root normalization, keeping diagnostics for callers that report them. */
export function normalizeStateDirWithDiagnostics(input: StateDirInput): NormalizedStateDir {
  if (typeof input !== "string") {
    return input.kind === "ready"
      ? { ok: true, stateDir: input.stateDir, diagnostics: [...input.diagnostics] }
      : { ok: false, detail: input.detail, diagnostics: [...input.diagnostics] };
  }
  return isAbsolute(input)
    ? { ok: true, stateDir: input, diagnostics: [] }
    : { ok: false, detail: "state root must be an absolute path", diagnostics: [] };
}

/** A caller's absolute state-root path or an already-resolved answer. */
export function normalizeStateDir(input: StateDirInput): ResolvedStateDir {
  const resolved = normalizeStateDirWithDiagnostics(input);
  return resolved.ok
    ? { ok: true, stateDir: resolved.stateDir }
    : { ok: false, detail: resolved.detail };
}

// ---- reset-all write latch -------------------------------------------------
// Every server document goes through writeAtomicFile, so the one-way latch for
// the standalone server lives at that choke point: once a directory is latched,
// later writes into it (debounce timers, queued mutations, shutdown flushes)
// are dropped. Writes that already started are tracked so reset can drain them.

const latchedDirs = new Set<string>();
const inflightWrites = new Set<Promise<void>>();

/** One-way: later writeAtomicFile calls into these directories become no-ops. */
export function latchWritesUnder(dirs: readonly string[]): void {
  for (const dir of dirs) latchedDirs.add(resolve(dir));
}

/** Await every write that started before the latch (failures ignored). */
export async function drainStartedWrites(): Promise<void> {
  while (inflightWrites.size > 0) await Promise.allSettled([...inflightWrites]);
}

/** Test seam: forget every latch (tests reuse process-wide state). */
export function clearWriteLatchesForTest(): void {
  latchedDirs.clear();
}

export type WriteAtomicFileOptions = {
  /** Temp-file mode passed to `open` (default 0o600). */
  mode?: number;
  /** chmod the temp file to `mode` before sync, overriding the umask. */
  enforceMode?: boolean;
  /** Participate in the reset-all latch and drain tracking (default true). */
  latch?: boolean;
};

/** Whole-document replacement: same-directory temp, sync, atomic rename. */
export async function writeAtomicFile(
  stateDir: string,
  fileName: string,
  payload: string,
  options: WriteAtomicFileOptions = {},
): Promise<void> {
  const latching = options.latch !== false;
  if (latching && latchedDirs.has(resolve(stateDir))) return;
  const run = writeAtomicFileNow(stateDir, fileName, payload, options);
  if (!latching) {
    await run;
    return;
  }
  inflightWrites.add(run);
  try {
    await run;
  } finally {
    inflightWrites.delete(run);
  }
}

async function writeAtomicFileNow(
  stateDir: string,
  fileName: string,
  payload: string,
  options: WriteAtomicFileOptions,
): Promise<void> {
  const target = join(stateDir, fileName);
  const temp = join(stateDir, `.${fileName}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const handle = await open(temp, "wx", options.mode ?? 0o600);
  const cleanupTemp = (): Promise<void> =>
    unlink(temp).catch(() => { /* best-effort temp cleanup; the original error is rethrown */ });
  try {
    await handle.writeFile(payload, "utf8");
    if (options.enforceMode === true && options.mode !== undefined) await handle.chmod(options.mode);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => { /* keep the original write error */ });
    await cleanupTemp();
    throw error;
  }
  try {
    await handle.close();
  } catch (error) {
    await cleanupTemp();
    throw error;
  }
  try {
    await rename(temp, target);
  } catch (error) {
    await cleanupTemp();
    throw error;
  }
}

export type MutationQueue = {
  <T>(op: () => Promise<T>): Promise<T>;
  /** Await the tail of the queue (failures ignored). */
  drain(): Promise<void>;
};

/** One tail per file: a rejected write cannot stall later work. */
export function createMutationQueue(): MutationQueue {
  let tail: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(op: () => Promise<T>): Promise<T> => {
    const run = tail.then(op, op);
    tail = run.then(() => undefined, () => undefined);
    return run;
  };
  return Object.assign(enqueue, {
    async drain(): Promise<void> {
      await tail;
    },
  });
}
