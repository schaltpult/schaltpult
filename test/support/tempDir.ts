// Temp-root helpers for the suites that build on-disk fixtures. Every root is
// removed by the helper, so a failure cannot leave directories behind.

import { mkdtemp, realpath, rm } from "node:fs/promises";
import type { RmOptions } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A write that ends just now can put a file into the directory being removed. */
const REMOVE: RmOptions = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 };

/** Create a temp root, run against it, and remove it even when `run` throws. */
export async function withTempDir<T>(prefix: string, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await run(dir);
  } finally {
    await rm(dir, REMOVE);
  }
}

export type TempDirs = {
  /** Create a tracked temp root; `cleanup` removes every one created so far. */
  dir(prefix: string): Promise<string>;
  /** Remove every tracked root (idempotent). */
  cleanup(): Promise<void>;
  /** An `afterEach` hook that removes the tracked roots. */
  afterEachCleanup(): () => Promise<void>;
};

/** Canonical fresh project directory inside an existing temp root. */
export async function projectDirIn(root: string, prefix = "project-"): Promise<string> {
  return realpath(await mkdtemp(join(root, prefix)));
}

/** Per-suite registry of temp roots, cleaned up together. */
export function tempDirs(): TempDirs {
  const roots = new Set<string>();
  const cleanup = async (): Promise<void> => {
    for (const root of [...roots]) {
      roots.delete(root);
      await rm(root, REMOVE);
    }
  };
  return {
    async dir(prefix) {
      const dir = await mkdtemp(join(tmpdir(), prefix));
      roots.add(dir);
      return dir;
    },
    cleanup,
    afterEachCleanup: () => cleanup,
  };
}
