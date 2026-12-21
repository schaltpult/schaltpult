// Extracted from ./imageRowReuse.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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

  it("reuse replay under reduced motion is serializeTree-identical to a fresh reduced build", () => {
    const items = [...corpus, gif];
    const reuse = renderer(true, {}, true);
    snap(reuse, items, 2);
    snap(reuse, items, 3);
    const fresh = renderer(true, {}, true);
    snap(fresh, items, 2);
    assert.equal(serializeTree(reuse.root), serializeTree(fresh.root));
    // the animated GIF stays the unplayed click-to-play row on both deliveries
    assert.equal(rowById(reuse, String(gif.id)).className, "row placeholder image-reject");
  });

  it("cold-path parity: a first delivery into an empty renderer matches the pre-optimization expectation", () => {
    const r = renderer();
    snap(r, [png, gif], 2);
    const row = rowById(r, String(png.id));
    assert.equal(row.className, "row image");
    assert.deepEqual(row.children[0]!.attrs, {
      src: String(png.src), alt: String(png.alt), title: String(png.title),
      width: String(png.width), height: String(png.height),
      loading: "lazy", decoding: "async",
    });
    const other = renderer();
    snap(other, [png, gif], 2);
    assert.equal(serializeTree(r.root), serializeTree(other.root));
  });

  it("fakeDom parity: a harvested (detached) cache row reports isConnected === false and no parent (WR-04)", () => {
    const r = renderer();
    snap(r, [png], 2);
    const live = rowById(r, String(png.id));
    snap(r, [], 3); // clearing snapshot — the row is harvested then never re-served
    assert.equal(live.parent, undefined, "text-clear detaches every child (real-DOM parity)");
    assert.equal(live.isConnected, false, "detached cached rows must not report connected");
    // replaceWith orphans the replaced node and detaches `next` from any prior parent
    const host = new Element("div");
    r.root.appendChild(host);
    const spare = new Element("div");
    const repl = new Element("div");
    spare.appendChild(repl);
    const target = host.parent;
    host.replaceWith(repl);
    assert.equal(repl.parent, target, "replacement is attached at the old position");
    assert.equal(spare.children.includes(repl), false, "`next` was removed from its prior parent");
    assert.equal(host.parent, undefined, "replaced node is orphaned (real-DOM parity)");
  });
});
