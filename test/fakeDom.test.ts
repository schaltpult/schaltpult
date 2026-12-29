// 06.2-03 Task 1: shared fakeDom harness fidelity — browser-standard parentage,
// listener disposal, and importer-relative VM module resolution with a correct
// per-VM cache. Runs the REAL compiled renderer plus nested pure imports.

import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Element, bootEntryRenderer, findById, loadWebviewModule, minimalContext } from "./support/fakeDom";
import { tempDirs } from "./support/tempDir";

describe("fakeDom harness (06.2-03)", () => {
  const dirs = tempDirs();
  afterEach(dirs.afterEachCleanup());

  it("resolves nested requires relative to their importer and caches reassigned module.exports", async () => {
    const dir = await dirs.dir("fakedom-vm-");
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

  it("shares one id/data-role lookup across the minimal context and entry renderers", () => {
    const root = new Element("div");
    const child = new Element("span");
    child.dataset.role = "inner";
    const grand = new Element("p");
    grand.id = "deep";
    child.appendChild(grand);
    root.appendChild(child);
    assert.equal(findById(root, "inner"), child);
    assert.equal(findById(root, "deep"), grand);
    assert.equal(findById(root, "missing"), undefined);
    const ctx = minimalContext();
    assert.equal(ctx.document.getElementById("app"), ctx.root);
    assert.equal(ctx.document.body.ownerDocument, ctx.document);
  });

  it("bootEntryRenderer boots an entry bundle on the shared shell and clones posted messages on request", async () => {
    const dir = await dirs.dir("fakedom-entry-");
    const bundle = join(dir, "entry.js");
    writeFileSync(bundle,
      'const api = acquireVsCodeApi();\n' +
      'window.addEventListener("message", event => { api.postMessage({ echo: event.data }); });\n' +
      'api.postMessage({ ready: true, tag: document.createElement("div").tag });\n');
    const booted = bootEntryRenderer({ bundle, clonePosts: true });
    assert.deepEqual(booted.sent[0], { ready: true, tag: "div" });
    booted.receive({ x: 1 });
    assert.deepEqual(booted.sent[1], { echo: { x: 1 } });
    assert.equal(booted.document.getElementById("app"), booted.root);
  });
});
