import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join, basename, dirname } from "node:path";
import type { Readable } from "node:stream";
import { spawnAgent } from "../src/connection/spawn.js";
import { launchWindows, type WindowsOwnedProcess } from "../src/processTree/windows.js";
import { readyTree, running } from "./processTreeRegression.test.js";
import { readReadyTree } from "./support/processTreeFixture.js";

const fixture = resolve("dist-test/test/fixtures/processTreeChild.js");
async function dead(pids: number[]): Promise<void> {
  const deadline = Date.now() + 7000;
  while (pids.some(running) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  for (const pid of pids) assert.equal(running(pid), false, `owned process ${pid} must stop executing`);
}
async function bytes(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => { detach(); reject(new Error("raw stream closure deadline exceeded")); }, 10000);
    const detach = () => {
      clearTimeout(timer);
      stream.off("data", onData); stream.off("end", onEnd); stream.off("error", onError);
    };
    const onData = (chunk: Buffer) => chunks.push(Buffer.from(chunk));
    const onEnd = () => { detach(); resolve(Buffer.concat(chunks)); };
    const onError = (error: Error) => { detach(); reject(error); };
    stream.on("data", onData); stream.once("end", onEnd); stream.once("error", onError);
  });
}

/** Same one-line readiness protocol as readyTree, for the concrete adapter. */
const readyOwned = (agent: WindowsOwnedProcess): Promise<{ pid: number; grandchild: number }> => readReadyTree(agent);

function owned(role: string): WindowsOwnedProcess {
  return launchWindows({ command: process.execPath, args: [fixture, role] }, process.cwd(), { ...process.env });
}

async function disposeOwned(agent: WindowsOwnedProcess): Promise<void> {
  agent.forceKill();
  agent.child.kill();
  await agent.kill().catch(() => {});
}

(process.platform === "win32" ? describe : describe.skip)("native Windows owned tree", () => {
  for (const timing of ["before readiness", "after readiness"]) {
    it(`preserves empty input EOF ${timing} without losing ownership`, async () => {
      const script = "process.stdout.write('ready\\n');process.stdin.resume();process.stdin.on('end',()=>process.stdout.write('eof\\n'));";
      const agent = spawnAgent({ command: process.execPath, args: ["-e", script] }, process.cwd(), { baseEnv: process.env });
      const output = bytes(agent.child.stdout!);
      try {
        if (timing === "after readiness") await once(agent.child.stdout!, "data");
        agent.child.stdin!.end();
        assert.equal((await output).toString(), "ready\neof\n");
        assert.equal((await agent.exited).code, 0);
      } finally { await agent.kill(); }
    });
  }

  it("actual host death before control attachment terminates the startup helper", async () => {
    const host = spawn(process.execPath, [fixture, "startup-host"], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    let helper: number | undefined;
    try {
      const [message] = await once(host, "message");
      helper = (message as { helper: number }).helper;
      assert.equal(running(helper), true);
      const exited = once(host, "exit");
      host.send("disconnect");
      await exited;
      await dead([helper]);
    } finally {
      host.kill();
      if (helper !== undefined && running(helper)) process.kill(helper);
    }
  });

  it("agent input closure reports a stream error without retiring the root or descendants", async () => {
    const agent = spawnAgent({ command: process.execPath, args: [fixture, "input-closed"] }, process.cwd(), { baseEnv: process.env });
    const output = bytes(agent.child.stdout!);
    let finalText = "";
    const finalOutput = new Promise<void>((resolve) => {
      agent.child.stdout!.on("data", (chunk: Buffer) => {
        finalText += chunk.toString();
        if (finalText.includes("final-output\n")) resolve();
      });
    });
    let rootExited = false;
    void agent.exited.then(() => { rootExited = true; }, () => { rootExited = true; });
    try {
      const tree = await readyTree(agent);
      const inputError = once(agent.child.stdin!, "error");
      agent.child.stdin!.write(Buffer.alloc(8192, 42));
      const [error] = await inputError;
      assert.match((error as Error).message, /Windows agent input/);
      await finalOutput;
      assert.equal(rootExited, false, "root must remain alive with control connected");
      assert.equal(running(tree.pid), true);
      assert.equal(running(tree.grandchild), true);
      await agent.kill();
      await dead([tree.pid, tree.grandchild]);
      assert.match((await output).toString(), /final-output\n/);
    } finally { await agent.kill(); }
  });

  it("retires child and grandchild after root exit; shares kill completion and isolates another job", async () => {
    const launch = () => spawnAgent({ command: process.execPath, args: [fixture, "exited"] }, process.cwd(), { baseEnv: process.env });
    const first = launch();
    const second = launch();
    try {
      const [a, b] = await Promise.all([readyTree(first), readyTree(second)]);
      await first.exited;
      const killed = first.kill();
      assert.strictEqual(first.kill(), killed, "retirement promise is memoized");
      await killed;
      await dead([a.pid, a.grandchild]);
      assert.equal(running(b.pid), true, "another job remains alive");
      assert.equal(running(b.grandchild), true, "another job's grandchild remains alive");
    } finally { await Promise.all([first.kill(), second.kill()]); }
  });

  it("helper death closes sole job handle even after the root has exited", async () => {
    const agent = spawnAgent({ command: process.execPath, args: [fixture, "exited"] }, process.cwd(), { baseEnv: process.env });
    try {
      const tree = await readyTree(agent);
      await agent.exited;
      assert.equal(agent.child.kill(), true, "test kills only its own helper");
      await dead([tree.pid, tree.grandchild]);
      await assert.rejects(agent.kill(), /ownership|helper|control/i);
    } finally {
      agent.child.kill();
      await agent.kill().catch(() => {});
    }
  });

  it("private control disconnect on host death retires helper and all descendants", async () => {
    const host = spawn(process.execPath, [fixture, "host"], { stdio: ["pipe", "pipe", "pipe", "ipc"] });
    let helper: number | undefined;
    try {
      let text = "";
      const tree = await new Promise<{ pid: number; grandchild: number; helper: number }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("native host readiness deadline exceeded")), 10000);
        host.stdout!.on("data", (chunk: Buffer) => {
          text += chunk.toString("utf8");
          if (text.includes("\n")) { clearTimeout(timer); resolve(JSON.parse(text.slice(0, text.indexOf("\n")))); }
        });
        host.once("error", (error) => { clearTimeout(timer); reject(error); });
        host.stdout!.once("end", () => { clearTimeout(timer); reject(new Error("host exited before readiness")); });
      });
      helper = tree.helper;
      const exited = once(host, "exit");
      host.send("disconnect");
      await exited;
      await dead([tree.pid, tree.grandchild, tree.helper]);
    } finally {
      host.kill();
      if (helper !== undefined && running(helper)) process.kill(helper);
    }
  });

  it("fails missing executables explicitly without an unowned fallback", async () => {
    const agent = spawnAgent({ command: "acpgui-no-such-executable-260930.exe" }, process.cwd(), { baseEnv: process.env });
    await assert.rejects(agent.exited, /executable not found/i);
    await assert.rejects(agent.kill(), /executable not found/i);
  });

  it("preserves literal hostile argv, merged PATH/env and cwd, with split Unicode raw stdout/stderr", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "acpgui-win-"));
    const args = ["", "&|<>^", "%PATH%", 'a"b', "a b\\", "\\\\\"", "trailing\\", "🙂日本語", "line\nbreak"];
    const script = "const data=Buffer.from(JSON.stringify({args:process.argv.slice(1),cwd:process.cwd(),env:process.env.ACP_TEST_LITERAL}));let i=0;function send(){if(i===data.length){const err=Buffer.from('🙂日本語');let j=0;function sendError(){if(j<err.length)process.stderr.write(err.subarray(j,j+1),()=>{j++;sendError();});}sendError();return;}process.stdout.write(data.subarray(i,i+1),()=>{i++;send();});}send();";
    const agent = spawnAgent({ command: basename(process.execPath), args: ["-e", script, ...args], env: { PATH: dirname(process.execPath), acp_test_literal: "agentDefinition&%勝" } }, cwd, { baseEnv: { ...process.env, ACP_TEST_LITERAL: "base" } });
    try {
      const [stdout, stderr] = await Promise.all([bytes(agent.child.stdout!), bytes(agent.child.stderr!)]);
      const value = JSON.parse(stdout.toString("utf8"));
      assert.deepEqual(value.args, args);
      assert.equal(value.cwd.toLowerCase(), cwd.toLowerCase());
      assert.equal(value.env, "agentDefinition&%勝");
      assert.deepEqual(stderr, Buffer.from("🙂日本語"));
      assert.equal((await agent.exited).code, 0);
    } finally { await agent.kill(); rmSync(cwd, { recursive: true }); }
  });

  it("relays stdin bytes without text interpretation or newline changes", async () => {
    const script = "process.stdin.on('data',b=>{process.stdout.write(b);process.stderr.write(b);});process.stdin.on('end',()=>process.exit(0));";
    const agent = spawnAgent({ command: process.execPath, args: ["-e", script] }, process.cwd(), { baseEnv: process.env });
    const payload = Buffer.from([0, 255, 13, 10, 0xf0, 0x9f, 0x99, 0x82]);
    try {
      const output = bytes(agent.child.stdout!);
      const error = bytes(agent.child.stderr!);
      agent.child.stdin!.end(payload);
      assert.deepEqual(await output, payload);
      assert.deepEqual(await error, payload);
      assert.equal((await agent.exited).code, 0);
    } finally { await agent.kill(); }
  });

  it("force retires a TERM-resistant tree without waiting the ordinary grace", async () => {
    const agent = owned("term");
    try {
      const tree = await readyOwned(agent);
      const started = Date.now();
      agent.forceKill();
      await agent.kill();
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 2500, `force must beat the 5000 ms grace (settled after ${elapsed} ms)`);
      await dead([tree.pid, tree.grandchild]);
    } finally { await disposeOwned(agent); }
  });

  it("force during stop bypasses the remaining grace and retires the job", async () => {
    const agent = owned("term");
    try {
      const tree = await readyOwned(agent);
      const retirement = agent.kill();
      const started = Date.now();
      agent.forceKill();
      await retirement;
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 2500, `force must not queue behind the stop grace (settled after ${elapsed} ms)`);
      await dead([tree.pid, tree.grandchild]);
    } finally { await disposeOwned(agent); }
  });

  it("force after root exit retires the remaining descendants", async () => {
    const agent = owned("exited");
    try {
      const tree = await readyOwned(agent);
      await agent.exited;
      agent.forceKill();
      await agent.kill();
      await dead([tree.pid, tree.grandchild]);
    } finally { await disposeOwned(agent); }
  });

  it("force before readiness retires the helper without waiting for control", async () => {
    const agent = owned("term");
    try {
      const started = Date.now();
      agent.forceKill();
      await new Promise<void>((resolveExit) => {
        const timer = setTimeout(resolveExit, 4000);
        agent.child.once("exit", () => { clearTimeout(timer); resolveExit(); });
      });
      const elapsed = Date.now() - started;
      assert.ok(agent.child.exitCode !== null || agent.child.signalCode !== null,
        `pre-readiness force must end the helper (waited ${elapsed} ms)`);
      await agent.kill().catch(() => {});
    } finally { await disposeOwned(agent); }
  });

  it("force on one owned job leaves a sibling job executing", async () => {
    const first = owned("term");
    const second = owned("term");
    try {
      const [a, b] = await Promise.all([readyOwned(first), readyOwned(second)]);
      first.forceKill();
      await first.kill();
      await dead([a.pid, a.grandchild]);
      assert.equal(running(b.pid), true, "another job remains alive");
      assert.equal(running(b.grandchild), true, "another job's grandchild remains alive");
    } finally {
      await disposeOwned(first);
      await disposeOwned(second);
    }
  });
});
