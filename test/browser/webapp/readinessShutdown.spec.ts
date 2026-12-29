// 49.1-09 (VERIFICATION truth 13): readiness must imply installed handlers.
// The harness treats the first stdout line as readiness and may send SIGTERM in
// the same tick, so every entry point must install its signal/IPC handlers
// before it prints `runtime.url`. This spec reproduces that exact boundary: the
// signal is sent from the readline `line` callback, with no await between
// observing readiness and signalling.
import { expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { within } from "../../support/async.js";
import { test, tempDir } from "./support/serverHarness";
import { MEDIUM } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: MEDIUM });

const DISCOVERY_PROBE = join(process.cwd(), "test/browser/webapp/support/discoveryProbeServer.ts");
const SHIPPED_SERVER = join(process.cwd(), "dist/server/main.js");
const SHORT_TICKET_SERVER = join(process.cwd(), "test/browser/webapp/support/shortTicketServer.ts");
const ITERATIONS = 5;
const EXIT_BOUND_MS = 10_000;
const STDERR_DRAIN_MS = 1_000;

type Exit = { code: number | null; signal: NodeJS.Signals | null };
type Observation = { child: ChildProcess; url: string; exit: Exit | undefined; stderrLines: string[] };

/**
 * Spawn a server, resolve on its first stdout line and let the caller signal it
 * inside that same line callback. A reader drains stderr; `stderrClosed`
 * resolves when the child's stream closes. A failed readiness wait kills the
 * child before rethrowing, so no spawned server leaks.
 */
async function spawnAtReadiness(
  argv: string[],
  env: Record<string, string>,
  onReady: (child: ChildProcess) => void,
): Promise<{ child: ChildProcess; url: string; exit: Promise<Exit>; stderrLines: string[]; stderrClosed: Promise<void> }> {
  const child = spawn(process.execPath, argv, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
  const stderrLines: string[] = [];
  const stderrReader = createInterface({ input: child.stderr });
  stderrReader.on("line", (line: string) => { stderrLines.push(line); });
  const stderrClosed = new Promise<void>(resolve => {
    child.stderr.once("close", () => resolve());
    child.stderr.once("error", () => resolve());
  });
  const exit = new Promise<Exit>(resolve => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", () => resolve({ code: null, signal: null }));
  });
  const stdoutReader = createInterface({ input: child.stdout });
  try {
    const url = await new Promise<string>((resolve, reject) => {
      stdoutReader.once("line", (line: string) => { onReady(child); resolve(line); });
      child.once("error", reject);
      child.once("exit", () => reject(new Error("server exited before readiness")));
    });
    return { child, url, exit, stderrLines, stderrClosed };
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    throw error;
  } finally {
    stdoutReader.close();
  }
}

/** Readiness observed, SIGTERM sent in the same tick, bounded exit and drain. */
async function immediateSigterm(argv: string[], env: Record<string, string>): Promise<Observation> {
  const observed = await spawnAtReadiness(argv, env, child => { child.kill("SIGTERM"); });
  const exit = await within(observed.exit, EXIT_BOUND_MS);
  await within(observed.stderrClosed, STDERR_DRAIN_MS);
  return { child: observed.child, url: observed.url, exit, stderrLines: observed.stderrLines };
}

/**
 * Repeat the immediate-SIGTERM loop. Every iteration must end through `stop()`:
 * numeric exit code, no signal death, a `shutdown: ` line on stderr, and well
 * inside the harness's 5 s group-SIGKILL fallback.
 */
async function expectGracefulAtReadiness(argv: string[], env: Record<string, string>): Promise<void> {
  for (let iteration = 1; iteration <= ITERATIONS; iteration++) {
    let child: ChildProcess | undefined;
    const started = Date.now();
    try {
      const observation = await immediateSigterm(argv, env);
      child = observation.child;
      const label = `iteration ${iteration}`;
      expect(observation.url, `${label}: readiness URL`).toMatch(/^https?:\/\//);
      expect(observation.exit, `${label}: exited within ${EXIT_BOUND_MS} ms`).toBeDefined();
      expect(observation.exit!.signal, `${label}: no signal death`).toBeNull();
      expect(typeof observation.exit!.code, `${label}: numeric exit code`).toBe("number");
      expect(observation.exit!.code! >= 0 && observation.exit!.code! <= 1, `${label}: exit code 0 or 1`).toBe(true);
      expect(observation.stderrLines.some(line => line.startsWith("shutdown: ")), `${label}: shutdown result on stderr`).toBe(true);
      expect(Date.now() - started, `${label}: graceful path, not the 5 s fallback`).toBeLessThan(5_000);
    } finally {
      if (child !== undefined && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }
}

type EntryPoint = {
  title: string;
  /** Temp-dir prefixes in creation order; `env` receives the created roots. */
  dirs: readonly string[];
  argv: string[];
  env: (dirs: string[]) => Record<string, string>;
};

const ENTRY_POINTS: readonly EntryPoint[] = [
  {
    title: "the discovery seam shuts down gracefully when SIGTERM arrives at readiness",
    // WR-09: own state root, like the sibling cases — the seam must never resolve
    // (or write into) the developer's real catalog.
    dirs: ["acp-readiness-discovery-", "acp-readiness-discovery-state-"],
    argv: [DISCOVERY_PROBE, "--port", "0"],
    env: ([probeDir, stateDir]) => ({ ACP_PROBE_DIR: probeDir, SCHALTPULT_STATE_DIR: stateDir }),
  },
  {
    title: "the shipped entry point shuts down gracefully when SIGTERM arrives at readiness",
    // Owned state root: the shipped server resolves its catalog from this env and
    // must never write into the developer's home. No IPC stdio entry: this
    // exercises the non-IPC path the extension uses.
    dirs: ["acp-readiness-shipped-"],
    argv: [SHIPPED_SERVER, "--port", "0"],
    env: ([stateDir]) => ({ SCHALTPULT_STATE_DIR: stateDir }),
  },
  {
    title: "the short-ticket seam shuts down gracefully when SIGTERM arrives at readiness",
    dirs: ["acp-readiness-ticket-"],
    argv: [SHORT_TICKET_SERVER, "--port", "0"],
    env: ([stateDir]) => ({ SCHALTPULT_STATE_DIR: stateDir }),
  },
];

for (const entry of ENTRY_POINTS) {
  test(entry.title, async () => {
    const dirs = await Promise.all(entry.dirs.map(prefix => tempDir(prefix)));
    try {
      await expectGracefulAtReadiness(entry.argv, entry.env(dirs));
    } finally {
      for (const dir of dirs) await rm(dir, { recursive: true, force: true });
    }
  });
}
