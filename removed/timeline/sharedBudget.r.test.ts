// Extracted from ./sharedBudget.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 23-04 (ACCT-03): the shared root-tree image budget — ONE delta-based
// counter object threaded to the root reducer and every child reducer.
// Reducer-level suite mirroring the IMG-04 assertion style (userEchoImage)
// and the replay/recount assertions (imageReplay e2e): two reducers sharing
// one budget object draw from the same cumulative 64 MiB cap, per-image
// limits are unchanged at the boundary, and restore() is DELTA-corrected
// (Pitfall 3: a single reducer's restore must never zero the shared total).
// Inline fixtures only; no child processes, no I/O (mocha hang rule).
// The `budget` reducer option lands in Task 23-04-02 — the createReducer
// cast below keeps this suite compiling at HEAD so the RED run is the
// cases failing, not tsc.

import assert from "node:assert/strict";
import {
  createTimelineReducer,
  type TimelineBudget,
  type ImageItem,
  type TimelineItem,
  type TimelineOp,
  type TimelineReducer,
} from "../../src/timeline/reducer.js";
import { MAX_IMAGE_BYTES, MAX_CHAT_IMAGE_BYTES as CHAT_CAP } from "../../src/timeline/imageIngress.js";
import { formatSize } from "../../src/util/format.js";
import { pngWith } from "../support/png.js";

function sharedBudget(): TimelineBudget {
  let used = 0;
  return { current: () => used, add: (delta: number) => { used += delta; } };
}

type ReducerOpts = Parameters<typeof createTimelineReducer>[1];
const createReducer = (chatId: string, budget?: TimelineBudget): TimelineReducer =>
  createTimelineReducer(
    chatId,
    budget === undefined ? undefined : ({ budget } as ReducerOpts),
  );

const b64 = (buf: Uint8Array): string => Buffer.from(buf).toString("base64");

/** Exact-byte-count PNG: the small PNG's magic + IHDR (dims at fixed
 * offsets) inside a `size`-byte buffer — the per-image byte cap sees
 * exactly `size` decoded bytes. */
function sizedPng(size: number): Buffer {
  const b = Buffer.alloc(size);
  pngWith(64, 48).copy(b, 0, 0, 24);
  return b;
}

const png = pngWith(64, 48);
const pngB64 = b64(png);

type PersistedEntry = { name: string; kind: string; image?: unknown; preview?: unknown };

function echo(r: TimelineReducer, text: string, data: string, name = "shot.png"): TimelineOp {
  const op = (r.echoUser as (t: string, a?: { name: string; kind: string; image?: { data: string; mimeType: string } }[]) => TimelineOp)(
    text, [{ name, kind: "image", image: { data, mimeType: "image/png" } }],
  );
  assert.equal(op.kind, "append");
  return op;
}

function attachmentsOf(op: TimelineOp): PersistedEntry[] {
  const item = (op as Extract<TimelineOp, { kind: "append" }>).item as { attachments?: PersistedEntry[] };
  return item.attachments ?? [];
}

/** Stream an agent image block through the ordinary apply path. */
function applyImage(r: TimelineReducer, data: string) {
  const env = r.apply({
    sessionUpdate: "agent_message_chunk",
    messageId: "m1",
    content: { type: "image", data, mimeType: "image/png" },
  } as never);
  assert.ok(env, "image chunk produced an envelope");
  return env.op as TimelineOp;
}

const fakeImage = (id: string, size: number): ImageItem =>
  ({ type: "image", id, src: "data:image/png;base64,AAAA", width: 1, height: 1, size, hash: id });

describe("23-04 shared root-tree image budget (ACCT-03)", () => {

  it("per-image 2 MiB boundary is unchanged under a shared budget: exactly the cap passes, one byte over is rejected with the existing label", () => {
    const r = createReducer("r", sharedBudget());
    const at = applyImage(r, b64(sizedPng(MAX_IMAGE_BYTES)));
    assert.equal((at as { item: TimelineItem }).item.type, "image", "image at exactly the per-image cap passes");
    const over = applyImage(r, b64(sizedPng(MAX_IMAGE_BYTES + 1)));
    const item = (over as { item: TimelineItem }).item as { type: string; reason?: string; label?: string };
    assert.equal(item.type, "placeholder");
    assert.equal(item.reason, "oversize-bytes");
    assert.equal(
      item.label,
      `Image not shown — ${formatSize(MAX_IMAGE_BYTES + 1)} exceeds the 2 MiB per-image limit`,
      "existing reject copy, unchanged",
    );
  });

  it("replacement replay reclaims/charges the delta symmetrically on the shared counter", () => {
    const budget = sharedBudget();
    const a = createReducer("a", budget);
    a.restore([fakeImage("heavy", 5000)]);
    assert.equal(budget.current(), 5000);
    a.restore([fakeImage("light", 1200)]);
    assert.equal(budget.current(), 1200, "replay to a lighter snapshot reclaimed 3800 bytes");
    a.restore([fakeImage("heavier", 9000)]);
    assert.equal(budget.current(), 9000, "replay to a heavier snapshot charged the difference");
  });

  it("no budget injected: the closure-private counter behaves identically to today (seeded restore still gates an echo)", () => {
    const r = createReducer("c");
    r.restore([fakeImage("img-seed", CHAT_CAP - png.byteLength + 1)]);
    const op = echo(r, "over", pngB64);
    assert.deepEqual(attachmentsOf(op), [{ name: "shot.png", kind: "image" }], "private-counter reject unchanged");
  });
});
