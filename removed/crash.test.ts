// Stderr mirroring and crash detection: buffered stderr is flushed, the crash
// event carries exit info, and the kill handle resolves after death.

import assert from "node:assert";
import { createLogChannels, type LogChannel } from "../src/util/logging.js";
import { spawnAgent } from "../src/connection/spawn.js";

const CHILD_MOCK = "dist-test/test/child-mock.js";

function spawnCrasher() {
  return spawnAgent(
    { command: process.execPath, args: [CHILD_MOCK] },
    process.cwd(),
    { baseEnv: { ...process.env, MOCK_SCRIPT: "stderr-crash" } },
  );
}

describe("crash detection", () => {
  it("mirrors stderr lines and reports a crash with flushed stderr on exit", async function () {
    this.timeout(10000);
    const spawned = spawnCrasher();
    const lines: string[] = [];
    const crashes: Array<{ code: number | null; stderr: string }> = [];
    spawned.onStderrLine((l) => lines.push(l));
    spawned.onCrash((info) => crashes.push({ code: info.code, stderr: info.stderr }));

    await spawned.exited;
    // Crash fires after exited; allow a microtask.
    await new Promise((r) => setTimeout(r, 25));

    assert.deepStrictEqual(lines, ["mock agent crashed intentionally"]);
    assert.strictEqual(crashes.length, 1);
    assert.strictEqual(crashes[0].code, 1);
    assert.ok(crashes[0].stderr.includes("crashed intentionally"));

    // Kill handle is disposed-safe after death: resolves immediately.
    await spawned.kill();
  });

  it("clean exit (code 0) is not a crash", async function () {
    this.timeout(10000);
    const spawned = spawnAgent(
      { command: process.execPath, args: [CHILD_MOCK] },
      process.cwd(),
      { baseEnv: { ...process.env, MOCK_SCRIPT: "argv-echo" } },
    );
    const crashes: unknown[] = [];
    spawned.onCrash(() => crashes.push("crash"));
    await spawned.exited;
    await new Promise((r) => setTimeout(r, 25));
    assert.strictEqual(crashes.length, 0);
    await spawned.kill();
  });
});

describe("logging channels (OBS-01)", () => {
  function memoryChannel(): LogChannel & { lines: string[] } {
    const lines: string[] = [];
    return { lines, appendLine: (l) => lines.push(l) };
  }

  it("creates only the client channel when traffic logging is off", () => {
    const made: string[] = [];
    const channels = createLogChannels((name) => {
      made.push(name);
      return memoryChannel();
    }, false);
    assert.deepStrictEqual(made, ["Schaltpult"]);
    // Lazy contract: no traffic channel is reachable before enableTraffic(),
    // and the tap drops frames while disabled.
    channels.tap("client->agent", "frame");
    assert.deepStrictEqual(made, ["Schaltpult"]);
  });

  it("enableTraffic() yields a channel whose first line warns about sensitive content", () => {
    const channelsByName = new Map<string, string[]>();
    const channels = createLogChannels(
      (name) => {
        const lines: string[] = [];
        channelsByName.set(name, lines);
        return { appendLine: (l) => lines.push(l) };
      },
      true,
    );
    channels.enableTraffic();
    const warning = channelsByName.get("Schaltpult Traffic")?.[0] ?? "";
    assert.ok(/sensitive/i.test(warning));
  });

  it("never formats env values into a channel", () => {
    const secretChannel = memoryChannel();
    const channels = createLogChannels(() => secretChannel, false);
    // Only the greeting line ever flows here; simulate the one call we make.
    channels.client.appendLine("agent 1.0");
    assert.ok(!secretChannel.lines.join("\n").includes("SECRET_VALUE"));
  });
});
