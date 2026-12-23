// `-h` and `--help` print the usage and exit without starting a server.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAIN = join(__dirname, "..", "src", "server", "main.js");

async function run(flag: string): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [MAIN, flag], { timeout: 10_000 });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failure.stdout ?? "", stderr: failure.stderr ?? "", code: failure.code ?? 1 };
  }
}

describe("server help flag", () => {
  for (const flag of ["-h", "--help"]) {
    it(`${flag} prints usage and exits 0`, async () => {
      const result = await run(flag);
      assert.equal(result.code, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.match(result.stdout, /^Usage: /);
      assert.match(result.stdout, /--port <n>/);
      assert.match(result.stdout, /--set-auth/);
      assert.match(result.stdout, /-h, --help/);
    });
  }

  it("--help states that --allowed-host has no effect on a loopback bind", async () => {
    const result = await run("--help");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /--allowed-host[\s\S]*?no effect on a loopback bind/i);
  });
});
