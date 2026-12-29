// 52 SUP-F7: no orphaned golden fixture data — every *Golden*.json under
// test/fixtures is named by at least one test source file.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..");
const FIXTURES = path.join(ROOT, "test", "fixtures");

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

describe("golden fixture readers (SUP-F7)", () => {
  it("every *Golden*.json fixture is referenced by a test source file", () => {
    const goldenFiles = filesUnder(FIXTURES)
      .filter(file => path.basename(file).endsWith(".json") && path.basename(file).includes("Golden"));
    assert.ok(goldenFiles.length > 0, "guard wired: golden fixtures exist");
    const sources = filesUnder(path.join(ROOT, "test"))
      .filter(file => file.endsWith(".ts") && !file.startsWith(FIXTURES))
      .map(file => readFileSync(file, "utf8"));
    for (const golden of goldenFiles) {
      const rel = path.relative(FIXTURES, golden).split(path.sep).join("/");
      const name = path.basename(golden);
      const reader = sources.some(text => text.includes(rel) || text.includes(name));
      assert.ok(reader, `${rel} has no test reader`);
    }
  });
});
