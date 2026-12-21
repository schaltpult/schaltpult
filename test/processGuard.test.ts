import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { leakGuard } from "./support/processGuard.js";
import { spawnAgent } from "../src/connection/spawn.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";

const ROOT = resolve(__dirname, "../..");

type CaseMode = "throw" | "leak";

type CaseResult = { code: number | null; output: string; pid: number };

function exitOf(child: ChildProcess): Promise<number | null> {
  return new Promise((resolveExit) => {
    child.once("exit", (code) => resolveExit(code));
    child.once("error", () => resolveExit(null));
  });
}

async function raceTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function runCase(caseMode: CaseMode): Promise<CaseResult> {
  const dir = mkdtempSync(join(tmpdir(), "leak-guard-"));
  const pidFile = join(dir, "pid");
  const child = spawn(
    process.execPath,
    [
      join(ROOT, "node_modules/mocha/bin/mocha.js"),
      "--no-config",
      "--no-package",
      "--reporter",
      "spec",
      "--timeout",
      "10000",
      "--require",
      join(ROOT, "dist-test/test/support/processGuard.js"),
      join(ROOT, "dist-test/test/fixtures/leakGuardCase.js"),
    ],
    {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GUARD_CASE: caseMode, GUARD_PID_FILE: pidFile },
    },
  );
  let output = "";
  child.stdout?.on("data", (bytes: Buffer) => { output += bytes.toString("utf8"); });
  child.stderr?.on("data", (bytes: Buffer) => { output += bytes.toString("utf8"); });
  try {
    const code = await raceTimeout(exitOf(child), 15000, "subprocess did not exit on its own");
    return { code, output, pid: Number(readFileSync(pidFile, "utf8")) };
  } finally {
    if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      try {
        process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGKILL");
      } catch { /* already gone */ }
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

function leakLines(output: string): string[] {
  return output.split("\n").filter((line) => line.includes("leaked agent pid="));
}

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolveTick) => setTimeout(resolveTick, 20));
  }
  assert.fail(message);
}

function spawnLive(): SpawnedAgent {
  return spawnAgent(
    { command: process.execPath, args: ["-e", "setTimeout(() => {}, 60000)"] },
    process.cwd(),
    { baseEnv: process.env },
  );
}

function inSnapshot(pid: number | undefined): boolean {
  return leakGuard.snapshot().some((entry) => entry.pid === pid);
}

describe("process guard", () => {

  it("kills a throwing fixture's escaped child and exits with a diagnosis", async function () {
    this.timeout(30000);
    const { code, output, pid } = await runCase("throw");
    assert.notEqual(code, 0, `expected non-zero exit\n${output}`);
    assert.ok(output.includes("boom after spawn"), output);
    assert.ok(output.includes("leak guard case"), output);
    const lines = leakLines(output);
    assert.equal(lines.length, 1, `expected exactly one leak line\n${output}`);
    assert.ok(lines[0].includes(`pid=${pid}`), lines[0]);
    assert.ok(lines[0].includes("process.stdin.resume()"), lines[0]);
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  });

  it("fails a passing test that leaked in the afterEach drain", async function () {
    this.timeout(30000);
    const { code, output, pid } = await runCase("leak");
    assert.notEqual(code, 0, `expected non-zero exit\n${output}`);
    assert.ok(output.includes("leak guard case"), output);
    const lines = leakLines(output);
    // The one console.error line is repeated inside mocha's rendered hook error.
    assert.ok(lines.length >= 1, `expected a leak line\n${output}`);
    assert.ok(lines[0].includes(`pid=${pid}`), lines[0]);
    assert.ok(lines[0].includes("process.stdin.resume()"), lines[0]);
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  });

  it("tracks a spawned agent and releases it after kill()", async () => {
    const spawned = spawnLive();
    try {
      await waitFor(() => inSnapshot(spawned.child.pid), "agent missing from the ledger");
      await spawned.kill();
      await waitFor(() => !inSnapshot(spawned.child.pid), "agent still acquired after kill()");
    } finally {
      spawned.forceKill();
    }
  });

  it("releases a root already dead at drain entry without a diagnosis", async () => {
    const spawned = spawnAgent(
      { command: process.execPath, args: ["-e", "process.exit(0)"] },
      process.cwd(),
      { baseEnv: process.env },
    );
    try {
      await spawned.exited;
      await leakGuard.drain("unit: dead root", false);
      assert.equal(leakGuard.size(), 0);
    } finally {
      spawned.forceKill();
    }
  });

  it("classifies a live root nobody killed as a leak", async () => {
    const first = spawnLive();
    try {
      await assert.rejects(leakGuard.drain("unit: live root", false), /leaked agent pid=/);
    } finally {
      first.forceKill();
    }

    const second = spawnLive();
    const originalError = console.error;
    const lines: string[] = [];
    console.error = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
    try {
      await leakGuard.drain("unit: live root", true);
    } finally {
      console.error = originalError;
      second.forceKill();
    }
    assert.equal(lines.filter((line) => line.includes("leaked agent pid=")).length, 1, lines.join("\n"));
  });

  it("does not treat a fire-and-forget kill as a leak", async () => {
    const viaWrapper = spawnLive();
    try {
      viaWrapper.forceKill();
      await leakGuard.drain("unit: in-flight", false);
    } finally {
      viaWrapper.forceKill();
    }

    const direct = spawnLive();
    try {
      const pid = direct.child.pid;
      assert.ok(pid !== undefined);
      process.kill(process.platform === "win32" ? pid : -pid, "SIGKILL");
      await leakGuard.drain("unit: in-flight", false);
    } finally {
      direct.forceKill();
    }
  });
});
