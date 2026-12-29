// 40-15-02: server-owned process lifetime. Shutdown initiates ordinary kill
// for EVERY acquired owner synchronously before any await, drains to real
// confirmation under one bounded deadline, and reports unconfirmed ownership
// truthfully — never a clean result while an owner is still alive.
import assert from "node:assert/strict";
import { createConnection } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShutdownCoordinator } from "../src/server/projects.js";
import { startStandalone } from "../src/server/server.js";
import { lockStateDir } from "../src/server/stateDirLock.js";
import { createProcessOwnership, type ProcessOwner } from "../src/host/processOwnership.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { noopLog, type Log } from "../src/util/log.js";
import { sinkLog } from "./support/recordingLog.js";

function makeOwnership() {
  const log: string[] = [];
  return { log, ownership: createProcessOwnership({ log: sinkLog(line => log.push(line)) }) };
}

function owner(
  log: string[],
  behaviour: { onKill?: () => void; onForce?: () => void; hangKill?: boolean; hangForce?: boolean } = {},
): ProcessOwner {
  return {
    kill: async () => {
      log.push("kill");
      behaviour.onKill?.();
      if (behaviour.hangKill) await new Promise<void>(() => {});
    },
    forceKill: () => {
      log.push("force");
      behaviour.onForce?.();
      if (behaviour.hangForce) return;
    },
  };
}

const unit = (log: string[], id: string, opts: { hangShutdown?: boolean; dispose?: () => void } = {}) => ({
  shutdown: () => {
    log.push(`shutdown:${id}`);
    return opts.hangShutdown ? new Promise<void>(() => {}) : Promise.resolve();
  },
  dispose: () => { opts.dispose?.(); },
});

describe("createShutdownCoordinator (40-15, T-40-32)", () => {
  it("an empty inventory succeeds explicitly", async () => {
    const { ownership, log } = makeOwnership();
    const shutdown = createShutdownCoordinator({ ownership, units: () => [], log: sinkLog(line => log.push(line)), budgetMs: 50 });
    const result = await shutdown();
    assert.deepEqual(
      { confirmed: result.confirmed, initiated: result.initiated, unconfirmed: result.unconfirmed, projects: result.projects },
      { confirmed: true, initiated: 0, unconfirmed: 0, projects: 0 },
    );
  });

  it("starts every acquired owner's kill synchronously, before any unit await", async () => {
    const { ownership, log } = makeOwnership();
    const a = owner(log, { onKill: () => ownership.release(a) });
    ownership.acquire(a);
    const shutdown = createShutdownCoordinator({
      ownership,
      units: () => [unit(log, "p1", { hangShutdown: true })],
      log: sinkLog(line => log.push(line)),
      budgetMs: 50,
    });
    const running = shutdown();
    // No await yet: both initiations already happened in this tick.
    assert.ok(log.includes("kill"));
    assert.ok(log.includes("shutdown:p1"));
    // Unblock the unit so the drain can finish.
    const result = await Promise.race([running.then(() => "done"), new Promise<string>(r => setTimeout(() => r("timeout"), 500))]);
    assert.equal(result, "done");
    assert.equal(ownership.size(), 0);
  });

  it("the shared deadline force-sweeps a stubborn owner and then confirms", async () => {
    const { ownership, log } = makeOwnership();
    const stubborn = owner(log, { hangKill: true, onForce: () => ownership.release(stubborn) });
    ownership.acquire(stubborn);
    const result = await createShutdownCoordinator({ ownership, units: () => [], log: sinkLog(line => log.push(line)), budgetMs: 20 })();
    assert.ok(log.includes("force"));
    assert.equal(result.confirmed, true);
  });

  it("an owner force cannot retire stays tracked and is reported unconfirmed", async () => {
    const { ownership, log } = makeOwnership();
    const alive = owner(log, { hangKill: true, hangForce: true });
    ownership.acquire(alive);
    const shutdown = createShutdownCoordinator({ ownership, units: () => [], log: sinkLog(line => log.push(line)), budgetMs: 20 });
    const result = await shutdown();
    assert.equal(result.confirmed, false);
    assert.equal(result.initiated, 1);
    assert.equal(result.unconfirmed, 1);
    assert.equal(ownership.size(), 1);
    // A second shutdown call joins the same completion — never a second kill.
    assert.equal(await shutdown(), result);
    ownership.release(alive);
  });

  it("retires owners across multiple projects and coincident-looking identities", async () => {
    const { ownership, log } = makeOwnership();
    const a = owner(log, { onKill: () => ownership.release(a) });
    const b = owner(log, { onKill: () => ownership.release(b) });
    ownership.acquire(a);
    ownership.acquire(b);
    const disposed: string[] = [];
    const result = await createShutdownCoordinator({
      ownership,
      units: () => [
        unit(log, "same", { dispose: () => disposed.push("a") }),
        unit(log, "same", { dispose: () => disposed.push("b") }),
      ],
      log: sinkLog(line => log.push(line)),
      budgetMs: 200,
    })();
    assert.equal(result.confirmed, true);
    assert.equal(result.projects, 2);
    assert.deepEqual(disposed.sort(), ["a", "b"]);
    assert.ok(log.filter(line => line === "kill").length >= 2);
  });

  it("retires a real acquired child even though no chat ever registered", async () => {
    // The real acquisition port: a live POSIX process group acquired at spawn
    // and never released (setup-throw / later retirement unconfirmed). Shutdown
    // must still find it through the ownership inventory.
    const ports = createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" });
    const deps = ports.createHostDeps("setup-throw", "project-real", "chat-real");
    const spawned = deps.spawnAgent({ command: process.execPath, args: ["-e", "process.stdin.resume()"] }, process.cwd());
    const pid = spawned.child.pid;
    assert.ok(pid !== undefined);
    assert.equal(ports.ownership.size(), 1);
    try {
      const result = await createShutdownCoordinator({
        ownership: ports.ownership,
        units: () => [],
        log: noopLog,
        budgetMs: 3000,
      })();
      assert.equal(result.confirmed, true, `unconfirmed: ${result.unconfirmed}`);
      assert.equal(ports.ownership.size(), 0);
      assert.throws(() => process.kill(pid!, 0), (error: NodeJS.ErrnoException) => error.code === "ESRCH");
    } finally {
      try { spawned.forceKill(); } catch { /* already retired */ }
    }
  });
});

describe("server shutdown", () => {
  it("waits for every document although one cannot be written, and logs that one", async () => {
    const runtime = await startIsolatedStandalone({ port: 0 });
    const { error } = console;
    const lines: string[] = [];
    try {
      runtime.server.messageDismissals.flush = () => Promise.reject(new Error("disk full"));
      console.error = (line: string) => { lines.push(line); };
      const result = await runtime.server.shutdown();
      assert.equal(result.confirmed, true);
      assert.equal(lines.filter(line => line.includes("disk full")).length, 1);
    } finally {
      console.error = error;
      await runtime.dispose();
    }
  });

  it("closes the listener, its channels and the lock when a start fails after listen", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-post-listen-"));
    const options = { port: 0, host: "", config: { kind: "path" as const, path: join(stateDir, "agents.json") }, stateDir };
    const lines: string[] = [];
    const { error } = console;
    console.error = (line: unknown) => { lines.push(String(line)); };
    try {
      await assert.rejects(startStandalone(options), /Invalid URL/);
    } finally {
      console.error = error;
    }
    try {
      const match = lines.join("\n").match(/server: listening \([^\n]*\bport=(\d+)/);
      const port = Number(match?.[1]);
      assert.ok(Number.isInteger(port) && port > 0, `the listener logged its port: ${lines.join("\n")}`);
      const connects = (host: string): Promise<boolean> => new Promise((resolve) => {
        const socket = createConnection({ host, port });
        socket.once("connect", () => { socket.destroy(); resolve(true); });
        socket.once("error", () => { socket.destroy(); resolve(false); });
      });
      assert.equal(await connects("127.0.0.1") || await connects("::1"), false, "the listening socket is closed");
      (await lockStateDir(stateDir, noopLog))();
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });
});
