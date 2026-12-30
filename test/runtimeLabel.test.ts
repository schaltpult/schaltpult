import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedRuntimeArgs, runtimeLabel } from "../src/util/runtime.js";

const requireFromTest = createRequire(__filename);
const { writeLaunchers } = requireFromTest("../../scripts/lib/launcher.mjs") as { writeLaunchers(directory: string, name: string, entry: string): void };

describe("runtimeLabel", () => {
  it("names Node with its version outside Bun", () => {
    assert.equal(runtimeLabel({}, "v26.1.0"), "node v26.1.0");
  });

  it("names Bun with its own version when Bun runs the process", () => {
    assert.equal(runtimeLabel({ bun: "1.5.0" }, "v26.12.1"), "bun 1.5.0");
  });
});

describe("Bun project file isolation", () => {
  it("adds the flags only under Bun", () => {
    assert.deepEqual(isolatedRuntimeArgs({}), []);
    assert.deepEqual(isolatedRuntimeArgs({ bun: "1.5.0" }), ["--no-env-file", `--config=${devNull}`]);
  });

  it("the packaged launchers choose their runtime, pass every argument on and give only Bun the flags", function () {
    if (process.platform !== "linux") this.skip();
    const root = mkdtempSync(join(tmpdir(), "launcher-"));
    const path = join(root, "path");
    try {
      mkdirSync(path);
      for (const tool of ["dirname", "readlink"]) {
        symlinkSync(realpathSync(execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim()), join(path, tool));
      }
      const fake = (name: string): void => writeFileSync(join(path, name), `#!/bin/sh\necho ${name}\nfor arg; do echo "$arg"; done\n`, { mode: 0o755 });
      const args = ["--host", "0.0.0.0", "--project", "a b", ""];
      const launch = (name: string): { status: number | null; stdout: string; stderr: string } =>
        spawnSync(join(root, "bin", name), args, { env: { PATH: path }, encoding: "utf8" });
      const launchers = [["schaltpult-tui", "tui/main.js"], ["schaltpult-web", "server/main.js"]] as const;
      for (const [name, entry] of launchers) writeLaunchers(root, name, entry);
      const lines = (...parts: string[]): string => parts.map(part => `${part}\n`).join("");
      const main = (entry: string): string => `${realpathSync(root)}/bin/../${entry}`;
      const underBun = (entry: string): string => lines("bun", "--no-env-file", "--config=/dev/null", main(entry), ...args);
      const underNode = (entry: string): string => lines("node", main(entry), ...args);
      const refused = (name: string, needs: string): void => {
        const { status, stderr } = launch(name);
        assert.equal(status, 127);
        assert.equal(stderr, `${name} needs ${needs}.\n`);
      };
      for (const [name] of launchers) {
        refused(name, "Node 24 or newer, or Bun 1.5 or newer");
        refused(`${name}-bun`, "Bun 1.5 or newer");
      }
      fake("bun");
      for (const [name, entry] of launchers) {
        assert.equal(launch(name).stdout, underBun(entry));
        refused(`${name}-node`, "Node 24 or newer");
      }
      fake("node");
      for (const [name, entry] of launchers) {
        assert.equal(launch(name).stdout, underNode(entry));
        assert.equal(launch(`${name}-node`).stdout, underNode(entry));
        assert.equal(launch(`${name}-bun`).stdout, underBun(entry));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
