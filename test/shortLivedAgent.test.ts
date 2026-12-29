// Shared short-lived discovery agent lifecycle: owned retirement ordering and
// the spawn -> stderr/exit observation -> connect attempt shell.

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import type { ExitInfo, SpawnedAgent } from "../src/connection/spawnTypes.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import type { NegotiatedProtocol, ProtocolVersion } from "../src/domain/agentProtocol.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog } from "../src/util/log.js";
import { createShortLivedAgent, createShortLivedAttempt, observeShortLivedExit } from "../src/discovery/shortLivedAgent.js";

const negotiated = (version: ProtocolVersion = 1): NegotiatedProtocol => ({ version, fellBackFromV2: false });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fakeProcess(options: {
  exitComplete?: boolean;
  crashed?: boolean;
  exited?: Promise<ExitInfo>;
} = {}) {
  const stderr: Array<(line: string) => void> = [];
  const crash: Array<(info: { code: number | null; signal: NodeJS.Signals | null; stderr: string }) => void> = [];
  const clean: Array<(info: { code: number | null; signal: NodeJS.Signals | null; stderr: string }) => void> = [];
  const complete: Array<(info: { code: number | null; signal: NodeJS.Signals | null; stderr: string }) => void> = [];
  const exited = options.exited ?? new Promise<ExitInfo>(() => {});
  const process: SpawnedAgent = {
    child: {} as ChildProcess,
    mechanism: "posix",
    exited,
    kill: async () => {},
    forceKill() {},
    onStderrLine(cb) { stderr.push(cb); },
    onCrash(cb) { crash.push(cb); },
    onCleanExit(cb) { clean.push(cb); },
    ...(options.exitComplete === false ? {} : { onExitComplete(cb) { complete.push(cb); } }),
  };
  return {
    process,
    emitStderr: (line: string) => { for (const cb of stderr) cb(line); },
    emitCrash: (info: { code: number | null; signal: NodeJS.Signals | null; stderr: string }) => {
      for (const cb of crash) cb(info);
    },
    emitClean: (info: { code: number | null; signal: NodeJS.Signals | null; stderr: string }) => {
      for (const cb of clean) cb(info);
    },
    emitComplete: (info: { code: number | null; signal: NodeJS.Signals | null; stderr: string }) => {
      for (const cb of complete) cb(info);
    },
  };
}

describe("createShortLivedAgent retirement", () => {
  it("revokes authority, closes the transport and kills the process in owned-retirement order", async () => {
    const calls: string[] = [];
    const process = {
      exited: Promise.resolve({ code: 0, signal: null }),
      kill: async () => { calls.push("kill"); },
      forceKill() {},
    } as unknown as SpawnedAgent;
    const tracked: Promise<void>[] = [];
    const agent = createShortLivedAgent({
      process,
      connection: { close: () => { calls.push("close"); } },
      reason: "discovery",
      onRevoke: () => { calls.push("revoke"); },
      onConnectionClosed: () => { calls.push("closed"); },
      track: (completion) => { tracked.push(completion); },
      log: noopLog,
    });
    const completion = agent.retire();
    assert.strictEqual(tracked[0], completion, "the completion is tracked before it settles");
    await completion;
    assert.deepEqual(calls, ["revoke", "close", "closed", "kill"]);
  });

  it("retires cleanly when no process or connection was acquired", async () => {
    const tracked: Promise<void>[] = [];
    await createShortLivedAgent({
      reason: "shutdown",
      track: (completion) => { tracked.push(completion); },
      log: noopLog,
    }).retire();
    assert.strictEqual(tracked.length, 1);
  });
});

describe("createShortLivedAttempt", () => {
  it("guards before spawn and wires stderr redaction, connect and initialize in order", async () => {
    const events: string[] = [];
    const spawned = fakeProcess();
    const connection = { peer: {} as AcpPeer, close: () => {} };
    const init = { protocolVersion: 1 } as InitializeResult;
    const exited = deferred<ExitInfo>();

    const refused = (() => {
      try {
        createShortLivedAttempt({
          agentName: "agent",
          guard: () => { throw new Error("late"); },
          spawn: () => { events.push("spawn"); return spawned.process; },
          redact: (line) => line,
          stderr: () => {},
          onProcess: () => {},
          connect: () => { events.push("connect"); return connection; },
          onConnection: () => {},
          exit: {
            onExitRejected: "fail",
            crashCallbacks: true,
            terminal: () => {},
            exitWithoutComplete: () => {},
            exitError: () => {},
          },
          initialize: async () => init,
          discard: () => {},
          negotiated: negotiated(),
        });
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    assert.match(String(refused), /late/);
    assert.strictEqual(events.length, 0, "the guard runs before any spawn");

    let stderrLine: string | undefined;
    const attempt = createShortLivedAttempt({
      agentName: "agent",
      spawn: () => { events.push("spawn"); return spawned.process; },
      redact: (line) => `R(${line})`,
      stderr: (line) => { events.push("stderr-callback"); stderrLine = line; },
      onProcess: () => { events.push("process"); },
      connect: (child, name, version) => {
        assert.strictEqual(child, spawned.process.child);
        assert.strictEqual(name, "agent");
        assert.deepEqual(version, negotiated(2));
        events.push("connect");
        return connection;
      },
      onConnection: () => { events.push("connection"); },
      exit: {
        onExitRejected: "fail",
        crashCallbacks: true,
        terminal: () => {},
        exitWithoutComplete: () => {},
        exitError: () => {},
      },
      initialize: async (conn, version) => {
        assert.strictEqual(conn, connection);
        assert.deepEqual(version, negotiated(2));
        events.push("initialize");
        return init;
      },
      discard: ({ process, connection: closed }) => {
        assert.strictEqual(process, spawned.process);
        assert.strictEqual(closed, connection);
        events.push("discard");
      },
      negotiated: negotiated(2),
    });
    assert.deepEqual(events, ["spawn", "process", "connect", "connection"]);
    assert.strictEqual(attempt.hasExitComplete, true);
    spawned.emitStderr("secret");
    assert.strictEqual(stderrLine, "R(secret)");
    assert.strictEqual(await attempt.initialize(), init);
    await attempt.discard();
    assert.deepEqual(events, ["spawn", "process", "connect", "connection", "stderr-callback", "initialize", "discard"]);
  });

  it("observes onExitComplete without the exited fallback", async () => {
    const spawned = fakeProcess();
    const exited = deferred<ExitInfo>();
    const seen: string[] = [];
    const { hasExitComplete } = observeShortLivedExit({ ...spawned.process, exited: exited.promise }, {
      onExitRejected: "fail",
      crashCallbacks: true,
      terminal: () => { seen.push("terminal"); },
      exitWithoutComplete: () => { seen.push("exited"); },
      exitError: () => { seen.push("error"); },
    });
    assert.strictEqual(hasExitComplete, true);
    spawned.emitComplete({ code: 0, signal: null, stderr: "" });
    exited.resolve({ code: 0, signal: null });
    await Promise.resolve();
    assert.deepEqual(seen, ["terminal"]);
  });

  it("observes crash callbacks and the exited fallback when onExitComplete is absent", async () => {
    const spawned = fakeProcess({ exitComplete: false });
    const exited = deferred<ExitInfo>();
    const seen: string[] = [];
    observeShortLivedExit({ ...spawned.process, exited: exited.promise }, {
      onExitRejected: "fail",
      crashCallbacks: true,
      terminal: () => { seen.push("terminal"); },
      exitWithoutComplete: (info) => { seen.push(`exited:${info?.code}`); },
      exitError: () => { seen.push("error"); },
    });
    spawned.emitCrash({ code: 1, signal: null, stderr: "boom" });
    exited.resolve({ code: 0, signal: null });
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(seen, ["terminal", "exited:0"]);
  });

  it("reports a rejected exited through the policy: fail only, or terminal then error", async () => {
    const failExited = deferred<ExitInfo>();
    const failSeen: string[] = [];
    observeShortLivedExit(
      { ...fakeProcess({ exitComplete: false }).process, exited: failExited.promise },
      {
        onExitRejected: "fail",
        crashCallbacks: false,
        terminal: () => { failSeen.push("terminal"); },
        exitWithoutComplete: () => { failSeen.push("exited"); },
        exitError: () => { failSeen.push("error"); },
      },
    );
    failExited.reject(new Error("launch failed"));
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(failSeen, ["error"]);

    const terminalExited = deferred<ExitInfo>();
    const terminalSeen: string[] = [];
    observeShortLivedExit(
      { ...fakeProcess({ exitComplete: false }).process, exited: terminalExited.promise },
      {
        onExitRejected: "terminal",
        crashCallbacks: false,
        terminal: () => { terminalSeen.push("terminal"); },
        exitWithoutComplete: () => { terminalSeen.push("exited"); },
        exitError: () => { terminalSeen.push("error"); },
      },
    );
    terminalExited.reject(new Error("launch failed"));
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(terminalSeen, ["exited", "error"]);
  });
});
