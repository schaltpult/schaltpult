// 06.2-03 Task 1: shared fakeDom harness fidelity — browser-standard parentage,
// listener disposal, and importer-relative VM module resolution with a correct
// per-VM cache. Runs the REAL compiled renderer plus nested pure imports.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadWebviewModule, renderer, Element } from "./support/fakeDom";

describe("fakeDom harness (06.2-03)", () => {
  it("runs the real compiled renderer and keeps standard parentElement/parentNode parentage", () => {
    const r = renderer();
    const timeline = r.root.find((el) => el.dataset.role === "timeline");
    assert.ok(timeline, "primed chat view must render a [data-role='timeline']");
    assert.ok(timeline.parent, "timeline must have a parent element");
    assert.equal(timeline.parentElement, timeline.parent);
    assert.equal(timeline.parentNode, timeline.parent);
  });

  it("rejects insertBefore whose reference is not a child of the receiver", () => {
    const parent = new Element("div");
    const other = new Element("div");
    const ref = new Element("span");
    other.appendChild(ref);
    const child = new Element("span");
    assert.throws(() => parent.insertBefore(child, ref), /NotFoundError/);
    assert.equal(child.parent, undefined, "rejected insert must not attach the child");
  });

  it("removed listeners do not fire on dispatch", () => {
    const el = new Element("button");
    let fired = 0;
    const listener = () => { fired += 1; };
    el.addEventListener("click", listener);
    el.removeEventListener("click", listener);
    el.click();
    assert.equal(fired, 0);
    let other = 0;
    el.addEventListener("click", () => { other += 1; });
    el.click();
    assert.equal(other, 1, "other listeners on the same element stay live");
  });

  it("replaceChildren detaches the old children and attaches the new ones", () => {
    const list = new Element("ul");
    const first = new Element("li");
    list.append(first);
    const next = new Element("li");
    list.replaceChildren(next);
    assert.deepEqual(list.children, [next]);
    assert.equal(first.parent, undefined, "replaced children are fully detached");
    list.replaceChildren();
    assert.deepEqual(list.children, []);
    assert.equal(next.parent, undefined);
  });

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
