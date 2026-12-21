// FIX-14 (A-8) / CON-8: POSIX retirement must observe captured-group absence on
// a short referenced poll instead of waiting out the 5 s escalation. Deterministic
// cases drive controlled signal outcomes on fake timers; real captured groups prove
// prompt absence, sibling isolation and natural bare-loop exit.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import sinon from "sinon";
import { launchPosix } from "../src/processTree/posix.js";
import { spawnAgent } from "../src/connection/spawn.js";
import type { OwnedProcess, SpawnedAgent } from "../src/connection/spawnTypes.js";
import { RetirementUnconfirmedError } from "../src/processTree/retirement.js";
import { readReadyTree } from "./support/processTreeFixture.js";

const FIXTURE = resolve("dist-test/test/fixtures/processTreeChild.js");
const HOST = resolve("dist-test/test/fixtures/processRetirementHost.js");
const FAKE_TIMERS = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] as const;

function posix(script: string): OwnedProcess {
  return launchPosix({ command: process.execPath, args: ["-e", script] }, process.cwd(), process.env);
}

function tree(role: string): OwnedProcess {
  return launchPosix({ command: process.execPath, args: [FIXTURE, role] }, process.cwd(), process.env);
}

function groupPresent(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function memberAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function assertUnconfirmed(error: unknown, detail: string): true {
  assert.ok(
    error instanceof RetirementUnconfirmedError,
    `expected RetirementUnconfirmedError, got ${String(error)}`,
  );
  assert.ok(error.message.includes(detail), `expected message to include ${detail}`);
  return true;
}

function emergency(agent: OwnedProcess): void {
  if (agent.child.pid === undefined) return;
  try {
    process.kill(-agent.child.pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

/** Reads the fixture's one-line readiness JSON, rejecting on early exit/deadline. */
const readTree = (agent: OwnedProcess): Promise<{ pid: number; grandchild: number }> => readReadyTree(agent);

type Signal = NodeJS.Signals | 0;
type KillCall = { pid: number; signal: Signal };

/** Stubs process.kill with an explicit presence policy; logs every call. `false`
 * means the captured group is absent (ESRCH), the production absence signal. */
function stubSignals(policy: (signal: Signal) => boolean): { calls: KillCall[]; restore(): void } {
  const calls: KillCall[] = [];
  const stub = sinon.stub(process, "kill").callsFake(((pid: number, signal: Signal) => {
    calls.push({ pid, signal });
    if (!policy(signal)) throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    return true;
  }) as typeof process.kill);
  return { calls, restore: () => stub.restore() };
}

describe("POSIX process termination (FIX-14)", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    sinon.restore();
    while (cleanups.length > 0) cleanups.pop()!();
  });

  function owned(agent: OwnedProcess): OwnedProcess {
    cleanups.push(() => emergency(agent));
    return agent;
  }

  describe("real captured groups", () => {
    it("settles promptly once a root-already-exited group disappears", async function () {
      this.timeout(15000);
      const agent = owned(tree("cooperative-exited"));
      const info = await readTree(agent);
      await agent.exited;
      assert.ok(agent.child.pid);
      assert.equal(groupPresent(agent.child.pid), true, "descendants keep the captured group alive after root exit");
      assert.equal(memberAlive(info.grandchild), true, "grandchild still executes");
      const started = Date.now();
      await agent.kill();
      const elapsed = Date.now() - started;
      assert.equal(groupPresent(agent.child.pid), false, "captured group is genuinely absent, not just a zombie");
      assert.ok(elapsed < 2000, `settled on observed absence (${elapsed} ms), not the 5 s escalation`);
    });

    it("retires a single-member group promptly and keeps the ordinary grace available", async function () {
      this.timeout(15000);
      const agent = owned(posix("process.stdin.resume()"));
      assert.ok(agent.child.pid);
      const started = Date.now();
      await agent.kill();
      assert.ok(Date.now() - started < 2000, "single member retires on absence, not escalation");
      assert.equal(groupPresent(agent.child.pid), false);
    });

    it("signals only the captured group; a sibling tree survives", async function () {
      this.timeout(15000);
      const first = owned(posix("process.stdin.resume()"));
      const second = owned(posix("process.stdin.resume()"));
      await first.kill();
      assert.equal(groupPresent(first.child.pid), false, "first group retired");
      assert.equal(groupPresent(second.child.pid), true, "sibling captured group untouched");
    });

    it("lets a bare-loop host settle retirement and exit naturally with its completion marker", async function () {
      this.timeout(15000);
      const host = spawn(process.execPath, [HOST], { stdio: ["ignore", "pipe", "pipe"] });
      cleanups.push(() => { if (host.exitCode === null) host.kill("SIGKILL"); });
      let stdout = "";
      let stderr = "";
      host.stdout!.on("data", (bytes: Buffer) => { stdout += bytes.toString("utf8"); });
      host.stderr!.on("data", (bytes: Buffer) => { stderr += bytes.toString("utf8"); });
      const code = await new Promise<number | null>((resolveExit, reject) => {
        host.once("exit", resolveExit);
        host.once("error", reject);
      });
      assert.equal(code, 0, `host exited cleanly (stderr: ${stderr})`);
      assert.match(stdout, /\{"completed":true\}/, "retirement completion was observed before natural exit");
    });

    it("forces a TERM-resistant captured tree immediately", async function () {
      this.timeout(15000);
      const agent = owned(tree("cooperative"));
      const info = await readTree(agent);
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(memberAlive(info.grandchild), true, "descendants are still executing before force");
      const started = Date.now();
      agent.forceKill();
      await agent.kill();
      assert.ok(Date.now() - started < 2000, `force settled immediately (${Date.now() - started} ms)`);
      const deadline = Date.now() + 2000;
      while (groupPresent(agent.child.pid) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(groupPresent(agent.child.pid), false, "force removed the captured group");
      assert.equal(memberAlive(info.grandchild), false, "TERM-resistant descendant was killed");
    });
  });

  describe("controlled signal outcomes", () => {
    let clock: sinon.SinonFakeTimers;

    beforeEach(() => { clock = sinon.useFakeTimers({ toFake: [...FAKE_TIMERS] }); });

    it("publishes completion before signaling: a reentrant kill shares the identical promise", async () => {
      const agent = owned(posix(""));
      await agent.exited;
      let reentrant: Promise<void> | undefined;
      let retirement: Promise<void> | undefined;
      let absent = false;
      const stubbed = stubSignals((signal) => {
        if (signal === "SIGTERM") {
          reentrant = agent.kill();
          return true;
        }
        return !absent;
      });
      retirement = agent.kill();
      assert.strictEqual(reentrant, retirement, "reentrant call joins the published completion");
      await clock.tickAsync(5000);
      assert.deepStrictEqual(stubbed.calls.slice(-2).map((c) => c.signal), ["SIGKILL", 0]);
      absent = true;
      await clock.tickAsync(100);
      await retirement;
      assert.deepStrictEqual(stubbed.calls.slice(0, 2), [
        { pid: -agent.child.pid!, signal: "SIGTERM" },
        { pid: -agent.child.pid!, signal: 0 },
      ]);
      assert.equal(stubbed.calls.filter((c) => c.signal === "SIGTERM").length, 1, "one TERM only");
      assert.equal(stubbed.calls.filter((c) => c.signal === "SIGKILL").length, 1, "escalation still happens");
    });

    it("observes absence on the 100 ms poll and clears every owned timer and listener", async () => {
      const agent = owned(posix("process.stdin.resume()"));
      let absent = false;
      const stubbed = stubSignals((signal) => (signal === "SIGTERM" ? true : !absent));
      const exitListeners = agent.child.listenerCount("exit");
      let settled = false;
      const retirement = agent.kill();
      void retirement.then(() => { settled = true; });
      await clock.tickAsync(99);
      assert.equal(settled, false, "no absence yet");
      absent = true;
      await clock.tickAsync(1);
      await retirement;
      assert.equal(settled, true);
      assert.equal(stubbed.calls.filter((c) => c.signal === "SIGKILL").length, 0, "absence, not escalation");
      assert.equal(clock.countTimers(), 0, "poll and escalation timers cleared");
      assert.equal(agent.child.listenerCount("exit"), exitListeners, "owned exit listener detached");
    });

    it("keeps the ordinary 5000 ms escalation boundary", async () => {
      const agent = owned(posix(""));
      await agent.exited;
      let absent = false;
      const stubbed = stubSignals(() => !absent);
      let settled = false;
      const retirement = agent.kill();
      void retirement.then(() => { settled = true; });
      await clock.tickAsync(4999);
      assert.equal(settled, false);
      assert.equal(stubbed.calls.filter((c) => c.signal === "SIGKILL").length, 0, "no force before the grace");
      await clock.tickAsync(1);
      assert.deepStrictEqual(stubbed.calls.slice(-2).map((c) => c.signal), ["SIGKILL", 0]);
      absent = true;
      await clock.tickAsync(100);
      await retirement;
      assert.equal(stubbed.calls.filter((c) => c.signal === "SIGKILL").length, 1, "force at 5000 ms");
      assert.equal(clock.countTimers(), 0);
    });

    it("settles once when exit, poll and escalation callbacks coincide", async () => {
      const agent = owned(posix(""));
      await agent.exited;
      let absent = false;
      const stubbed = stubSignals(() => !absent);
      let settlements = 0;
      const retirement = agent.kill();
      void retirement.then(() => { settlements += 1; });
      await clock.tickAsync(5000);
      assert.deepStrictEqual(stubbed.calls.slice(-2).map((c) => c.signal), ["SIGKILL", 0]);
      absent = true;
      await clock.tickAsync(100);
      await retirement;
      assert.equal(settlements, 1, "exactly one settlement");
      assert.strictEqual(agent.kill(), retirement, "completion identity unchanged");
      assert.equal(clock.countTimers(), 0);
    });

    it("keeps ownership after root exit while the captured group remains", async () => {
      const agent = owned(posix("setTimeout(() => process.exit(0), 30)"));
      let absent = false;
      stubSignals((signal) => (signal === "SIGTERM" ? true : !absent));
      const retirement = agent.kill();
      await agent.exited;
      let settled = false;
      void retirement.then(() => { settled = true; });
      await clock.tickAsync(300);
      assert.equal(settled, false, "root exit alone must not complete retirement");
      absent = true;
      await clock.tickAsync(100);
      await retirement;
    });

    it("rejects a non-ESRCH TERM failure and releases resources", async () => {
      const agent = owned(posix("process.stdin.resume()"));
      const failure = Object.assign(new Error("permission denied"), { code: "EPERM" });
      const stub = sinon.stub(process, "kill").throws(failure);
      const exitListeners = agent.child.listenerCount("exit");
      await assert.rejects(agent.kill(), (error) => assertUnconfirmed(error, "permission denied"));
      assert.equal(stub.callCount, 1, "no parent-only fallback signal");
      assert.equal(clock.countTimers(), 0);
      assert.equal(agent.child.listenerCount("exit"), exitListeners);
    });

    it("rejects a non-ESRCH absence-check failure and releases resources", async () => {
      const agent = owned(posix("process.stdin.resume()"));
      const failure = Object.assign(new Error("permission denied"), { code: "EPERM" });
      stubSignals((signal) => {
        if (signal === "SIGTERM") return true;
        throw failure;
      });
      await assert.rejects(agent.kill(), (error) => assertUnconfirmed(error, "permission denied"));
      assert.equal(clock.countTimers(), 0);
    });

    it("rejects a non-ESRCH escalation failure and releases resources", async () => {
      const agent = owned(posix(""));
      await agent.exited;
      const failure = Object.assign(new Error("permission denied"), { code: "EPERM" });
      stubSignals((signal) => {
        if (signal === "SIGKILL") throw failure;
        return true;
      });
      const rejection = assert.rejects(agent.kill(), (error) => assertUnconfirmed(error, "permission denied"));
      await clock.tickAsync(5000);
      await rejection;
      assert.equal(clock.countTimers(), 0);
    });

    it("resolves when no pid was captured", async () => {
      const agent = owned(launchPosix(
        { command: "schaltpult-fixture-missing-command" },
        process.cwd(),
        process.env,
      ));
      agent.exited.catch(() => { /* launch failure is reported through exited */ });
      await agent.kill();
      assert.equal(clock.countTimers(), 0);
    });
  });

  // --- FIX-15: required synchronous force shares the published completion ---

  describe("synchronous force", () => {
    let clock: sinon.SinonFakeTimers;

    beforeEach(() => { clock = sinon.useFakeTimers({ toFake: [...FAKE_TIMERS] }); });

    it("forces a not-yet-retiring owner with one SIGKILL and schedules no grace", async () => {
      const agent = owned(posix(""));
      await agent.exited;
      const stubbed = stubSignals((signal) => signal === "SIGKILL");
      agent.forceKill();
      const retirement = agent.kill();
      assert.deepStrictEqual(stubbed.calls, [
        { pid: -agent.child.pid!, signal: "SIGKILL" },
        { pid: -agent.child.pid!, signal: 0 },
      ], "force delivers KILL synchronously without an ordinary TERM");
      assert.equal(stubbed.calls.filter((c) => c.signal === "SIGTERM").length, 0);
      assert.equal(clock.countTimers(), 0, "force before kill schedules no grace");
      await retirement;
      assert.strictEqual(agent.kill(), retirement, "repeated kill keeps completion identity");
      agent.forceKill();
      assert.equal(stubbed.calls.filter((c) => c.signal === "SIGKILL").length, 1, "settled force is inert");
      assert.equal(stubbed.calls.length, 2);
      assert.equal(clock.countTimers(), 0);
    });

    it("waits for captured-group absence after root exit during force", async () => {
      const agent = owned(posix("process.stdin.resume()"));
      let present = true;
      stubSignals((signal) => signal === "SIGKILL" || present);
      const listeners = agent.child.listenerCount("exit");
      agent.forceKill();
      const completion = agent.kill();
      let settlements = 0;
      void completion.then(() => { settlements++; });
      agent.child.emit("exit", null, "SIGKILL");
      await clock.tickAsync(300);
      assert.equal(settlements, 0, "root exit does not prove group absence");
      present = false;
      await clock.tickAsync(100);
      await completion;
      assert.equal(settlements, 1);
      assert.equal(clock.countTimers(), 0);
      assert.equal(agent.child.listenerCount("exit"), listeners - 1, "synthetic exit consumes the child once-listener");
    });

    it("rejects an unconfirmed force without an exit or absent group", async () => {
      const agent = owned(posix("process.stdin.resume()"));
      stubSignals(() => true);
      const listeners = agent.child.listenerCount("exit");
      agent.forceKill();
      const completion = agent.kill();
      const rejection = assert.rejects(completion, /unconfirmed force settlement.*group/);
      await clock.tickAsync(1000);
      await rejection;
      assert.equal(clock.countTimers(), 0);
      assert.equal(agent.child.listenerCount("exit"), listeners);
    });

    it("treats a root exit with an unreaped member as unconfirmed until the force bound", async () => {
      const agent = owned(posix("process.stdin.resume()"));
      const stubbed = stubSignals(() => true);
      agent.forceKill();
      const completion = agent.kill();
      const rejection = assert.rejects(completion, /unconfirmed force settlement.*group/);
      agent.child.emit("exit", null, "SIGKILL");
      await clock.tickAsync(999);
      assert.equal(clock.countTimers(), 2, "presence keeps poll and deadline active");
      await clock.tickAsync(1);
      await rejection;
      assert.ok(stubbed.calls.some((call) => call.signal === 0));
      assert.equal(clock.countTimers(), 0);
    });

    it("propagates a force presence-check error and releases resources", async () => {
      const agent = owned(posix("process.stdin.resume()"));
      const failure = Object.assign(new Error("permission denied"), { code: "EPERM" });
      const listeners = agent.child.listenerCount("exit");
      stubSignals((signal) => {
        if (signal === 0) throw failure;
        return true;
      });
      agent.forceKill();
      await assert.rejects(agent.kill(), (error) => assertUnconfirmed(error, "permission denied"));
      assert.equal(clock.countTimers(), 0);
      assert.equal(agent.child.listenerCount("exit"), listeners);
    });

    it("keeps the post-force deadline referenced while the group remains present", async () => {
      const agent = owned(posix("process.stdin.resume()"));
      stubSignals(() => true);
      const original = globalThis.setTimeout;
      const captured: NodeJS.Timeout[] = [];
      const capture = sinon.stub(globalThis, "setTimeout").callsFake(((...args: Parameters<typeof setTimeout>) => {
        const timer = original(...args);
        if (args[1] === 1000) captured.push(timer);
        return timer;
      }) as typeof setTimeout);
      try {
        agent.forceKill();
        const completion = agent.kill();
        assert.equal(captured.length, 1);
        assert.equal(captured[0]!.hasRef(), true);
        const rejection = assert.rejects(completion, /unconfirmed force settlement/);
        await clock.tickAsync(1000);
        await rejection;
        assert.equal(clock.countTimers(), 0);
      } finally {
        capture.restore();
      }
    });

    it("escalates an in-flight retirement immediately and cancels its grace", async () => {
      const agent = owned(posix("process.stdin.resume()"));
      let absent = false;
      const stubbed = stubSignals((signal) => (signal === "SIGTERM" ? true : !absent));
      const retirement = agent.kill();
      assert.equal(stubbed.calls.filter((c) => c.signal === "SIGTERM").length, 1);
      assert.ok(clock.countTimers() > 0, "ordinary grace is pending");
      agent.forceKill();
      assert.equal(stubbed.calls.filter((c) => c.signal === "SIGKILL").length, 1, "force delivers KILL synchronously");
      assert.equal(clock.countTimers(), 2, "force owns an absence poll and bounded deadline");
      agent.child.emit("exit", null, "SIGKILL");
      let settled = false;
      void retirement.then(() => { settled = true; });
      await clock.tickAsync(0);
      assert.equal(settled, false, "exit while group remains present is not retirement");
      absent = true;
      await clock.tickAsync(100);
      await retirement;
      await clock.tickAsync(6000);
      assert.equal(stubbed.calls.filter((c) => c.signal === "SIGKILL").length, 1, "no grace escalation after force");
      assert.strictEqual(agent.kill(), retirement);
      assert.equal(clock.countTimers(), 0);
    });

    it("rejects the shared completion on a synchronous SIGKILL failure", async () => {
      const agent = owned(posix("process.stdin.resume()"));
      const failure = Object.assign(new Error("permission denied"), { code: "EPERM" });
      sinon.stub(process, "kill").throws(failure);
      agent.forceKill();
      const retirement = agent.kill();
      await assert.rejects(retirement, (error) => assertUnconfirmed(error, "permission denied"));
      assert.equal(clock.countTimers(), 0, "failed force owns no timer");
      agent.forceKill();
      await assert.rejects(
        retirement,
        (error) => assertUnconfirmed(error, "permission denied"),
        "repeated force is inert",
      );
    });

    it("keeps a force-only rejection observable without an unhandled rejection", async () => {
      const agent = owned(posix("process.stdin.resume()"));
      const failure = Object.assign(new Error("permission denied"), { code: "EPERM" });
      sinon.stub(process, "kill").throws(failure);
      const unhandled: unknown[] = [];
      const onUnhandled = (error: unknown): void => { unhandled.push(error); };
      process.on("unhandledRejection", onUnhandled);
      try {
        agent.forceKill();
        await new Promise((r) => setImmediate(r));
        assert.deepEqual(unhandled, [], "void force cannot leak an unobserved rejection");
        await assert.rejects(agent.kill(), (error) => assertUnconfirmed(error, "permission denied"));
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    });

    it("treats an ESRCH force as absence and resolves the shared completion", async () => {
      const agent = owned(posix("process.stdin.resume()"));
      const stubbed = stubSignals(() => false);
      agent.forceKill();
      await agent.kill();
      assert.deepStrictEqual(stubbed.calls, [
        { pid: -agent.child.pid!, signal: "SIGKILL" },
      ], "absence is not retried");
      assert.equal(clock.countTimers(), 0);
    });

  });

  describe("force delegation and retirement observer", () => {
    function spawnReal(onRetired?: () => void): SpawnedAgent {
      const agent = spawnAgent(
        { command: process.execPath, args: ["-e", "process.stdin.resume()"] },
        process.cwd(),
        { baseEnv: process.env, onRetired },
      );
      cleanups.push(() => emergency(agent));
      return agent;
    }

    it("delegates force synchronously and keeps one returned owner handle", async () => {
      const agent = spawnReal();
      agent.forceKill();
      const retirement = agent.kill();
      assert.strictEqual(agent.kill(), retirement, "kill keeps the force-owned completion");
      const info = await agent.exited;
      assert.strictEqual(info.signal, "SIGKILL");
      await retirement;
    });

    it("retires the observer exactly once when owned retirement fulfills", async () => {
      let retired = 0;
      const agent = spawnReal(() => { retired += 1; });
      const retirement = agent.kill();
      assert.equal(retired, 0, "observation is attached at initiation, not fired eagerly");
      await retirement;
      await new Promise((r) => setImmediate(r));
      assert.equal(retired, 1);
      await agent.kill();
      agent.forceKill();
      await new Promise((r) => setImmediate(r));
      assert.equal(retired, 1, "repeated kill and force stay single-shot");
    });

    it("retains the observer when owned retirement rejects without proof of absence", async () => {
      let retired = 0;
      const agent = spawnReal(() => { retired += 1; });
      const failure = Object.assign(new Error("permission denied"), { code: "EPERM" });
      sinon.stub(process, "kill").throws(failure);
      agent.forceKill();
      const retirement = agent.kill();
      await assert.rejects(retirement, (error) =>
        error instanceof RetirementUnconfirmedError
        && error.message.includes("permission denied"));
      await new Promise((r) => setImmediate(r));
      assert.equal(retired, 0, "an unproven rejection must not release ownership");
      agent.forceKill();
      await new Promise((r) => setImmediate(r));
      assert.equal(retired, 0);
    });

    it("does not release a still-present group when force settlement is unconfirmed", async () => {
      let retired = 0;
      const agent = spawnReal(() => { retired++; });
      assert.ok(agent.child.pid);
      const group = -agent.child.pid;
      const realKill = process.kill.bind(process);
      sinon.stub(process, "kill").callsFake(((pid: number, signal?: NodeJS.Signals | 0) => {
        if (pid === group && signal === "SIGKILL") {
          return true;
        }
        if (pid === group && signal === 0) return true;
        return realKill(pid, signal);
      }) as typeof process.kill);
      agent.forceKill();
      await assert.rejects(agent.kill(), /unconfirmed force settlement/);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(retired, 0, "an unconfirmed live group must remain acquired");
    });

    it("never retires the observer for root exit alone", async () => {
      let retired = 0;
      const agent = spawnAgent(
        { command: process.execPath, args: ["-e", "setTimeout(() => process.exit(0), 30)"] },
        process.cwd(),
        { baseEnv: process.env, onRetired: () => { retired += 1; } },
      );
      cleanups.push(() => emergency(agent));
      await agent.exited;
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(retired, 0, "root exit alone is not owned retirement");
    });

    it("contains a throwing observer without an unhandled rejection", async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (error: unknown): void => { unhandled.push(error); };
      process.on("unhandledRejection", onUnhandled);
      try {
        const agent = spawnReal(() => { throw new Error("observer failure"); });
        const retirement = agent.kill();
        await retirement;
        await new Promise((r) => setImmediate(r));
        assert.deepEqual(unhandled, [], "observer errors are contained");
        assert.strictEqual(agent.kill(), retirement, "returned owner identity is unchanged");
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    });

    it("retires the observer once when force initiates owned retirement", async () => {
      let retired = 0;
      const agent = spawnReal(() => { retired += 1; });
      agent.forceKill();
      assert.equal(retired, 0, "force attaches observation before settlement");
      await agent.kill();
      await new Promise((r) => setImmediate(r));
      assert.equal(retired, 1);
    });
  });
});
