// Which branch a directory has checked out. Reads git's own files: no process,
// and nothing is written.

import { open, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

/** `name` is a branch, or the short id of a commit without one. */
export type GitHead = { readonly name: string; readonly detached: boolean };

const MAX_BYTES = 4096;

async function firstLine(path: string): Promise<string | undefined> {
  // Only a regular file: opening a pipe would wait for ever.
  if (!(await stat(path)).isFile()) return undefined;
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(MAX_BYTES), 0, MAX_BYTES, 0);
    return buffer.toString("utf8", 0, bytesRead).split("\n", 1)[0]!.trim();
  } finally {
    await file.close();
  }
}

/** `.git` is a directory, or in a linked worktree a file that names it. */
async function gitDirectory(directory: string): Promise<string | undefined> {
  const path = join(directory, ".git");
  const info = await stat(path).catch(() => undefined);
  if (info === undefined) return undefined;
  if (info.isDirectory()) return path;
  const target = /^gitdir: (.+)$/.exec(await firstLine(path) ?? "")?.[1];
  return target === undefined ? undefined : isAbsolute(target) ? target : resolve(directory, target);
}

/** Undefined outside of a repository, and when git's files cannot be read. */
export async function readGitHead(directory: string): Promise<GitHead | undefined> {
  try {
    for (let at = directory; ; at = dirname(at)) {
      const git = await gitDirectory(at);
      if (git !== undefined) {
        const head = await firstLine(join(git, "HEAD")) ?? "";
        const branch = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1];
        // The reftable format keeps the branch elsewhere and this in its place.
        if (branch === ".invalid") return undefined;
        if (branch !== undefined) return { name: branch, detached: false };
        return /^[0-9a-f]{40,64}$/.test(head) ? { name: head.slice(0, 7), detached: true } : undefined;
      }
      if (dirname(at) === at) return undefined;
    }
  } catch {
    return undefined;
  }
}
