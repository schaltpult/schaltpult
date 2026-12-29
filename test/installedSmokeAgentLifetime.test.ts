// REVIEW WR-03: the installed smoke agent must end itself when its transport
// closes. A pending 60 s initialize delay proves the exit is bound to the
// transport close and not to a timer or to stdin EOF alone.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tempDirs } from "./support/tempDir.js";

const AGENT = resolve("test/support/installedSmokeAgent.ts");

type Fixture = {
  child: ChildProcess;
  markerPath: string;
  // `close` never fires for a child spawned with an `ipc` stdio entry, so the
  // lifetime bound is observed on `exit`; stdio handles are destroyed on reap.
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
};

function readMarker(markerPath: string): string[] {
  if (!existsSync(markerPath)) return [];
  return readFileSync(markerPath, "utf8").split("\n").filter((line) => line !== "");
}

async function waitForMarker(
  markerPath: string,
  predicate: (lines: string[]) => boolean,
  ms: number,
  what: string,
): Promise<string[]> {
  const deadline = Date.now() + ms;
  for (;;) {
    const lines = readMarker(markerPath);
    if (predicate(lines)) return lines;
    if (Date.now() >= deadline) {
      throw new Error(`${what} did not appear within ${ms} ms; markers: ${JSON.stringify(lines)}`);
    }
    await new Promise((done) => setTimeout(done, 20));
  }
}

async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_done, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not happen within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function startAgent(markerPath: string, ipc: boolean): Fixture {
  const child = spawn(process.execPath, [AGENT], {
    cwd: process.cwd(),
    env: { ...process.env, SMOKE_MARKER: markerPath, SMOKE_DELAY_INITIALIZE_MS: "60000" },
    stdio: ipc ? ["pipe", "pipe", "pipe", "ipc"] : ["pipe", "pipe", "pipe"],
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => {
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  return { child, markerPath, exited };
}

async function reap(fixture: Fixture | undefined): Promise<void> {
  if (fixture === undefined) return;
  fixture.child.kill("SIGKILL");
  fixture.child.stdin?.destroy();
  fixture.child.stdout?.destroy();
  fixture.child.stderr?.destroy();
  await within(fixture.exited, 5000, "cleanup exit of the smoke agent");
}

// The 60 s delay has not resolved once `initialize-pending` is visible and no
// bare `initialize` marker exists — that is the deterministic pending-timer state.
const pendingTimer = (lines: string[]): boolean =>
  lines.includes("initialize-pending") && !lines.includes("initialize");

function sendInitialize(fixture: Fixture): void {
  fixture.child.stdin?.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } })}\n`,
  );
}

describe("installed smoke agent lifetime (REVIEW WR-03)", () => {
  const dirs = tempDirs();
  afterEach(dirs.afterEachCleanup());
  let markerPath: string;
  beforeEach(async () => {
    markerPath = join(await dirs.dir("smoke-lifetime-"), "markers");
  });

  it("exits 0 with transport-closed when stdin closes during a pending initialize delay", async function () {
    this.timeout(30000);
    let fixture: Fixture | undefined;
    try {
      fixture = startAgent(markerPath, false);
      sendInitialize(fixture);
      const lines = await waitForMarker(markerPath, pendingTimer, 5000, "initialize-pending");
      assert.strictEqual(lines.filter((line) => line === "transport-closed").length, 0);

      const started = Date.now();
      fixture.child.stdin?.destroy();
      const exit = await within(fixture.exited, 5000, "exit after stdin close");
      const elapsed = Date.now() - started;

      assert.strictEqual(exit.code, 0, `exit code was ${String(exit.code)} (signal ${String(exit.signal)})`);
      assert.ok(elapsed < 5000, `exit took ${elapsed} ms`);
      const settled = readMarker(markerPath);
      assert.ok(settled.includes("transport-closed"), "transport-closed marker written");
      assert.ok(!settled.includes("initialize"), "the delayed initialize never resolved");
    } finally {
      await reap(fixture);
    }
  });

  it("exits 0 with transport-closed when the IPC channel disconnects during a pending initialize delay", async function () {
    this.timeout(30000);
    let fixture: Fixture | undefined;
    try {
      fixture = startAgent(markerPath, true);
      sendInitialize(fixture);
      await waitForMarker(markerPath, pendingTimer, 5000, "initialize-pending");

      const started = Date.now();
      fixture.child.disconnect();
      const exit = await within(fixture.exited, 5000, "exit after IPC disconnect");
      const elapsed = Date.now() - started;

      assert.strictEqual(exit.code, 0, `exit code was ${String(exit.code)} (signal ${String(exit.signal)})`);
      assert.ok(elapsed < 5000, `exit took ${elapsed} ms`);
      const settled = readMarker(markerPath);
      assert.ok(settled.includes("transport-closed"), "transport-closed marker written");
      assert.ok(!settled.includes("initialize"), "the delayed initialize never resolved");
    } finally {
      await reap(fixture);
    }
  });

  it("stays alive with the transport open during a pending initialize delay", async function () {
    this.timeout(30000);
    let fixture: Fixture | undefined;
    try {
      fixture = startAgent(markerPath, false);
      sendInitialize(fixture);
      await waitForMarker(markerPath, pendingTimer, 5000, "initialize-pending");

      fixture.child.stdin?.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "smoke-session" } })}\n`,
      );
      await waitForMarker(markerPath, lines => lines.includes("session-cancel"), 5000, "session-cancel while initialize is pending");

      assert.strictEqual(fixture.child.exitCode, null, "the agent is still running with an open transport");
      assert.strictEqual(fixture.child.signalCode, null, "the agent was not signalled");
      assert.ok(!readMarker(markerPath).includes("transport-closed"), "no transport-closed marker yet");
    } finally {
      await reap(fixture);
    }
  });
});
