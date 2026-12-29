// Waits and pid helpers shared by the real-server and aggregate suites. The
// copies were identical apart from their default timeout and tick count, so
// every caller passes its own value (the defaults here are the common ones).

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { ChatRegistryEntry } from "../../src/chat/chatRegistry.js";
import { delay } from "./ticks.js";

const READY_POLL_MS = 20;

type WaitForMarker = (
  predicate: (lines: string[]) => boolean,
  label: string,
  timeoutMs?: number,
) => Promise<void>;

/** Reads a fixture's marker file as non-empty lines; absent file = no lines. */
export function createMarkerReader(markerPath: string): () => Promise<string[]> {
  return async () => {
    try { return (await readFile(markerPath, "utf8")).split("\n").filter(line => line.length > 0); } catch { return []; }
  };
}

/** Polls every 25 ms and names the markers seen when the timeout expires. */
export async function waitForMarkerLines(
  markerLines: () => Promise<string[]>,
  predicate: (lines: string[]) => boolean,
  label: string,
  timeoutMs = 15_000,
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate(await markerLines())) return;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${label} (markers: ${JSON.stringify(await markerLines())})`);
}

/** Waits until at least `count` marker lines start with `prefix`. */
export function waitForMarkerPrefix(
  markerLines: () => Promise<string[]>,
  prefix: string,
  count = 1,
  timeoutMs = 15_000,
): Promise<void> {
  return waitForMarkerLines(
    markerLines,
    lines => lines.filter(line => line.startsWith(prefix)).length >= count,
    `marker ${prefix} x${count}`,
    timeoutMs,
  );
}

/** Binds a fixture's marker reader into its `waitForMarker` method. */
export function createWaitForMarker(
  markerLines: () => Promise<string[]>,
  defaultTimeoutMs = 15_000,
): WaitForMarker {
  return (predicate, label, timeoutMs = defaultTimeoutMs) =>
    waitForMarkerLines(markerLines, predicate, label, timeoutMs);
}

/** Every `pid:` marker line parsed as a number. */
export function pidsOf(lines: readonly string[]): number[] {
  return lines
    .filter(line => line.startsWith("pid:"))
    .map(line => Number.parseInt(line.slice(4), 10))
    .filter(value => Number.isInteger(value));
}

/** Synchronous marker-file read for dispose paths and sync polling predicates. */
export function markerLinesSync(markerPath: string): string[] {
  try {
    return readFileSync(markerPath, "utf8").split("\n").filter(line => line.length > 0);
  } catch {
    return [];
  }
}

/** Positive `pid:` marker pids read synchronously from `markerPath`. */
export function pidsOfFileSync(markerPath: string): number[] {
  return pidsOf(markerLinesSync(markerPath)).filter(pid => pid > 0);
}

/** Waits until `chatId`'s aggregate reports `lifecycle.phase === "ready"`.
 *  The initialize marker only proves the request arrived, not that its
 *  response has been processed. */
export async function waitForChatReady(
  entries: () => readonly ChatRegistryEntry[],
  chatId: string,
  timeoutMs = 15_000,
): Promise<void> {
  const started = Date.now();
  let phase: string | undefined;
  while (Date.now() - started < timeoutMs) {
    phase = entries().find(entry => entry.chatId === chatId)?.chat.state().lifecycle.phase;
    if (phase === "ready") return;
    await delay(READY_POLL_MS);
  }
  throw new Error(`timed out waiting for chat ${chatId} to be ready (last lifecycle phase: ${phase ?? "not registered"})`);
}
