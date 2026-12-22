// FIX-15 / A-9: the Windows backend must expose a real immediate force path.
// The fake helper speaks the bridge's private protocol, so these cases are
// adapter/control evidence on every host; native Job Object timing lives in
// windowsProcessTree.native.test.ts and requires Windows.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launchWindows, type WindowsHelper, type WindowsOwnedProcess } from "../src/processTree/windows.js";

const FAKE_HELPER = resolve("dist-test/test/fixtures/windowsBridgeFake.js");

function launch(mode: string, trace: string): WindowsOwnedProcess {
  const helper: WindowsHelper = {
    command: process.execPath,
    args: (pipeName) => [FAKE_HELPER, pipeName, mode, trace],
  };
  return launchWindows(
    { command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] },
    process.cwd(),
    { ...process.env, ACP_FAKE_TRACE: trace },
    helper,
  );
}

function events(trace: string): string[] {
  if (!existsSync(trace)) return [];
  return readFileSync(trace, "utf8").split("\n").filter(Boolean)
    .map((line) => line.slice(0, line.indexOf(" ")));
}

async function waitFor(trace: string, predicate: (all: string[]) => boolean, timeout = 7000): Promise<string[]> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const all = events(trace);
    if (predicate(all)) return all;
    if (Date.now() >= deadline) throw new Error(`trace deadline exceeded: ${all.join(" | ") || "<empty>"}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function dispose(agent: WindowsOwnedProcess): Promise<void> {
  agent.forceKill();
  agent.child.kill();
  await new Promise<void>((resolveExit) => {
    if (agent.child.exitCode !== null || agent.child.signalCode !== null) return resolveExit();
    const timer = setTimeout(resolveExit, 1000);
    agent.child.once("exit", () => { clearTimeout(timer); resolveExit(); });
  });
  await agent.kill().catch(() => {});
}

describe("Windows force control", () => {
  it("bridge force owns an independent one-shot and stop close runs on the input worker", () => {
    const bridge = readFileSync(resolve("src/processTree/windowsBridge.ps1"), "utf8");
    const force = bridge.split("static void Force() {")[1]?.split("static bool IsStopping()")[0];
    const stop = bridge.split('if (type != "stop")')[1]?.split("\n                }\n                Retire();")[0];
    assert.ok(force, "force method exists");
    assert.ok(stop, "stop request branch exists");
    assert.doesNotMatch(force, /if \(stopping\) return/);
    assert.match(force, /if \(forceRequested\) return/);
    assert.match(force, /TerminateOwnedJob\(\)/);
    assert.match(stop, /inputRequests\.Add\(delegate\(\) \{ agent\.StandardInput\.Close\(\); \}\)/);
    assert.doesNotMatch(stop, /^\s*agent\.StandardInput\.Close\(\);/m);
  });

  it("B14: bridge Executable probes name.exe when the given name already has a non-.exe extension", () => {
    const bridge = readFileSync(resolve("src/processTree/windowsBridge.ps1"), "utf8");
    const executable = bridge.split("static string Executable(")[1]?.split("static Thread Relay(")[0];
    assert.ok(executable, "Executable method exists");
    assert.match(executable, /Path\.GetExtension\(candidate\)/);
    assert.match(executable, /candidate \+ "\.exe"/);
    assert.match(executable, /String\.Equals\(ext, "\.exe", StringComparison\.OrdinalIgnoreCase\)/);
  });

  it("force crosses an advertised in-flight retirement exactly once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "acpgui-winforce-"));
    const trace = join(dir, "trace");
    const agent = launch("retirement-hold", trace);
    try {
      const retirement = agent.kill();
      await waitFor(trace, (all) => all.includes("retiring"));
      await delay(50);
      agent.forceKill();
      agent.forceKill();
      const all = await waitFor(trace, (seen) => seen.includes("retire:force"), 1200);
      await retirement;
      assert.equal(all.filter((event) => event === "force").length, 1);
      assert.ok(!all.includes("retire:grace"));
    } finally {
      await dispose(agent);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("force after stop retires the job immediately instead of scheduling another grace", async () => {
    const dir = mkdtempSync(join(tmpdir(), "acpgui-winforce-"));
    const trace = join(dir, "trace");
    const agent = launch("normal", trace);
    try {
      const retirement = agent.kill();
      await waitFor(trace, (all) => all.includes("stop"));
      const started = Date.now();
      agent.forceKill();
      await retirement;
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 1500, `force must bypass the 5000 ms ordinary grace (settled after ${elapsed} ms)`);
      const all = await waitFor(trace, (seen) => seen.includes("retire:force"));
      assert.ok(all.indexOf("stop") < all.indexOf("force"), "force is a distinct request after stop");
      assert.ok(!all.includes("retire:grace"), "the ordinary grace must not expire after force");
    } finally {
      await dispose(agent);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a large prompt frame is split below the helper's JSON line limit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "acpgui-winforce-"));
    const trace = join(dir, "trace");
    const agent = launch("normal", trace);
    const total = 3 * 1024 * 1024 + 7;
    const values = (all: string[], prefix: string): number[] =>
      all.filter((e) => e.startsWith(prefix)).map((e) => Number(e.slice(prefix.length)));
    const sum = (all: string[]): number => values(all, "bytes:").reduce((a, b) => a + b, 0);
    try {
      await new Promise<void>((done, fail) => agent.child.stdin!.write(Buffer.alloc(total, 1), (e) => (e ? fail(e) : done())));
      const all = await waitFor(trace, (seen) => sum(seen) >= total);
      assert.equal(sum(all), total);
      assert.ok(values(all, "input:").every((length) => length < 2_097_152));
    } finally {
      await dispose(agent);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ordinary stop keeps its 5000 ms grace until force escalates", async () => {
    const dir = mkdtempSync(join(tmpdir(), "acpgui-winforce-"));
    const trace = join(dir, "trace");
    const agent = launch("normal", trace);
    try {
      const retirement = agent.kill();
      await waitFor(trace, (all) => all.includes("stop"));
      let settled = false;
      void retirement.then(() => { settled = true; }, () => { settled = true; });
      await delay(300);
      assert.equal(settled, false, "ordinary stop must not retire before its grace");
      agent.forceKill();
      await retirement;
      await waitFor(trace, (all) => all.includes("retire:force"));
    } finally {
      await dispose(agent);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("force before readiness retires through the helper lifetime fallback immediately", async () => {
    const dir = mkdtempSync(join(tmpdir(), "acpgui-winforce-"));
    const trace = join(dir, "trace");
    const agent = launch("delay:5000", trace);
    try {
      const started = Date.now();
      agent.forceKill();
      await assert.rejects(agent.kill(), /retirement acknowledgment|ownership|control/i);
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 3000, `force must not wait for the delayed pipe (settled after ${elapsed} ms)`);
      const all = await waitFor(trace, (seen) => seen.includes("lifetime-eof"));
      assert.equal(all.includes("ready"), false, "readiness never arrived");
      assert.equal(all.includes("stop"), false, "no ordinary stop was queued");
    } finally {
      await dispose(agent);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lost control surfaces the failure and repeated force stays inert", async () => {
    const dir = mkdtempSync(join(tmpdir(), "acpgui-winforce-"));
    const trace = join(dir, "trace");
    const agent = launch("control-close", trace);
    try {
      await assert.rejects(agent.kill(), /control disconnected/i);
      agent.forceKill();
      agent.forceKill();
      await assert.rejects(agent.kill(), /control disconnected/i);
    } finally {
      await dispose(agent);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("helper errors are surfaced and force does not mask them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "acpgui-winforce-"));
    const trace = join(dir, "trace");
    const agent = launch("error", trace);
    try {
      await assert.rejects(agent.kill(), /fake helper failure/);
      agent.forceKill();
      await assert.rejects(agent.kill(), /fake helper failure/);
    } finally {
      await dispose(agent);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("repeated force retires once and later force is inert", async () => {
    const dir = mkdtempSync(join(tmpdir(), "acpgui-winforce-"));
    const trace = join(dir, "trace");
    const agent = launch("normal", trace);
    try {
      await waitFor(trace, (all) => all.includes("ready"));
      await delay(100);
      const retirement = agent.kill();
      agent.forceKill();
      agent.forceKill();
      await retirement;
      const all = await waitFor(trace, (seen) => seen.includes("retire:force"));
      assert.equal(all.filter((event) => event === "force").length, 1, "duplicate force is coalesced");
      assert.equal(all.includes("stop"), false, "force is not disguised as an ordinary stop");
      agent.forceKill();
      await delay(100);
      assert.equal(events(trace).filter((event) => event === "force").length, 1, "settled force is inert");
    } finally {
      await dispose(agent);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
