// Parallel workers reuse their process and module cache across test files. The
// automatic host-panel teardown is exported as mochaHooks from a required
// module so every file's root suite gets the afterEach.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(__dirname, "..", "..");
const HOOK = join(ROOT, "dist-test/test/support/panelHostHooks.js");
const LIFECYCLE = join(ROOT, "dist-test/test/support/panelHostLifecycle.js");

function fixture(name: string): string {
  return `const { appendFileSync } = require("node:fs");
const { trackHost } = require(${JSON.stringify(LIFECYCLE)});
describe(${JSON.stringify(name)}, () => {
  it("registers a tracked host", () => {
    trackHost(async () => { appendFileSync(process.env.PANEL_HOOK_MARKER, ${JSON.stringify(`${name}\n`)}); });
  });
});
`;
}

describe("panel host root hooks", () => {
  it("disposes tracked hosts in every file of a parallel worker", async function () {
    this.timeout(30_000);
    const dir = mkdtempSync(join(tmpdir(), "panel-hook-"));
    const marker = join(dir, "markers.txt");
    let child: ChildProcess | undefined;
    try {
      const first = join(dir, "first.test.js");
      const second = join(dir, "second.test.js");
      writeFileSync(first, fixture("first"));
      writeFileSync(second, fixture("second"));
      child = spawn(process.execPath, [
        join(ROOT, "node_modules/mocha/bin/mocha.js"),
        "--no-config",
        "--no-package",
        "--parallel",
        "--jobs",
        "1",
        "--reporter",
        "dot",
        "--timeout",
        "10000",
        "--require",
        HOOK,
        first,
        second,
      ], {
        cwd: ROOT,
        env: { ...process.env, PANEL_HOOK_MARKER: marker },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
      child.stderr?.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
      const code = await new Promise<number | null>((resolveExit, reject) => {
        child!.once("error", reject);
        child!.once("exit", resolveExit);
      });
      assert.equal(code, 0, output);
      assert.deepEqual(readFileSync(marker, "utf8").trim().split("\n").sort(), ["first", "second"], output);
    } finally {
      if (child !== undefined && child.exitCode === null && child.signalCode === null) child.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
