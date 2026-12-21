// 16-01 (IMG-06): tri-path byte-determinism of inline image rows — path 1
// (live reducer append) vs path 2 (replaceSnapshot reload re-render) at the
// unit/fakeDom layer; path 3 (session/load replay) lives in
// imageReplay.e2e.test.ts and converges on the same unit item stream.
// Determinism is byte equality only — no timing assertions. No child
// processes, no I/O beyond committed fixtures; renderer assertions go
// exclusively through test/support/fakeDom.ts (no private DOM stubs).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderer, serializeTree, textOf } from "../support/fakeDom.js";
import { createTimelineReducer } from "../../src/timeline/reducer.js";
import type { TimelineItem } from "../../src/timeline/types.js";
import { MAX_CHAT_IMAGE_BYTES } from "../../src/timeline/imageIngress.js";
import { acceptFixtures, expectedVerdict, rejectFixtures, unitPathItems } from "./determinismFixtures.js";

/** Live-path DOM: items delivered as incremental append ops (streaming). */
function liveDom(items: TimelineItem[]): string {
  const r = renderer();
  items.forEach((item, i) =>
    r.receive({ t: "op", chatId: "c", rev: i + 2, op: { kind: "append", item } }));
  return serializeTree(r.root);
}

/** Reload-path DOM: the same committed items re-delivered as one snapshot
 * (replaceSnapshot — webview reload / switch replay). */
function reloadDom(items: TimelineItem[]): string {
  const r = renderer();
  r.receive({ t: "snapshot", chatId: "c", rev: 99, items });
  return serializeTree(r.root);
}

describe("16-01 IMG-06 image determinism (unit, fakeDom)", () => {
  for (const fixture of acceptFixtures) {
    it(`accept fixture ${fixture.id}: item stream matches the derived verdict (keyed by accept.hash)`, () => {
      const verdict = expectedVerdict(fixture);
      assert.ok("accept" in verdict, `${fixture.id} must accept`);
      const items = unitPathItems(fixture);
      assert.equal(items.length, 1);
      const item = items[0]!;
      assert.equal(item.type, "image");
      if (item.type !== "image") return;
      assert.equal(item.hash, verdict.accept.hash);
      assert.equal(item.src, verdict.accept.src);
      assert.equal(item.width, verdict.accept.width);
      assert.equal(item.height, verdict.accept.height);
      assert.equal(item.size, verdict.accept.size);
      assert.equal(item.alt, verdict.accept.alt);
      assert.equal(item.title, verdict.accept.title);
      assert.equal(item.animated, verdict.accept.animated);
      assert.equal(item.playLabel, verdict.accept.playLabel);
    });

    it(`accept fixture ${fixture.id}: live DOM === reload DOM (serializeTree, image row)`, () => {
      const items = unitPathItems(fixture);
      assert.equal(liveDom(items), reloadDom(items), "byte-identical serialized tree");
      // sanity: the converging row really is the image presentation
      const r = renderer();
      r.receive({ t: "snapshot", chatId: "c", rev: 99, items });
      const row = r.root.find((el) => el.dataset.id === items[0]!.id);
      assert.ok(row, "image row rendered");
      assert.equal(row.className, "row image");
      assert.equal(row.children[0]!.tag, "img");
    });
  }

  for (const fixture of rejectFixtures.filter((f) => !f.unitOnly)) {
    it(`reject fixture ${fixture.id}: labeled placeholder converges (items + DOM, exact label string)`, () => {
      const verdict = expectedVerdict(fixture);
      assert.ok("reject" in verdict, `${fixture.id} must reject`);
      const items = unitPathItems(fixture);
      assert.equal(items.length, 1);
      const item = items[0]!;
      assert.equal(item.type, "placeholder");
      if (item.type !== "placeholder") return;
      assert.equal(item.reason, verdict.reject.reason);
      assert.equal(item.label, verdict.reject.label);
      assert.equal(liveDom(items), reloadDom(items), "byte-identical serialized tree");
      const r = renderer();
      r.receive({ t: "snapshot", chatId: "c", rev: 99, items });
      const row = r.root.find((el) => el.dataset.id === item.id);
      assert.ok(row, "reject row rendered");
      assert.equal(row.className, "row placeholder image-reject");
      // 25-03 (FIX-04): the full label lives on the inner .clip-label; the
      // row root now carries the host timestamp instead.
      const clip = row.querySelector(".clip-label");
      assert.ok(clip, "label moved into its own span");
      assert.equal(textOf(clip), verdict.reject.label, "exact label string in the DOM, not a regex");
      assert.equal(clip.title, verdict.reject.label);
    });
  }

  it("reject fixture chat-budget: unit layer only with an explicitly seeded counter (Pitfall 4)", () => {
    const fixture = rejectFixtures.find((f) => f.id === "chat-budget")!;
    const verdict = expectedVerdict(fixture);
    assert.ok("reject" in verdict && verdict.reject.reason === "chat-budget");
    // The reducer's live counter cannot be injected; seed it by restoring a
    // full-budget image row (restore recounts imageBudgetUsed from items —
    // IMG-04), then stream the fixture through the ordinary live path.
    const reducer = createTimelineReducer("c");
    reducer.restore([{ type: "image", id: "seed", src: "", width: 1, height: 1, size: MAX_CHAT_IMAGE_BYTES, hash: "0".repeat(64) }]);
    reducer.apply({
      sessionUpdate: "agent_message_chunk",
      messageId: "m1",
      content: fixture.block as { type: string },
    });
    const item = reducer.snapshot().at(-1) as { type: string; reason?: string; label: string };
    assert.equal(item.type, "placeholder");
    assert.equal(item.reason, "chat-budget");
    assert.equal(item.label, verdict.reject.label);
  });
});

describe("16-01 IMG-06 static purity gates (single authority)", () => {
  it("imageIngress source contains no Date. and no Math.random occurrences", () => {
    const src = readFileSync(join(__dirname, "..", "..", "..", "src", "timeline", "imageIngress.ts"), "utf8");
    assert.equal(src.includes("Date."), false, "no wall-clock reads in the validator");
    assert.equal(src.includes("Math.random"), false, "no randomness in the validator");
  });

  it("reducer.ts has exactly two validateImageBlock( call sites — agent path + user echo (unit mirror of the grep gate)", () => {
    const src = readFileSync(join(__dirname, "..", "..", "..", "src", "timeline", "reducer.ts"), "utf8");
    const count = src.split("validateImageBlock(").length - 1;
    // 16-05 (G-16-1): the user-echo path gained the second authorized site;
    // the single-authority intent is unchanged — every image (agent-sent or
    // user-pasted) still crosses the same pure validator, never a fork.
    assert.equal(count, 2, "agent message path + echoUser are the only call sites");
  });
});

describe("16-01 IMG-06 reduced-motion branch per path (fixed knobs)", () => {
  // Motion knobs are held FIXED per renderer instance; no comparison below
  // mixes motion settings (Pitfall 5). The animated-GIF fixture is the real
  // two-frame GIF87a from the committed corpus.
  const gifFixture = acceptFixtures.find((f) => f.id === "gif-real-animated")!;

  function rowOf(r: ReturnType<typeof renderer>, id: string) {
    const row = r.root.find((el) => el.dataset.id === id);
    assert.ok(row, "row rendered");
    return row;
  }

  it("motion allowed: the animated GIF renders <img> (live and reload paths)", () => {
    const items = unitPathItems(gifFixture);
    const live = renderer(true, {}, false); // matchMedia: no reduce, no body class
    items.forEach((item, i) => live.receive({ t: "op", chatId: "c", rev: i + 2, op: { kind: "append", item } }));
    const liveRow = rowOf(live, items[0]!.id);
    assert.equal(liveRow.className, "row image");
    assert.equal(liveRow.children[0]!.tag, "img");
    const reload = renderer(true, {}, false);
    reload.receive({ t: "snapshot", chatId: "c", rev: 99, items });
    const reloadRow = rowOf(reload, items[0]!.id);
    assert.equal(reloadRow.className, "row image");
    assert.equal(reloadRow.children[0]!.tag, "img");
    // like-with-like: same knobs on both sides, the trees are byte-equal
    assert.equal(serializeTree(live.root), serializeTree(reload.root));
  });

  it("reduced motion: the animated GIF renders the click-to-play <button> (live and reload paths)", () => {
    const items = unitPathItems(gifFixture);
    const live = renderer(true, {}, true); // prefers-reduced-motion: match
    items.forEach((item, i) => live.receive({ t: "op", chatId: "c", rev: i + 2, op: { kind: "append", item } }));
    const liveRow = rowOf(live, items[0]!.id);
    assert.equal(liveRow.className, "row placeholder image-reject");
    assert.equal(liveRow.children[0]!.tag, "button");
    const reload = renderer(true, {}, true);
    reload.receive({ t: "snapshot", chatId: "c", rev: 99, items });
    const reloadRow = rowOf(reload, items[0]!.id);
    assert.equal(reloadRow.className, "row placeholder image-reject");
    assert.equal(reloadRow.children[0]!.tag, "button");
    assert.equal(serializeTree(live.root), serializeTree(reload.root));
  });

  it("reduced motion: the replay path also shows the UNPLAYED row — played state is view-local (Pitfall 5)", () => {
    // The replay path's item stream converges on the unit items (proven in
    // imageReplay.e2e.test.ts); a fresh renderer replaying those committed
    // items under reduced motion starts unplayed even after a prior view
    // played the GIF.
    const items = unitPathItems(gifFixture);
    const played = renderer(true, {}, true);
    items.forEach((item, i) => played.receive({ t: "op", chatId: "c", rev: i + 2, op: { kind: "append", item } }));
    rowOf(played, items[0]!.id).children[0]!.click(); // play in THIS view
    assert.equal(rowOf(played, items[0]!.id).className, "row image", "played in the live view");
    const replay = renderer(true, {}, true);
    replay.receive({ t: "snapshot", chatId: "c", rev: 99, items });
    const replayRow = rowOf(replay, items[0]!.id);
    assert.equal(replayRow.className, "row placeholder image-reject", "replay starts unplayed");
    assert.equal(replayRow.children[0]!.tag, "button");
  });
});
