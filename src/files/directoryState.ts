// Is a directory still the one it was when its canonical path was taken?

import { realpath, stat } from "node:fs/promises";

/**
 * Canonical-identity directory state. The saved canonicalDir is authoritative:
 * an alias that now resolves elsewhere is `missing`, never the new target.
 */
export async function canonicalDirectoryState(dir: string): Promise<"available" | "missing" | "unreachable"> {
  try {
    if (await realpath(dir) !== dir) return "missing";
    const info = await stat(dir);
    return info.isDirectory() ? "available" : "missing";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreachable";
  }
}
