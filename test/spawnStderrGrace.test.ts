// F7: completion after process exit waits a short grace for stderr, then
// releases a held pipe without letting late output change the crash result.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { STDERR_CLOSE_GRACE_MS, spawnAgent } from "../src/connection/spawn.js";
import type { CrashInfo } from "../src/connection/spawnTypes.js";
import { killGroup } from "./support/pids.js";
import { delay } from "./support/ticks.js";

/** Extra window after the production stderr grace to observe late or duplicate callbacks. */
const GRACE_MARGIN_MS = 150;
/** The late-stderr grandchild writes after the grace has already elapsed. */
const LATE_WRITE_MS = STDERR_CLOSE_GRACE_MS + GRACE_MARGIN_MS;

describe("spawnAgent stderr close grace", () => {
  it("completes after the short grace when a descendant holds stderr, and releases the pipe", async function () {
    this.timeout(10_000);
    const script = [
      "const { spawn } = require('node:child_process');",
      "process.stderr.write('boom\\n');",
      "spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: ['ignore', 'ignore', 'inherit'] });",
      "process.exit(3);",
    ].join(" ");
    const spawned = spawnAgent({ command: process.execPath, args: ["-e", script] }, process.cwd(), { baseEnv: process.env });
    const crashes: CrashInfo[] = [];
    const startedAt = Date.now();
    try {
      const crash = await new Promise<CrashInfo>((resolve) => {
        spawned.onCrash((info) => { crashes.push(info); resolve(info); });
      });
      const elapsed = Date.now() - startedAt;
      assert.equal(crash.code, 3);
      assert.ok(crash.stderr.includes("boom"), "collected stderr is kept");
      assert.ok(elapsed >= STDERR_CLOSE_GRACE_MS - 50, `waited the grace period (${elapsed}ms)`);
      assert.ok(elapsed < 2000, `completed shortly after the grace (${elapsed}ms)`);
      assert.equal(spawned.child.stderr?.destroyed, true, "held stderr pipe was released");
      await delay(STDERR_CLOSE_GRACE_MS + GRACE_MARGIN_MS);
      assert.equal(crashes.length, 1, "completion happens exactly once");
    } finally {
      spawned.forceKill();
      await spawned.kill().catch(() => {});
      killGroup(spawned.child);
    }
  });

  it("late stderr after the grace neither throws nor changes the crash result", async function () {
    this.timeout(10_000);
    const late = `setTimeout(() => { try { require('node:fs').writeSync(2, 'late\\n'); } catch {} }, ${LATE_WRITE_MS})`;
    const script = [
      "const { spawn } = require('node:child_process');",
      "process.stderr.write('early\\n');",
      `spawn(process.execPath, ['-e', ${JSON.stringify(late)}], { stdio: ['ignore', 'ignore', 'inherit'] });`,
      "process.exit(3);",
    ].join(" ");
    const spawned = spawnAgent({ command: process.execPath, args: ["-e", script] }, process.cwd(), { baseEnv: process.env });
    const crashes: CrashInfo[] = [];
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown): void => { uncaught.push(error); };
    process.on("uncaughtException", onUncaught);
    try {
      const crash = await new Promise<CrashInfo>((resolve) => {
        spawned.onCrash((info) => { crashes.push(info); resolve(info); });
      });
      assert.equal(crash.stderr, "early\n");
      await delay(LATE_WRITE_MS + GRACE_MARGIN_MS);
      assert.deepEqual(uncaught, [], "late stderr does not throw");
      assert.equal(crashes.length, 1, "completion happens exactly once");
      assert.equal(crashes[0]!.stderr, "early\n", "late stderr does not change the result");
    } finally {
      process.off("uncaughtException", onUncaught);
      spawned.forceKill();
      await spawned.kill().catch(() => {});
      killGroup(spawned.child);
    }
  });

  it("a held stderr pipe does not keep the parent process alive", async function () {
    this.timeout(10_000);
    const spawnModule = join(__dirname, "..", "src", "connection", "spawn.js");
    const agentScript = [
      "const { spawn } = require('node:child_process');",
      "process.stderr.write('boom\\n');",
      "const g = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: ['ignore', 'ignore', 'inherit'] });",
      "process.stdout.write(String(g.pid) + '\\n');",
      "process.exit(3);",
    ].join(" ");
    const parentScript = [
      `const { spawnAgent } = require(${JSON.stringify(spawnModule)});`,
      `const spawned = spawnAgent({ command: process.execPath, args: ["-e", ${JSON.stringify(agentScript)}] }, process.cwd(), { baseEnv: process.env });`,
      "let grandchildPid;",
      "spawned.child.stdout.on('data', (chunk) => { const match = /(\\d+)/.exec(String(chunk)); if (match) grandchildPid = Number(match[1]); });",
      "spawned.onCrash((info) => { process.stdout.write(JSON.stringify({ code: info.code, stderr: info.stderr, pid: grandchildPid })); });",
    ].join(" ");
    const startedAt = Date.now();
    const child = spawn(process.execPath, ["-e", parentScript], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    try {
      const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
        child.once("exit", (code, signal) => resolve({ code, signal }));
      });
      const elapsed = Date.now() - startedAt;
      assert.equal(exit.code, 0, stderr);
      const result = JSON.parse(stdout) as { code: number; stderr: string; pid?: number };
      assert.equal(result.code, 3);
      assert.ok(result.stderr.includes("boom"));
      assert.ok(elapsed < 2500, `parent exited at ${elapsed}ms while a descendant held stderr`);
      if (result.pid !== undefined) {
        try { process.kill(result.pid, "SIGKILL"); } catch { /* already gone */ }
      }
    } finally {
      child.kill("SIGKILL");
      killGroup(child);
    }
  });
});
