// 49.1-09 (VERIFICATION truth 13): readiness must imply installed handlers.
// The harness treats the first stdout line as readiness and may send SIGTERM in
// the same tick, so every entry point must install its signal/IPC handlers
// before it prints `runtime.url`. This spec reproduces that exact boundary: the
// signal is sent from the readline `line` callback, with no await between
// observing readiness and signalling.
import { expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "./support/serverHarness";

const DISCOVERY_PROBE = join(process.cwd(), "test/browser/webapp/support/discoveryProbeServer.ts");
const SHIPPED_SERVER = join(process.cwd(), "dist/server/main.js");
const SHORT_TICKET_SERVER = join(process.cwd(), "test/browser/webapp/support/shortTicketServer.ts");
const ITERATIONS = 5;
const EXIT_BOUND_MS = 10_000;
const STDERR_DRAIN_MS = 1_000;

type Exit = { code: number | null; signal: NodeJS.Signals | null };
type Observation = { child: ChildProcess; url: string; exit: Exit | undefined; stderrLines: string[] };

/** Bounded await; `undefined` means the bound won. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); });
  try {
    return await Promise.race([promise, expired]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Spawn a server, resolve on its first stdout line and let the caller signal it
 * inside that same line callback. A reader drains stderr; `stderrClosed`
 * resolves when the child's stream closes.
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

test("the discovery seam shuts down gracefully when SIGTERM arrives at readiness", async () => {
  test.setTimeout(120_000);
  const probeDir = await mkdtemp(join(tmpdir(), "acp-readiness-discovery-"));
  // WR-09: own state root, like the sibling cases — the seam must never resolve
  // (or write into) the developer's real catalog.
  const stateDir = await mkdtemp(join(tmpdir(), "acp-readiness-discovery-state-"));
  try {
    await expectGracefulAtReadiness([DISCOVERY_PROBE, "--port", "0"], { ACP_PROBE_DIR: probeDir, SCHALTPULT_STATE_DIR: stateDir });
  } finally {
    await rm(stateDir, { recursive: true, force: true });
    await rm(probeDir, { recursive: true, force: true });
  }
});

test("the shipped entry point shuts down gracefully when SIGTERM arrives at readiness", async () => {
  test.setTimeout(120_000);
  // Owned state root: the shipped server resolves its catalog from this env and
  // must never write into the developer's home.
  const stateDir = await mkdtemp(join(tmpdir(), "acp-readiness-shipped-"));
  try {
    // No IPC stdio entry: this exercises the non-IPC path the extension uses.
    await expectGracefulAtReadiness([SHIPPED_SERVER, "--port", "0"], { SCHALTPULT_STATE_DIR: stateDir });
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("the short-ticket seam shuts down gracefully when SIGTERM arrives at readiness", async () => {
  test.setTimeout(120_000);
  const stateDir = await mkdtemp(join(tmpdir(), "acp-readiness-ticket-"));
  try {
    await expectGracefulAtReadiness([SHORT_TICKET_SERVER, "--port", "0"], { SCHALTPULT_STATE_DIR: stateDir });
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
