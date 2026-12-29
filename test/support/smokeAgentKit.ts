// Small helpers shared by the real-child smoke agents: marker files, abort-aware
// file waits and delays, and prompt-capability parsing. Browser smoke agents
// spawn raw TypeScript, so they import this module by `.ts`; compiled agents
// import the emitted `.js`.
import { existsSync, rmSync } from "node:fs";
import { markerWriter } from "./markerFile.ts";

export function markerMark(envName: string, prefix: string | (() => string) = ""): (line: string) => void {
  return (line: string): void => {
    const path = process.env[envName];
    if (!path) return;
    markerWriter(path, prefix)(line);
  };
}

/** The prompt capability profile named by `envName` (comma list). */
export function capsFromEnv(envName: string, defaults: readonly string[]): Record<string, boolean> {
  const raw = process.env[envName];
  const names = raw === undefined
    ? defaults
    : raw.split(",").map(name => name.trim()).filter(name => name.length > 0);
  return {
    image: names.includes("image"),
    audio: names.includes("audio"),
    embeddedContext: names.includes("embedded"),
  };
}

/** Wait for `path` to exist; resolves false when `signal` aborts first.
 *  `remove: true` consumes the file like a release token. */
export async function waitForFile(
  path: string | undefined,
  signal: AbortSignal,
  options: { remove?: boolean; pollMs?: number } = {},
): Promise<boolean> {
  if (path === undefined) return true;
  while (!existsSync(path)) {
    if (signal.aborted) return false;
    await new Promise<void>(resolve => setTimeout(resolve, options.pollMs ?? 20));
  }
  if (options.remove === true) {
    try { rmSync(path, { force: true }); } catch { /* a lost token only re-waits */ }
  }
  return true;
}

/** A delay that settles early if the transport closes first. */
export function delayWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) return Promise.resolve();
  return new Promise<void>(resolve => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}
