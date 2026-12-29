// FIX-15 / A-9: the Windows backend must expose a real immediate force path.
// The fake helper speaks the bridge's private protocol, so these cases are
// adapter/control evidence on every host; native Job Object timing lives in
// windowsProcessTree.native.test.ts and requires Windows.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { withWindowsFake } from "./support/processTreeFixture.js";
import { delay } from "./support/ticks.js";

/** Bounded probe well below the helper's 5000 ms retirement grace. */
const STOP_GRACE_PROBE_MS = 100;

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
    await withWindowsFake("retirement-hold", async ({ agent, waitForEvent }) => {
      const retirement = agent.kill();
      await waitForEvent((all) => all.includes("retiring"));
      agent.forceKill();
      agent.forceKill();
      const all = await waitForEvent((seen) => seen.includes("retire:force"), 1200);
      await retirement;
      assert.equal(all.filter((event) => event === "force").length, 1);
      assert.ok(!all.includes("retire:grace"));
    });
  });

  it("force after stop retires the job immediately instead of scheduling another grace", async () => {
    await withWindowsFake("normal", async ({ agent, waitForEvent }) => {
      const retirement = agent.kill();
      await waitForEvent((all) => all.includes("stop"));
      const started = Date.now();
      agent.forceKill();
      await retirement;
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 1500, `force must bypass the 5000 ms ordinary grace (settled after ${elapsed} ms)`);
      const all = await waitForEvent((seen) => seen.includes("retire:force"));
      assert.ok(all.indexOf("stop") < all.indexOf("force"), "force is a distinct request after stop");
      assert.ok(!all.includes("retire:grace"), "the ordinary grace must not expire after force");
    });
  });

  it("a large prompt frame is split below the helper's JSON line limit", async () => {
    await withWindowsFake("normal", async ({ agent, waitForEvent }) => {
      const total = 3 * 1024 * 1024 + 7;
      const values = (all: string[], prefix: string): number[] =>
        all.filter((e) => e.startsWith(prefix)).map((e) => Number(e.slice(prefix.length)));
      const sum = (all: string[]): number => values(all, "bytes:").reduce((a, b) => a + b, 0);
      await new Promise<void>((done, fail) => agent.child.stdin!.write(Buffer.alloc(total, 1), (e) => (e ? fail(e) : done())));
      const all = await waitForEvent((seen) => sum(seen) >= total);
      assert.equal(sum(all), total);
      assert.ok(values(all, "input:").every((length) => length < 2_097_152));
    });
  });

  it("ordinary stop keeps its 5000 ms grace until force escalates", async () => {
    await withWindowsFake("normal", async ({ agent, waitForEvent }) => {
      const retirement = agent.kill();
      await waitForEvent((all) => all.includes("stop"));
      let settled = false;
      void retirement.then(() => { settled = true; }, () => { settled = true; });
      await delay(STOP_GRACE_PROBE_MS);
      assert.equal(settled, false, "ordinary stop must not retire before its grace");
      agent.forceKill();
      await retirement;
      await waitForEvent((all) => all.includes("retire:force"));
    });
  });

  it("force before readiness retires through the helper lifetime fallback immediately", async () => {
    await withWindowsFake("delay:5000", async ({ agent, waitForEvent }) => {
      const started = Date.now();
      agent.forceKill();
      await assert.rejects(agent.kill(), /retirement acknowledgment|ownership|control/i);
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 3000, `force must not wait for the delayed pipe (settled after ${elapsed} ms)`);
      const all = await waitForEvent((seen) => seen.includes("lifetime-eof"));
      assert.equal(all.includes("ready"), false, "readiness never arrived");
      assert.equal(all.includes("stop"), false, "no ordinary stop was queued");
    });
  });

  it("lost control surfaces the failure and repeated force stays inert", async () => {
    await withWindowsFake("control-close", async ({ agent }) => {
      await assert.rejects(agent.kill(), /control disconnected/i);
      agent.forceKill();
      agent.forceKill();
      await assert.rejects(agent.kill(), /control disconnected/i);
    });
  });

  it("helper errors are surfaced and force does not mask them", async () => {
    await withWindowsFake("error", async ({ agent }) => {
      await assert.rejects(agent.kill(), /fake helper failure/);
      agent.forceKill();
      await assert.rejects(agent.kill(), /fake helper failure/);
    });
  });

  it("repeated force retires once and later force is inert", async () => {
    await withWindowsFake("normal", async ({ agent, waitForEvent, events }) => {
      await waitForEvent((all) => all.includes("ready"));
      // A stdin write resolves only after the client processed the ready frame.
      await new Promise<void>((done, fail) => {
        agent.child.stdin!.write("warm", (error) => (error ? fail(error) : done()));
      });
      const retirement = agent.kill();
      agent.forceKill();
      agent.forceKill();
      await retirement;
      const all = await waitForEvent((seen) => seen.includes("retire:force"));
      assert.equal(all.filter((event) => event === "force").length, 1, "duplicate force is coalesced");
      assert.equal(all.includes("stop"), false, "force is not disguised as an ordinary stop");
      agent.forceKill();
      assert.equal(events().filter((event) => event === "force").length, 1, "settled force is inert");
    });
  });
});
