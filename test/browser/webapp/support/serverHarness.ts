import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, test as playwrightTest, type Page } from "@playwright/test";
import { boundedWait } from "../../../support/async.js";

/** Bound on the graceful SIGTERM path before the group SIGKILL fallback. */
const GRACEFUL_EXIT_MS = 5000;
/** Bound on child-stderr delivery after exit, before the reader is closed. */
const STDERR_DRAIN_MS = 1000;

// Every server this worker started and has not disposed yet. A spec that fails
// before its own `finally` would otherwise leave one behind.
const liveServers = new Set<{ dispose(): Promise<void> }>();

// Temporary roots the worker created (directly or through a fixture). Removed
// by the reaper after each test so a failed setup never leaks a directory.
const ownedTempDirs = new Set<string>();

/** Track a temp root for removal after the current test. */
export function registerTempDir(path: string): void {
  ownedTempDirs.add(path);
}

/** Create a temp root and track it for removal after the current test. */
export async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  registerTempDir(dir);
  return dir;
}

/** Remove every tracked temp root (idempotent). */
export async function cleanupRegisteredTempDirs(): Promise<void> {
  for (const dir of [...ownedTempDirs]) {
    ownedTempDirs.delete(dir);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// 49.1 (WR-01): Playwright `require`s each spec file without clearing the module
// cache, so a hook registered at module load binds only to the first spec file a
// worker loads. Specs therefore take `test` from here: the `auto` fixture is
// declared in every importing file's suite and drains the servers that file left
// registered. `extend` at module scope is inert outside Playwright.
export const test = playwrightTest.extend<{ serverReaper: void; allowPageErrors: boolean; pageErrors: void }>({
  serverReaper: [async ({}, use) => {
    await use(undefined);
    for (const server of [...liveServers]) await server.dispose().catch(() => {});
    await cleanupRegisteredTempDirs();
  }, { auto: true }],
  // Negative tests that expect an uncaught renderer error opt out with
  // `test.use({ allowPageErrors: true })`.
  allowPageErrors: [false, { option: true }],
  // Every page in the test (including tabs opened by `context.newPage()`)
  // reports its uncaught exceptions; teardown fails unless there were none.
  pageErrors: [async ({ context, allowPageErrors }, use) => {
    if (allowPageErrors) {
      await use();
      return;
    }
    const errors: string[] = [];
    const attach = (page: Page): void => { page.on("pageerror", error => errors.push(error.message)); };
    for (const page of context.pages()) attach(page);
    context.on("page", attach);
    await use();
    expect(errors, "uncaught page errors").toEqual([]);
  }, { auto: true }],
});

export async function startServer(failSetup = false, onSpawn?: (pid: number) => void) {
  return startServerWith({ failSetup, onSpawn });
}

export async function startServerWith(opts: { failSetup?: boolean; onSpawn?: (pid: number) => void; env?: Record<string, string>; stateDir?: string; script?: string; scriptArgs?: string[] } = {}) {
  // 41-01: the catalog writes under the application state root; a spawned test
  // server must never write into the developer's home. A caller-supplied
  // SCHALTPULT_STATE_DIR is caller-owned and never removed.
  // 41-05: return the dir so a restart case can drive two servers over one
  // surviving catalog; only a dir this call created is removed on dispose.
  const suppliedStateDir = opts.stateDir ?? opts.env?.SCHALTPULT_STATE_DIR;
  const ownedStateDir = suppliedStateDir === undefined ? await tempDir("acp-state-") : undefined;
  const stateDir = suppliedStateDir ?? ownedStateDir!;
  // `script`/`scriptArgs` let an evidence spec start the real server through an
  // explicit construction seam (43-05 support) instead of the packaged default;
  // the server's own URL line is the readiness signal either way.
  const script = opts.script ?? "dist/server/main.js";
  const argv = [script, ...(opts.scriptArgs ?? ["--port", "0"])];
  // The IPC channel is the worker-death lease: if this worker is SIGKILLed, the
  // channel closes and the server runs its own graceful shutdown (49.1).
  const child = spawn(process.execPath, argv, { detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe", "ipc"], env: { ...process.env, SCHALTPULT_STATE_DIR: stateDir, SCHALTPULT_CONFIG: join(stateDir, "agents.json"), ...opts.env } });
  const exited = new Promise<void>(resolve => { child.once("exit", () => resolve()); child.once("error", () => resolve()); });
  // Real server stderr — the tracer's spawn/initialize/session-new evidence.
  const stderrLines: string[] = [];
  const stderrReader = createInterface({ input: child.stderr! });
  stderrReader.on("line", (line: string) => { stderrLines.push(line); });
  // 49.1-09: exit and stderr delivery are separate events, so `stderr()` is
  // complete-by-construction only after the stream itself has closed.
  const stderrClosed = new Promise<void>(resolve => {
    child.stderr!.once("close", () => resolve());
    child.stderr!.once("error", () => resolve());
  });
  let disposing: Promise<void> | undefined;
  const handle = { dispose: (): Promise<void> => dispose() };
  const performDispose = async (): Promise<void> => {
    // SIGTERM to the server process (never the group) lets its shutdown
    // coordinator retire every agent it owns; SIGKILL skipped that path.
    if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      child.kill("SIGTERM");
      const expired = await boundedWait(exited, GRACEFUL_EXIT_MS);
      // Only a server still live after the grace gets the group kill: a reused
      // `-pid` could otherwise target an unrelated process group.
      if (expired && child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
        try { process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGKILL"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
      }
    }
    await exited;
    await boundedWait(stderrClosed, STDERR_DRAIN_MS);
    stderrReader.close();
    liveServers.delete(handle);
    if (ownedStateDir !== undefined) await rm(ownedStateDir, { recursive: true, force: true });
  };
  const dispose = (): Promise<void> => (disposing ??= performDispose());
  liveServers.add(handle);
  try {
    if (child.pid) opts.onSpawn?.(child.pid);
    const lines = createInterface({ input: child.stdout! });
    const url = await new Promise<string>((resolve, reject) => {
      lines.once("line", resolve);
      child.once("error", reject);
      child.once("exit", () => reject(new Error("server exited before readiness")));
    });
    lines.close();
    if (opts.failSetup) throw new Error("injected setup failure");
    return { url, pid: child.pid!, stateDir, stderr: () => [...stderrLines], exited, dispose };
  } catch (error) {
    // WR-04: a failing teardown must not replace the real setup failure.
    await dispose().catch(() => {});
    throw error;
  }
}
