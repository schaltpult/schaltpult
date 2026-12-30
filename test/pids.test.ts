import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { alive, groupAlive, killProbeAlive, liveChildProcessCount, waitGone } from "./support/pids.js";
import { waitFor } from "./support/waitFor.js";

describe("alive (kill probe)", () => {
  it("treats EPERM as alive and ESRCH or another error as gone", () => {
    assert.equal(alive(process.pid), true, "the current process is alive");
    assert.equal(killProbeAlive(Object.assign(new Error("permission denied"), { code: "EPERM" })), true);
    assert.equal(killProbeAlive(Object.assign(new Error("no such process"), { code: "ESRCH" })), false);
    assert.equal(killProbeAlive(Object.assign(new Error("unexpected"), { code: "EINVAL" })), false);
    assert.equal(killProbeAlive(undefined), false);
  });
});

describe("liveChildProcessCount (TOP-F5)", () => {
  it("counts a live spawned child and returns to baseline after it exits", async function () {
    this.timeout(10_000);
    // Bun's process._getActiveHandles() does not expose ChildProcess handles.
    if ((process.versions as { bun?: string }).bun !== undefined) this.skip();
    const baseline = liveChildProcessCount();
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      await waitFor(() => liveChildProcessCount() === baseline + 1, "live child counted", { intervalMs: 10, timeoutMs: 5000 });
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill();
      await exited;
      await waitFor(() => liveChildProcessCount() === baseline, "child count back to baseline", { intervalMs: 10, timeoutMs: 5000 });
      assert.equal(liveChildProcessCount(), baseline);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  });
});

describe("groupAlive (real detached process group)", () => {
  it("is true while a detached child's group exists and false once the group is gone", async function () {
    this.timeout(10_000);
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });
    const pid = child.pid!;
    try {
      await waitFor(() => groupAlive(pid), "detached process group alive", { intervalMs: 10, timeoutMs: 5000 });
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      process.kill(-pid, "SIGKILL");
      await exited;
      await waitFor(() => !groupAlive(pid), "process group gone", { intervalMs: 10, timeoutMs: 5000 });
      await waitGone(pid);
      assert.equal(groupAlive(pid), false);
    } finally {
      try { if (groupAlive(pid)) process.kill(-pid, "SIGKILL"); } catch { /* already gone */ }
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  });
});
