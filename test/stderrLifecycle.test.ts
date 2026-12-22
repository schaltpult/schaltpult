import { testV1Peer } from "./support/testInitialize.js";
// Stderr lifecycle (CR-04/CR-05): streaming UTF-8 decode through the real
// production spawnAgent listener wired into the real aggregate + renderer,
// and exit classification at the process diagnostic boundary. Deterministic
// byte fragmentation is injected directly on the owned child's stderr stream —
// no OS chunk coalescing, no platform signal requirements.

import assert from "node:assert";
import type { ChildProcess } from "node:child_process";
import sinon from "sinon";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import { spawnAgent } from "../src/connection/spawn.js";
import type { CrashInfo, SpawnedAgent } from "../src/connection/spawnTypes.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import { renderer, type Element } from "./support/fakeDom.js";
import { settle } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";

// --- Fixture: real spawnAgent child wired through the real aggregate ---


/** Emergency group kill for a detached fixture; ESRCH is already gone. */
function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

async function waitFor(pred: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("waitFor timeout");
    await new Promise(r => setTimeout(r, 10));
  }
}

type Fixture = {
  phase: () => string;
  spawned: SpawnedAgent;
  readiness: Readiness;
  events: string[]; // ordered "line:<text>" / "crash:<code>" evidence
  lines: string[];
  crashes: CrashInfo[];
  envelopes: OutEnvelope[];
  rows(): Element[];
  inject(buf: Buffer): void;
  dispose(): Promise<void>;
};

/** Child-owned stdout handshake: a marker is emitted only after the child has
 * installed its TERM handler, so kill ordering follows observed readiness rather
 * than elapsed parent time. */
type Readiness = {
  waitFor(marker: string): Promise<void>;
  dispose(): void;
};

function observeReadiness(child: ChildProcess): Readiness {
  let text = "";
  let terminal: Error | undefined;
  const waiters = new Set<{ marker: string; resolve: () => void; reject: (error: Error) => void }>();
  const fail = (error: Error): void => {
    terminal ??= error;
    for (const waiter of [...waiters]) {
      waiters.delete(waiter);
      waiter.reject(error);
    }
  };
  const onData = (bytes: Buffer): void => {
    text += bytes.toString("utf8");
    for (const waiter of [...waiters]) {
      if (!text.includes(waiter.marker)) continue;
      waiters.delete(waiter);
      waiter.resolve();
    }
  };
  const onEnd = () => fail(new Error("fixture stdout ended before readiness"));
  const onError = (error: Error) => fail(error);
  const onExit = () => fail(new Error("fixture exited before readiness"));
  child.stdout?.on("data", onData);
  child.stdout?.once("end", onEnd);
  child.once("error", onError);
  child.once("exit", onExit);
  return {
    waitFor(marker) {
      if (text.includes(marker)) return Promise.resolve();
      if (terminal) return Promise.reject(terminal);
      return new Promise<void>((resolve, reject) => { waiters.add({ marker, resolve, reject }); });
    },
    dispose() {
      waiters.clear();
      child.stdout?.off("data", onData);
      child.stdout?.off("end", onEnd);
      child.off("error", onError);
      child.off("exit", onExit);
    },
  };
}

async function startReal(script: string): Promise<Fixture> {
  let wired: ReturnType<typeof createChatAggregate> | undefined;
  const spawned = spawnAgent(
    { command: process.execPath, args: ["-e", script] },
    process.cwd(),
    { baseEnv: process.env },
  );
  // Attached immediately after spawn so a fast child cannot outrun the handshake.
  const readiness = observeReadiness(spawned.child);
  try {
    const events: string[] = [];
    const lines: string[] = [];
    const crashes: CrashInfo[] = [];
    const envelopes: OutEnvelope[] = [];
    const dom = renderer();
    spawned.onStderrLine(l => { events.push(`line:${l}`); lines.push(l); });
    spawned.onCrash(info => { events.push(`crash:${info.code}:${info.signal}`); crashes.push(info); });
    const chat = createChatAggregate({ agentDefinition: { command: "real" }, cwd: "/ws", chatId: "c", deps: {
      spawnAgent: () => spawned,
      createConnection: () => ({ peer: testV1Peer({} as never), close() {} }),
      initialize: async () => ({}) as unknown as InitializeResult,
      isAuthIntent: () => false,
      isAuthRequired: () => false, log: noopLog, onStateChange() {},
      emit: envelope => {
        const copy = structuredClone(envelope);
        envelopes.push(copy); dom.receive({ t: "op", ...copy });
      },
    } });
    wired = chat;
    await chat.start();
    return {
      spawned, readiness, events, lines, crashes, envelopes,
      rows: () => dom.rows(),
      phase: () => chat.state().lifecycle.phase,
      inject: (buf: Buffer) => spawned.child.stderr?.emit("data", buf),
      dispose: async () => { readiness.dispose(); await chat.dispose(); },
    };
  } catch (err) {
    // A live `stdin.resume()` child outlives a failed setup and keeps the
    // mocha event loop alive forever — never leak it past this function.
    readiness.dispose();
    try { await wired?.dispose(); } catch { /* best effort; kill below is the backstop */ }
    await spawned.kill();
    throw err;
  }
}

describe("stderr lifecycle", () => {
  it("preserves one split UTF-8 stderr line through the production listener, aggregate and renderer", async function () {
    this.timeout(10000);
    const f = await startReal("process.stdin.resume()");
    try {
      // € = E2 82 AC, split after the first byte, terminated by one \n.
      f.inject(Buffer.from([0xe2]));
      f.inject(Buffer.from([0x82, 0xac, 0x0a]));
      await settle();
      assert.deepEqual(f.lines, ["€"]);
      // Timeline row: exact text, distinct id, repeated equal lines stay separate.
      const rows = f.rows();
      assert.equal(rows.length, 1);
      assert.ok(rows[0].dataset.id.startsWith("stderr-"), "stderr row id");
      assert.equal(rows[0].children[1].textContent, "€");
      f.inject(Buffer.from([0xe2]));
      f.inject(Buffer.from([0x82, 0xac, 0x0a]));
      await settle();
      assert.deepEqual(f.lines, ["€", "€"]);
      assert.equal(f.rows().length, 2);
      assert.notEqual(f.rows()[0].dataset.id, f.rows()[1].dataset.id);
      const appends = f.envelopes.filter(e => e.op.kind === "append");
      assert.deepEqual(appends.map(e => e.op.kind === "append" && e.op.item.type === "stderr" ? e.op.item.text : "?"), ["€", "€"]);
    } finally {
      await f.dispose();
    }
  });

  it("crash stderr agrees with decoded live lines; the final unterminated line flushes exactly once before the crash", async function () {
    this.timeout(10000);
    const f = await startReal("process.stdin.on('end', () => process.exit(1)); process.stdin.resume();");
    try {
      f.inject(Buffer.from([0xe2]));
      f.inject(Buffer.from([0x82, 0xac, 0x0a]));
      f.inject(Buffer.from([0xe2]));
      f.inject(Buffer.from([0x82, 0xac, 0x0a]));
      // Unterminated final line, split across the multibyte character.
      f.inject(Buffer.from([0x74, 0x61, 0x69, 0x6c, 0x20, 0xe2]));
      f.inject(Buffer.from([0x82, 0xac]));
      await settle();
      assert.deepEqual(f.lines, ["€", "€"]);
      assert.ok(f.spawned.child.stdin);
      f.spawned.child.stdin.end();
      await f.spawned.exited;
      await waitFor(() => f.crashes.length > 0);
      await settle(); // a duplicate completion would surface here
      assert.deepEqual(f.lines, ["€", "€", "tail €"]);
      assert.equal(f.crashes.length, 1);
      assert.strictEqual(f.crashes[0].code, 1);
      // Raw crash buffer decodes to the same completed bytes as the live lines.
      assert.ok(f.crashes[0].stderr.includes("€"));
      assert.ok(f.crashes[0].stderr.includes("tail €"));
      // Ordering: every final stderr line callback precedes the crash callback.
      assert.deepEqual(f.events, ["line:€", "line:€", "line:tail €", "crash:1:null"]);
    } finally {
      await f.dispose();
    }
  });

  // --- Exit classification (CR-05): controlled, deterministic, portable ---

  /** Drives the production listener's exit path without requiring real
   * platform signal support: synthetic `exit` + stderr `end` events on the
   * owned child seam. */
  function driveExit(f: Fixture, code: number | null, signal: NodeJS.Signals | null): void {
    assert.ok(f.spawned.child.stderr);
    f.spawned.child.stderr.emit("end");
    f.spawned.child.emit("exit", code, signal);
  }

  it("unexpected signal exit (SIGKILL) with stderr produces one crash, lifecycle crash op and a renderer Reconnect button", async function () {
    this.timeout(10000);
    const f = await startReal("process.stdin.resume()");
    try {
      f.inject(Buffer.from("dying €\n", "utf8"));
      await settle();
      driveExit(f, null, "SIGKILL");
      await waitFor(() => f.crashes.length > 0);
      await settle();
      assert.equal(f.crashes.length, 1);
      assert.strictEqual(f.crashes[0].code, null);
      assert.strictEqual(f.crashes[0].signal, "SIGKILL");
      assert.ok(f.crashes[0].stderr.includes("dying €"));
      // Real aggregate crash lifecycle op + VM-executed renderer row.
      const rows = f.rows();
      const crashRow = rows.find(r => r.dataset.id.startsWith("crash-"));
      assert.ok(crashRow, "crash row rendered");
      assert.equal(crashRow.className, "row crash");
      const button = crashRow.children.find(c => c.tag === "button");
      assert.ok(button, "Reconnect button rendered");
      assert.equal(button!.textContent, "Reconnect");
    } finally {
      await f.dispose();
    }
  });

  it("unexpected signal exit with EMPTY stderr still emits exactly one crash row", async function () {
    this.timeout(10000);
    const f = await startReal("process.stdin.resume()");
    try {
      driveExit(f, null, "SIGKILL");
      await waitFor(() => f.crashes.length > 0);
      await settle();
      assert.equal(f.crashes.length, 1);
      assert.equal(f.crashes[0].stderr, "");
      assert.ok(f.rows().some(r => r.dataset.id.startsWith("crash-")), "crash row rendered");
    } finally {
      await f.dispose();
    }
  });

  it("numeric nonzero exit is a crash; clean exit (code 0, no signal) is not, but the chat still offers Reconnect", async function () {
    this.timeout(10000);
    const f = await startReal("process.stdin.resume()");
    try {
      driveExit(f, 1, null);
      await waitFor(() => f.crashes.length > 0);
      assert.equal(f.crashes.length, 1);
      assert.strictEqual(f.crashes[0].code, 1);
    } finally {
      await f.dispose();
    }
    const clean = await startReal("process.stdin.resume()");
    try {
      driveExit(clean, 0, null);
      await clean.spawned.exited;
      await new Promise(r => setTimeout(r, 50));
      assert.equal(clean.crashes.length, 0);
      const row = clean.rows().find(r => r.dataset.id.startsWith("crash-"));
      assert.ok(row, "the dead connection is recoverable");
      assert.equal(clean.phase(), "crashed");
      assert.ok(row.children.some(c => c.tag === "button" && c.textContent === "Reconnect"));
    } finally {
      await clean.dispose();
    }
  });

  it("intentional kill() through the real path suppresses crash on both signal and numeric exits", async function () {
    this.timeout(15000);
    // Real SIGTERM: node dies by signal.
    const f = await startReal("process.stdin.resume()");
    try {
      await f.spawned.kill();
      await f.spawned.exited;
      await new Promise(r => setTimeout(r, 50));
      assert.equal(f.crashes.length, 0, "intentional kill (signal exit) is not a crash");
      await f.spawned.kill(); // repeated kill stays crash-free and resolves
      assert.ok(!f.rows().some(r => r.dataset.id.startsWith("crash-")));
    } finally {
      await f.dispose();
    }
    // Intentional kill where the agent handles SIGTERM and exits nonzero itself.
    const g = await startReal("process.on('SIGTERM', () => process.exit(3)); process.stdin.resume(); process.stdout.write('ready\\n');");
    try {
      await g.readiness.waitFor("ready\n");
      await g.spawned.kill();
      const info = await g.spawned.exited;
      assert.strictEqual(info.code, 3);
      assert.strictEqual(info.signal, null);
      await new Promise(r => setTimeout(r, 50));
      assert.equal(g.crashes.length, 0, "intentional kill (numeric exit) is not a crash");
    } finally {
      await g.spawned.kill().catch(() => { /* already retired */ });
      await g.dispose();
    }
  });

  it("holds the intentional kill until a delayed child has installed its TERM handler", async function () {
    this.timeout(15000);
    // Readiness is the last setup step: handler installed and stdin armed first.
    const g = await startReal("setTimeout(() => { process.on('SIGTERM', () => process.exit(3)); process.stdin.resume(); process.stdout.write('ready\\n'); }, 400);");
    try {
      await g.readiness.waitFor("ready\n");
      await g.spawned.kill();
      const info = await g.spawned.exited;
      assert.strictEqual(info.code, 3);
      assert.strictEqual(info.signal, null);
    } finally {
      await g.spawned.kill().catch(() => { /* already retired */ });
      await g.dispose();
    }
  });

  it("force termination through the real path is intentional and publishes no crash", async function () {
    this.timeout(15000);
    // TERM-resistant child: only the force path can retire it.
    const g = await startReal("process.on('SIGTERM', () => {}); process.stdin.resume(); process.stdout.write('ready\\n');");
    try {
      await g.readiness.waitFor("ready\n");
      g.spawned.forceKill();
      const info = await g.spawned.exited;
      assert.strictEqual(info.signal, "SIGKILL");
      assert.strictEqual(info.code, null);
      await new Promise(r => setTimeout(r, 50));
      assert.equal(g.crashes.length, 0, "intentional force (signal exit) is not a crash");
      assert.ok(!g.rows().some(r => r.dataset.id.startsWith("crash-")), "no crash row on force");
      g.spawned.forceKill(); // repeated force after settlement stays inert and crash-free
      await g.spawned.kill();
      await settle();
      assert.equal(g.crashes.length, 0);
    } finally {
      await g.dispose();
    }
  });

  it("force before readiness still marks the termination intentional", async function () {
    this.timeout(15000);
    const f = await startReal("process.stdin.resume()");
    try {
      f.spawned.forceKill();
      const info = await f.spawned.exited;
      assert.strictEqual(info.signal, "SIGKILL");
      await new Promise(r => setTimeout(r, 50));
      assert.equal(f.crashes.length, 0, "force never races the crash classifier");
    } finally {
      await f.dispose();
    }
  });

  it("an unrelated numeric crash still publishes with a force-capable owner", async function () {
    this.timeout(15000);
    const f = await startReal("process.stderr.write('boom\\n'); process.exit(1);");
    try {
      await f.spawned.exited;
      await waitFor(() => f.crashes.length > 0);
      assert.equal(f.crashes.length, 1);
      assert.strictEqual(f.crashes[0].code, 1);
      assert.ok(f.crashes[0].stderr.includes("boom"));
    } finally {
      await f.dispose();
    }
  });

  it("marks intentional termination before a synchronous backend callback reaches completion", async function () {
    this.timeout(15000);
    // The root exits nonzero while a grandchild keeps the stderr pipe open, so
    // completion input is complete except for stderr end. The forced backend
    // delivers that synchronous callback; intention must already be marked.
    const script = [
      "const { spawn } = require('node:child_process');",
      "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'ignore', 'inherit'] });",
      "g.once('spawn', () => process.exit(1));",
    ].join(" ");
    const spawned = spawnAgent({ command: process.execPath, args: ["-e", script] }, process.cwd(), { baseEnv: process.env });
    const crashes: CrashInfo[] = [];
    spawned.onCrash(info => crashes.push(info));
    try {
      const info = await spawned.exited;
      assert.strictEqual(info.code, 1);
      const stub = sinon.stub(process, "kill").callsFake(((_pid: number, signal: NodeJS.Signals | 0) => {
        spawned.child.stderr!.emit("end");
        if (signal === 0) throw Object.assign(new Error("group absent"), { code: "ESRCH" });
        return true;
      }) as typeof process.kill);
      try {
        spawned.forceKill();
        await spawned.kill();
      } finally {
        stub.restore();
      }
      await settle();
      assert.equal(crashes.length, 0, "intention was marked before the backend callback ran");
    } finally {
      killGroup(spawned.child);
    }
  });

  it("rejects the readiness handshake when the child exits before acknowledging", async function () {
    this.timeout(15000);
    const g = await startReal("process.stdout.write('starting\\n'); process.exit(0);");
    try {
      await assert.rejects(g.readiness.waitFor("ready\n"), /before readiness/);
      await g.spawned.exited;
      assert.equal(g.crashes.length, 0);
    } finally {
      await g.dispose();
    }
  });

  it("decodes 2/3/4-byte characters split at every byte boundary; empty chunks and blank lines yield nothing", async function () {
    this.timeout(10000);
    const f = await startReal("process.stdin.resume()");
    try {
      const chars = ["£", "€", "😀"]; // 2, 3, 4 bytes
      for (const ch of chars) {
        const bytes = Buffer.from(ch, "utf8");
        for (let split = 1; split < bytes.length; split++) {
          f.inject(bytes.subarray(0, split));
          f.inject(bytes.subarray(split));
          f.inject(Buffer.from("\n", "utf8"));
        }
      }
      // Empty chunk and blank lines are filtered, order preserved for real lines.
      f.inject(Buffer.alloc(0));
      f.inject(Buffer.from("\n\n", "utf8"));
      f.inject(Buffer.from("a\nb\n", "utf8"));
      // Repeated equal lines stay separate.
      f.inject(Buffer.from("a\na\n", "utf8"));
      // Trailing newline already terminated; unterminated final line flushes at completion.
      f.inject(Buffer.from("end €"));
      await settle();
      assert.deepEqual(f.lines, ["£", "€", "€", "😀", "😀", "😀", "a", "b", "a", "a"]);
      driveExit(f, 1, null);
      await waitFor(() => f.crashes.length > 0);
      assert.deepEqual(f.lines, ["£", "€", "€", "😀", "😀", "😀", "a", "b", "a", "a", "end €"]);
      // Crash buffer represents the same completed bytes.
      assert.ok(f.crashes[0].stderr.includes("end €"));
      assert.ok(f.crashes[0].stderr.includes("😀"));
    } finally {
      await f.dispose();
    }
  });
});
