// Literal-argv spawn, env merge, cwd — against real child processes.

import assert from "node:assert";
import { once } from "node:events";
import { join } from "node:path";
import {
  STDERR_TAIL_MAX_BYTES,
  parseShellEnvLines,
  parseShellEnvNulOutput,
  spawnAgent,
} from "../src/connection/spawn.js";
import { tempDirs } from "./support/tempDir.js";

const CHILD_MOCK = "dist-test/test/child-mock.js";
const temp = tempDirs();
afterEach(temp.afterEachCleanup);

function runScript(script: string) {
  return spawnAgent(
    { command: process.execPath, args: [CHILD_MOCK] },
    process.cwd(),
    { baseEnv: { ...process.env, MOCK_SCRIPT: script } },
  );
}

/** Reads the single ndJSON line the fixture prints on stdout. */
async function readSingleLine(spawned: ReturnType<typeof runScript>): Promise<string> {
  const child = spawned.child;
  try {
    assert.ok(child.stdout);
    child.stdout.setEncoding("utf8");
    const [chunk] = (await once(child.stdout, "data")) as [string];
    await spawned.exited;
    return chunk.trim();
  } catch (err) {
    spawned.forceKill();
    throw err;
  }
}

describe("spawnAgent", () => {
  it("passes adversarial argv elements byte-identically (shell: false)", async () => {
    const adversarial = ["&", "|", '"', "%PATH%", "a b\\c", "it's", "line\nbreak", ""];
    const spawned = spawnAgent(
      { command: process.execPath, args: [CHILD_MOCK, ...adversarial] },
      process.cwd(),
      { baseEnv: { ...process.env, MOCK_SCRIPT: "argv-echo" } },
    );
    const echoed = JSON.parse(await readSingleLine(spawned)) as string[];
    assert.deepStrictEqual(echoed, adversarial);
  });

  it("merges agentDefinition.env over the base environment", async () => {
    const path = process.env.PATH ?? "";
    const spawned = spawnAgent(
      {
        command: process.execPath,
        args: [CHILD_MOCK],
        env: { ACPT_MERGED: "agentDefinition-wins", PATH: path },
      },
      process.cwd(),
      {
        baseEnv: {
          PATH: path,
          ACPT_INHERITED: "from-base",
          ACPT_MERGED: "from-base",
          MOCK_SCRIPT: "env-echo",
        },
      },
    );
    const env = JSON.parse(await readSingleLine(spawned)) as Record<string, string>;
    assert.strictEqual(env.ACPT_MERGED, "agentDefinition-wins");
    assert.strictEqual(env.ACPT_INHERITED, "from-base");
  });

  it("uses cwd as the fixed spawn working directory", async () => {
    const dir = await temp.dir("acp-spawn-");
    const spawned = spawnAgent(
      { command: process.execPath, args: [join(process.cwd(), CHILD_MOCK)] },
      dir,
      { baseEnv: { ...process.env, MOCK_SCRIPT: "cwd-echo" } },
    );
    const cwd = JSON.parse(await readSingleLine(spawned)) as string;
    assert.strictEqual(cwd, dir);
  });

  it("kill terminates a running child and resolves", async function () {
    this.timeout(10000);
    const spawned = spawnAgent(
      { command: process.execPath, args: [CHILD_MOCK] },
      process.cwd(),
      { baseEnv: { ...process.env, MOCK_SCRIPT: "acp" } },
    );
    await spawned.kill();
    const info = await spawned.exited;
    assert.ok(info.code !== 0 || info.signal !== null, "child was terminated");
    // Idempotent after exit.
    await spawned.kill();
  });

  it("kill on an already-exited child resolves without error (CON-08)", async () => {
    const spawned = runScript("argv-echo");
    await spawned.exited;
    await spawned.kill();
  });

  it("B10: crash payload keeps only a bounded tail of stderr that ends with the last output", async function () {
    this.timeout(10_000);
    const script = [
      "const fs = require('node:fs');",
      "const chunk = 'x'.repeat(65536);",
      "for (let i = 0; i < 24; i++) fs.writeSync(2, chunk);",
      "fs.writeSync(2, 'FINAL-TAIL');",
      "process.exit(1);",
    ].join(" ");
    const spawned = spawnAgent(
      { command: process.execPath, args: ["-e", script] },
      process.cwd(),
      { baseEnv: process.env },
    );
    const crash = await new Promise<{ stderr: string }>((resolve) => {
      spawned.onCrash((info) => { resolve(info); });
    });
    assert.ok(Buffer.byteLength(crash.stderr, "utf8") <= STDERR_TAIL_MAX_BYTES, "retained tail stays within the cap");
    assert.ok(crash.stderr.endsWith("FINAL-TAIL"), "retained tail ends with the last bytes written");
  });

});

describe("B11 login-shell env parser", () => {
  const marker = "__SCHALTPULT_TEST_MARKER__";

  it("parses NUL-delimited entries with multi-line values and BASH_FUNC names, ignoring noise before the marker", () => {
    const output = [
      "rc noise without newline " + marker,
      "PATH=/usr/bin:/bin",
      "CERT=line one\nline two=with equals",
      "BASH_FUNC_x%%=() {  echo hi\n}",
      "EMPTY=",
    ].join("\0");
    assert.deepEqual(parseShellEnvNulOutput(output, marker), {
      PATH: "/usr/bin:/bin",
      CERT: "line one\nline two=with equals",
      "BASH_FUNC_x%%": "() {  echo hi\n}",
      EMPTY: "",
    });
  });

  it("returns undefined when the marker is missing and keeps the legacy line parser behaviour", () => {
    assert.equal(parseShellEnvNulOutput("PATH=/usr/bin\0HOME=/h\0", marker), undefined);
    assert.deepEqual(parseShellEnvLines("A=1\nB=x=y\nbad\n"), { A: "1", B: "x=y" });
  });
});
