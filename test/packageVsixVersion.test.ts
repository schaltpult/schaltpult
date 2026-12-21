// The per-build VSIX version follows package.json's major.minor; a stale counter from
// an earlier release must not keep the old one alive.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SCRIPT = pathToFileURL(join(process.cwd(), "scripts", "package-vsix.mjs")).href;

describe("VSIX build version", () => {
  it("restarts the counter on a new major.minor and otherwise increments it", () => {
    const cases: [manifest: string, last: string, expected: string][] = [
      ["0.5.0", "0.4.25", "0.5.1"],
      ["0.5.0", "0.5.1", "0.5.2"],
      ["0.5.0", "", "0.5.1"],
      ["0.5.0", "garbage", "0.5.1"],
      ["0.5.9", "0.5.3", "0.5.10"],
      ["1.0.0", "0.5.3", "1.0.1"],
    ];
    const code = `import { nextBuildVersion } from ${JSON.stringify(SCRIPT)};
      console.log(JSON.stringify(${JSON.stringify(cases)}.map(([m, l]) => nextBuildVersion(m, l))));`;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
    assert.deepEqual(JSON.parse(out), cases.map(([, , expected]) => expected));
  });
});
