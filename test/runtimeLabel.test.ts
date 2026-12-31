import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedRuntimeArgs, runtimeLabel } from "../src/util/runtime.js";

const requireFromTest = createRequire(__filename);
const { writeLauncher } = requireFromTest("../../scripts/lib/launcher.mjs") as { writeLauncher(directory: string, name: string, entry: string): void };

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
      const launch = (name: string, args: readonly string[]): { status: number | null; stdout: string; stderr: string } =>
        spawnSync(join(root, "bin", name), args, { env: { PATH: path }, encoding: "utf8" });
      const launchers = [["schaltpult-tui", "tui/main.js"], ["schaltpult-web", "server/main.js"]] as const;
      for (const [name, entry] of launchers) writeLauncher(root, name, entry);
      const lines = (...parts: string[]): string => parts.map(part => `${part}\n`).join("");
      const main = (entry: string): string => `${realpathSync(root)}/bin/../${entry}`;
      const underBun = (entry: string): string => lines("bun", "--no-env-file", "--config=/dev/null", main(entry), ...args);
      const underNode = (entry: string): string => lines("node", main(entry), ...args);
      const placed = (option: string): string[][] => [[option, ...args], [...args, option], [...args.slice(0, 2), option, ...args.slice(2), option]];
      const refused = (name: string, more: readonly string[], status: number, message: string): void => {
        const result = launch(name, [...args, ...more]);
        assert.deepEqual([result.status, result.stdout, result.stderr], [status, "", `${name}${message}\n`]);
      };
      for (const [name] of launchers) {
        refused(name, [], 127, " needs Node 24 or newer, or Bun 1.5 or newer.");
        refused(name, ["--bun"], 127, " --bun needs Bun 1.5 or newer.");
      }
      fake("bun");
      for (const [name, entry] of launchers) {
        assert.equal(launch(name, args).stdout, underBun(entry));
        refused(name, ["--node"], 127, " --node needs Node 24 or newer.");
      }
      fake("node");
      for (const [name, entry] of launchers) {
        assert.equal(launch(name, args).stdout, underNode(entry));
        for (const given of placed("--node")) assert.equal(launch(name, given).stdout, underNode(entry));
        for (const given of placed("--bun")) assert.equal(launch(name, given).stdout, underBun(entry));
        refused(name, ["--bun", "--node"], 2, ": choose --node or --bun, not both.");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
