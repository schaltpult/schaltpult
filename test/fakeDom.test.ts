// 06.2-03 Task 1: shared fakeDom harness fidelity — browser-standard parentage,
// listener disposal, and importer-relative VM module resolution with a correct
// per-VM cache. Runs the REAL compiled renderer plus nested pure imports.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadWebviewModule } from "./support/fakeDom";

describe("fakeDom harness (06.2-03)", () => {

  it("resolves nested requires relative to their importer and caches reassigned module.exports", () => {
    const dir = mkdtempSync(join(tmpdir(), "fakedom-vm-"));
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "entry.js"),
      'sink.result = { b: require("./sub/b.js"), again: require("./sub/b.js") };\n');
    writeFileSync(join(dir, "sub", "b.js"),
      'module.exports = { c: require("./c.js") };\n');
    writeFileSync(join(dir, "sub", "c.js"),
      'module.exports = { marker: "sub-c" };\n');
    // Decoy: a resolution bug anchored at the entry dir would pick this one.
    writeFileSync(join(dir, "c.js"),
      'module.exports = { marker: "root-c" };\n');

    const sink: { result?: { b: { c: { marker: string } }; again: unknown } } = {};
    loadWebviewModule({ sink }, join(dir, "entry.js"));
    const result = sink.result;
    assert.ok(result, "entry module executed in the VM");
    assert.equal(result.b.c.marker, "sub-c", "nested ./c.js must resolve relative to sub/, not the entry dir");
    assert.equal(result.again, result.b, "per-VM cache returns the same object even after module.exports reassignment");
  });
});
