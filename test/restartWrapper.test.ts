// Reset-all restart wrapper and restart hook, driven through fakes: a child that
// cannot be spawned must settle the restart, and a stop request during the reset
// must never fork a new server.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import { LISTENING_MESSAGE, createRestartHook, createWrapper, type Handoff } from "../src/server/restartProcess.js";
import { RESET_RESTART_EXIT_CODE } from "../src/server/resetAll.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


class FakeChild extends EventEmitter {
  killed: string[] = [];
  kill(signal?: string): boolean { this.killed.push(signal ?? "SIGTERM"); return false; }
  send(): boolean { return true; }
}

const HANDOFF: Handoff = { port: 4321, auth: { token: "t".repeat(43) } };

describe("reset-all restart wrapper", () => {
  it("rejects when the replacement process cannot be spawned (error, no exit), and settles once", async () => {
    const child = new FakeChild();
    const exits: number[] = [];
    const wrapper = createWrapper({ forkChild: () => child as unknown as ChildProcess, log: noopLog, exit: (code) => { exits.push(code); } });
    const started = wrapper.start(HANDOFF);
    child.emit("error", new Error("spawn ENOENT"));
    await assert.rejects(started, /spawn ENOENT/);
    // A late exit after the failure must not settle or exit anything again.
    child.emit("exit", 1, null);
    assert.deepEqual(exits, []);
    assert.equal(wrapper.active(), true);
  });
});

describe("reset-all restart wrapper — stop signal", () => {
  function fixture() {
    const child = new FakeChild();
    const exits: number[] = [];
    const lines: string[] = [];
    let failed = 0;
    const wrapper = createWrapper({ forkChild: () => child as unknown as ChildProcess, log: collectLog((line) => { lines.push(line); }), exit: (code) => { exits.push(code); } });
    const started = wrapper.start(HANDOFF).catch(() => { failed++; });
    return { child, exits, lines, wrapper, started, failed: () => failed };
  }
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  it("a stop signal before the new server listens is a clean stop, not a failed restart", async () => {
    const f = fixture();
    f.wrapper.forward("SIGINT");
    assert.deepEqual(f.child.killed, ["SIGINT"]);
    f.child.emit("exit", null, "SIGINT");
    await settle();
    assert.equal(f.failed(), 0, "the restart must not be reported as failed");
    assert.deepEqual(f.exits, [0]);
    assert.deepEqual(f.lines, []);
  });

  it("without a stop signal, a child that dies before listening is still a failed restart", async () => {
    const f = fixture();
    f.child.emit("exit", null, "SIGKILL");
    await settle();
    assert.equal(f.failed(), 1);
    assert.deepEqual(f.exits, []);
  });

  it("a stopped child that was already exiting for another restart ends in a clean stop", async () => {
    const f = fixture();
    f.child.emit("message", { type: LISTENING_MESSAGE });
    await f.started;
    f.wrapper.forward("SIGTERM");
    f.child.emit("exit", RESET_RESTART_EXIT_CODE, null);
    assert.deepEqual(f.exits, [0]);
  });
});

describe("reset-all restart hook", () => {
  const address: AddressInfo = { address: "127.0.0.1", family: "IPv4", port: 4321 };
  function fixture(opts: { stopDuringDispose?: boolean; stopBefore?: boolean; isRestartChild?: boolean } = {}) {
    const log: string[] = [];
    let stopping = opts.stopBefore === true;
    let revoked = false;
    const hook = createRestartHook({
      server: () => ({
        address: () => address,
        authHandoff: () => ({ token: "t".repeat(43), ...(revoked ? { revoked: true as const } : {}) }),
        dispose: async () => {
          log.push("dispose");
          // A logout lands while the listener is closing.
          revoked = true;
          if (opts.stopDuringDispose === true) stopping = true;
        },
      }),
      stopping: () => stopping,
      host: undefined,
      isRestartChild: opts.isRestartChild === true,
      sendRestartToWrapper: async () => { log.push("send"); },
      exit: (code) => { log.push(`exit ${code}`); },
      startWrapper: async (next) => { log.push(`fork ${JSON.stringify(next.auth)}`); },
    });
    return { hook, log };
  }

  it("does not fork when a stop signal arrives while the listener closes", async () => {
    const f = fixture({ stopDuringDispose: true });
    await f.hook();
    assert.deepEqual(f.log, ["dispose"]);
  });

  it("does nothing at all when the stop signal arrived before the restart began", async () => {
    const f = fixture({ stopBefore: true });
    await f.hook();
    assert.deepEqual(f.log, []);
  });

  it("a restart child asked to stop does not exit with the restart code", async () => {
    const f = fixture({ stopDuringDispose: true, isRestartChild: true });
    await f.hook();
    assert.ok(!f.log.some((line) => line.startsWith("exit")), f.log.join(","));
    assert.ok(!f.log.includes("send"));
  });

  it("hands the auth state read after the listener closed (a late logout is carried)", async () => {
    const f = fixture();
    await f.hook();
    assert.equal(f.log.length, 2);
    assert.match(f.log[1]!, /"revoked":true/);
  });

  it("a restart child hands the state to the wrapper and exits with the restart code", async () => {
    const f = fixture({ isRestartChild: true });
    await f.hook();
    assert.deepEqual(f.log, ["dispose", "send", `exit ${RESET_RESTART_EXIT_CODE}`]);
  });
});
