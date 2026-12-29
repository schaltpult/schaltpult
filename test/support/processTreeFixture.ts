// Readiness handshake of the process-tree fixture: the fixture prints one line
// of JSON ({ pid, grandchild }) on stdout once its tree is up.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { spawnAgent } from "../../src/connection/spawn.js";
import type { SpawnedAgent } from "../../src/connection/spawnTypes.js";
import { launchWindows, type WindowsHelper, type WindowsOwnedProcess } from "../../src/processTree/windows.js";
import { createWaitFor } from "./waitFor.js";

/** Reads one JSON line from `stream`, rejecting on early end or deadline. */
export function readJsonLine<T>(stream: Readable | null, timeoutMs = 10000): Promise<T> {
  assert.ok(stream);
  return new Promise((resolveTree, reject) => {
    let text = "";
    const timer = setTimeout(() => { detach(); reject(new Error("fixture readiness deadline exceeded")); }, timeoutMs);
    const detach = () => {
      clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
    };
    const onData = (bytes: Buffer) => {
      text += bytes.toString("utf8");
      if (!text.includes("\n")) return;
      detach();
      try { resolveTree(JSON.parse(text.slice(0, text.indexOf("\n")))); } catch (error) { reject(error); }
    };
    const onEnd = () => { detach(); reject(new Error("fixture exited before readiness")); };
    stream.on("data", onData);
    stream.once("end", onEnd);
  });
}

/** Reads the fixture's one-line readiness JSON ({ pid, grandchild }). */
export function readReadyTree(agent: { child: { stdout: Readable | null } }): Promise<{ pid: number; grandchild: number }> {
  return readJsonLine(agent.child.stdout);
}

/** Same readiness protocol for a spawned agent process. */
export function readyTree(agent: { child: { stdout: Readable | null } }): Promise<{ pid: number; grandchild: number }> {
  return readReadyTree(agent);
}

/** True while the captured process group still has a live member (ESRCH = absent). */
export function groupPresent(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** True while the single process `pid` is alive (ESRCH = absent). */
export function memberAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Best-effort SIGKILL of an owned process's captured group (test cleanup). */
export function emergency(agent: { child: { pid?: number } }): void {
  if (agent.child.pid === undefined) return;
  try {
    process.kill(-agent.child.pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

/** Resolves once `child` has exited or `timeoutMs` passes. */
export function awaitExit(child: ChildProcess, timeoutMs = 1000): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolveExit) => {
    const done = (): void => {
      clearTimeout(timer);
      resolveExit();
    };
    const timer = setTimeout(done, timeoutMs);
    child.once("exit", done);
    child.once("error", done);
  });
}

type OwnedLike = { child: ChildProcess; forceKill(): void; kill(): Promise<void> };

/** Best-effort teardown of an owned process: force-kill, stop the helper root,
 *  wait briefly for exit, then retire the owned tree. */
export async function disposeOwnedProcess(agent: OwnedLike): Promise<void> {
  try {
    agent.forceKill();
  } catch {
    // Already gone or unowned.
  }
  agent.child.kill();
  await awaitExit(agent.child);
  await agent.kill().catch(() => {});
}

/** Runs `body` with an owned process; cleanup is registered as soon as `spawn`
 *  returns, so a throw in setup or the body never leaves a live child. */
export async function withOwnedProcess<A extends OwnedLike, T>(
  spawn: () => A,
  body: (agent: A) => Promise<T>,
): Promise<T> {
  const agent = spawn();
  try {
    return await body(agent);
  } finally {
    await disposeOwnedProcess(agent);
  }
}

/** `withOwnedProcess` for a real spawned agent. */
export function withSpawnedAgent<T>(
  spawn: () => SpawnedAgent,
  body: (agent: SpawnedAgent) => Promise<T>,
): Promise<T> {
  return withOwnedProcess(spawn, body);
}

const WINDOWS_FAKE_HELPER = resolve("dist-test/test/fixtures/windowsBridgeFake.js");

function launchWindowsFake(mode: string, trace: string): WindowsOwnedProcess {
  const helper: WindowsHelper = {
    command: process.execPath,
    args: (pipeName) => [WINDOWS_FAKE_HELPER, pipeName, mode, trace],
  };
  return launchWindows(
    { command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] },
    process.cwd(),
    { ...process.env, ACP_FAKE_TRACE: trace },
    helper,
  );
}

export type WindowsFakeFixture = {
  agent: WindowsOwnedProcess;
  dir: string;
  trace: string;
  /** Event names recorded by the fake bridge helper, in order. */
  events(): string[];
  /** Polls the trace until `predicate` holds, then returns the observed events. */
  waitForEvent(predicate: (all: string[]) => boolean, timeoutMs?: number): Promise<string[]>;
};

/** Runs `body` against the fake Windows bridge helper on a private temp dir,
 *  always disposing the owned process and removing the dir. */
export async function withWindowsFake<T>(
  mode: string,
  body: (fixture: WindowsFakeFixture) => Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "acpgui-winforce-"));
  try {
    const trace = join(dir, "trace");
    const events = (): string[] =>
      existsSync(trace)
        ? readFileSync(trace, "utf8").split("\n").filter(Boolean).map((line) => line.slice(0, line.indexOf(" ")))
        : [];
    const wait = createWaitFor(10, 7000);
    const waitForEvent = async (predicate: (all: string[]) => boolean, timeoutMs = 7000): Promise<string[]> => {
      await wait(() => predicate(events()), () => `trace event (saw: ${events().join(" | ") || "<empty>"})`, timeoutMs);
      return events();
    };
    return await withOwnedProcess(
      () => launchWindowsFake(mode, trace),
      (agent) => body({ agent, dir, trace, events, waitForEvent }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
