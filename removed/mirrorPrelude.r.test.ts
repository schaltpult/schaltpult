// Extracted from ./mirrorPrelude.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// Task 4D: the shared helper prelude and both SessionUpdate mirrors are
// committed generator output. Regenerating each into a temp file must
// reproduce the committed bytes exactly.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

  it("exports exactly the helpers the mirrors import", () => {
    const exported = [...readFileSync(PRELUDE, "utf8").matchAll(/^export function (\w+)/gm)]
      .map((match) => match[1])
      .sort();
    const imported = new Set<string>();
    for (const mirror of MIRRORS) {
      const source = readFileSync(mirror, "utf8");
      const match = /^import \{ (.+) \} from ".*mirrorPrelude\.js";$/m.exec(source);
      assert.ok(match, `${path.relative(ROOT, mirror)} must import from mirrorPrelude.js`);
      for (const name of match[1].split(", ")) imported.add(name);
    }
    assert.deepEqual([...imported].sort(), exported);
  });
});
