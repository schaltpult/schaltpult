// 16-04 (IMG-10): hash-keyed image-row reuse in replaceSnapshot — the
// owner-authorized ONE targeted switch-path optimization (Option A retained,
// owner decision 2026-10-28). Proves, not assumes: a reused node is
// serializeTree-identical to a fresh buildRow output for the same item and
// motion setting; reuse is identity-stable; played/motion guards never
// resurrect a wrong-shape row; eviction is an optimization boundary only.
// Unit/fakeDom layer — no children, no I/O beyond committed fixtures; all
// renderer assertions go through test/support/fakeDom.ts (no private stubs).

import assert from "node:assert/strict";
import { Element, renderer, serializeTree } from "../support/fakeDom.js";
import { acceptFixtures, unitPathItems } from "./determinismFixtures.js";
import { MAX_CHAT_IMAGE_BYTES } from "../../src/timeline/imageIngress.js";

type R = ReturnType<typeof renderer>;

function itemOf(fixtureId: string): Record<string, unknown> {
  const fixture = acceptFixtures.find((f) => f.id === fixtureId)!;
  const items = unitPathItems(fixture);
  // Production image ids are unique per chat (img-1, img-2, … by arrival);
  // every fixture is a single-image chat, so re-key each to a unique id.
  return { ...(items[0] as unknown as Record<string, unknown>), id: `img-${fixtureId}` };
}

/** Near-cap-class shape (no decode at the fakeDom layer — dimension/size/attr
 * surface is what the row exposes). */
function nearCapItem(id: string): Record<string, unknown> {
  return {
    type: "image", id, src: "data:image/png;base64," + "QUJD".repeat(64),
    width: 8000, height: 8000, size: MAX_CHAT_IMAGE_BYTES, hash: `nearcap-${id}`,
    alt: `near cap ${id}`, title: `near cap ${id}`, animated: false,
    playLabel: "Play animation",
  };
}

/** Monotonic-rev snapshot delivery through the production main.js path. */
function snap(r: R, items: Record<string, unknown>[], rev: number): void {
  r.receive({ t: "snapshot", chatId: "c", rev, items });
}

function rowById(r: R, id: string): Element {
  const row = r.root.find((el) => el.dataset.id === id);
  assert.ok(row, `row ${id} rendered`);
  return row;
}

describe("16-04 IMG-10 image-row reuse (unit, fakeDom)", () => {
  const png = itemOf("png-real-encoder");
  const gif = itemOf("gif-real-animated");
  const jpeg = itemOf("jpeg-sof0");
  const nearCap = nearCapItem("img-nearcap");
  const corpus = [png, jpeg, nearCap];

  it("reuse replay is serializeTree-identical to a fresh full build (motion allowed)", () => {
    const items = [...corpus, gif];
    const reuse = renderer();
    snap(reuse, items, 2);
    const first = serializeTree(reuse.root);
    snap(reuse, items, 3); // warm path — unchanged hashes reuse nodes
    const second = serializeTree(reuse.root);
    assert.equal(second, first, "re-delivery does not mutate the tree");
    const fresh = renderer();
    snap(fresh, items, 2); // cold path — every row built fresh
    assert.equal(second, serializeTree(fresh.root), "reused DOM ≡ fresh build");
  });

  it("node identity: an unchanged hash re-delivers the SAME row node; a changed hash rebuilds", () => {
    const r = renderer();
    snap(r, [png], 2);
    const before = rowById(r, String(png.id));
    snap(r, [png], 3);
    assert.ok(rowById(r, String(png.id)) === before, "identity-stable reuse");
    const changed = { ...png, src: "data:image/gif;base64,QUJD", hash: "f".repeat(64), width: 8, height: 8 };
    snap(r, [changed], 4);
    const after = rowById(r, String(png.id));
    assert.ok(after !== before, "changed hash never reuses the stale node");
    const fresh = renderer();
    snap(fresh, [changed], 2);
    assert.equal(serializeTree(after), serializeTree(rowById(fresh, String(png.id))), "rebuilt ≡ fresh");
  });

  it("played guard: a played GIF row is never harvested — replay shows the unplayed shape", () => {
    const r = renderer(true, {}, true);
    snap(r, [gif], 2);
    rowById(r, String(gif.id)).children[0]!.click(); // play in THIS view
    assert.equal(rowById(r, String(gif.id)).className, "row image");
    snap(r, [gif], 3); // replay: played rows must not enter the cache
    const replayed = rowById(r, String(gif.id));
    assert.equal(replayed.className, "row placeholder image-reject", "no played-shape resurrection");
    assert.equal(replayed.children[0]!.tag, "button");
    const fresh = renderer(true, {}, true);
    snap(fresh, [gif], 2);
    assert.equal(serializeTree(replayed), serializeTree(rowById(fresh, String(gif.id))));
  });

  it("presentation guard: same hash but a changed presentation field rebuilds fresh, never serves stale (WR-01)", () => {
    const r = renderer();
    snap(r, [png], 2);
    let rev = 3;
    for (const stale of [
      { ...png, alt: "user alt" },
      { ...png, title: "user title" },
      { ...png, src: "data:image/png;base64,QUJD" },
      { ...png, width: 4, height: 5 },
      { ...png, title: "" }, // empty title → attribute absent, not stale ""
    ]) {
      const prev = rowById(r, String(png.id));
      snap(r, [stale], rev++); // same hash → cache hit must NOT reuse the node
      const after = rowById(r, String(png.id));
      assert.ok(after !== prev, "a diverging presentation field never reuses the cached node");
      const fresh = renderer();
      snap(fresh, [stale], 2);
      assert.equal(serializeTree(after), serializeTree(rowById(fresh, String(png.id))),
        "rebuilt row ≡ fresh build for the same item");
    }
  });

  it("motion guard: no reuse across a reducedMotion() transition (live knob flip)", () => {
    const r = renderer();
    snap(r, [gif], 2);
    const motionAllowedRow = rowById(r, String(gif.id));
    assert.equal(motionAllowedRow.className, "row image");
    r.setMotion({ media: true }); // OS-level flip mid-lifetime — no listener, read at render time
    snap(r, [gif], 3);
    const gated = rowById(r, String(gif.id));
    assert.ok(gated !== motionAllowedRow, "the motion-allowed img row is never re-served");
    assert.equal(gated.className, "row placeholder image-reject", "fresh reduced-motion build");
    const fresh = renderer(true, {}, true);
    snap(fresh, [gif], 2);
    assert.equal(serializeTree(gated), serializeTree(rowById(fresh, String(gif.id))));
  });
});

describe("16-04 IMG-10 image-row cache LRU bound (unit, fakeDom)", () => {
  const hashItem = (i: number) => ({
    type: "image", id: `lru-${i}`, src: "data:image/png;base64,QUJD", width: 2, height: 2,
    size: 3, hash: `lru-hash-${i}`, alt: `lru ${i}`, title: `lru ${i}`, animated: false,
  });

  it("eviction rebuilds fresh and stays serializeTree-identical; in-cap hashes reuse by identity", () => {
    const r = renderer();
    // 300 successive single-item snapshots: each replaceSnapshot harvests the
    // previous row, so the insertion-order cache sees 300 distinct hashes and
    // its 256 cap evicts the oldest (~hash 0).
    let firstRow: Element | undefined;
    for (let i = 0; i < 300; i++) {
      snap(r, [hashItem(i)], i + 2);
      if (i === 0) firstRow = rowById(r, "lru-0");
    }
    assert.ok(firstRow);
    // In-cap, freshly touched: re-delivering the last item reuses its node.
    const lastRow = rowById(r, "lru-299");
    snap(r, [hashItem(299)], 400);
    assert.ok(rowById(r, "lru-299") === lastRow, "in-cap hash reuses the DOM node by identity");
    // Evicted: hash 0 fell past the cap — a NEW node builds, byte-identical.
    snap(r, [hashItem(0)], 401);
    const rebuilt = rowById(r, "lru-0");
    assert.ok(rebuilt !== firstRow, "evicted hash never reuses the detached node");
    const fresh = renderer();
    snap(fresh, [hashItem(0)], 2);
    assert.equal(serializeTree(rebuilt), serializeTree(rowById(fresh, "lru-0")),
      "eviction is an optimization boundary, never a correctness one");
  });
});
