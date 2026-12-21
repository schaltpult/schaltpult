// Task 4D: the shared helper prelude and both SessionUpdate mirrors are
// committed generator output. Regenerating each into a temp file must
// reproduce the committed bytes exactly.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..");
const SCRIPT = path.join(ROOT, "scripts", "generateSessionUpdateMirror.mjs");
const PRELUDE = path.join(ROOT, "src", "protocol", "mirrorPrelude.ts");
const MIRRORS = [
  path.join(ROOT, "src", "protocol", "sessionUpdateMirror.ts"),
  path.join(ROOT, "src", "protocol", "v2", "sessionUpdateMirror.ts"),
];
const OUTPUTS = [
  { name: "v1 mirror", args: ["--version", "1"], file: MIRRORS[0] },
  { name: "v2 mirror", args: ["--version", "2"], file: MIRRORS[1] },
  { name: "shared prelude", args: ["--prelude"], file: PRELUDE },
];

describe("generated mirror prelude", () => {
  it("regenerates every committed output byte-identically", () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "acp-mirror-prelude-"));
    try {
      OUTPUTS.forEach(({ name, args, file }, index) => {
        const out = path.join(tmp, `${index}.ts`);
        execFileSync(process.execPath, [SCRIPT, ...args, "--out", out], { cwd: ROOT });
        assert.equal(readFileSync(out, "utf8"), readFileSync(file, "utf8"), `${name} is stale; run the generator`);
      });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("prelude imports only zod/v4 (bundle boundary)", () => {
    const imports = [...readFileSync(PRELUDE, "utf8").matchAll(/^import .+$/gm)].map((match) => match[0]);
    assert.deepEqual(imports, ['import * as z from "zod/v4";']);
  });
});
