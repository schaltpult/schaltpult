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
import { createTimelineReducer } from "../../src/timeline/reducer.js";
import type { TimelineBudget, ImageItem, TimelineOp, TimelineReducer } from "../../src/timeline/types.js";
import { MAX_CHAT_IMAGE_BYTES as CHAT_CAP } from "../../src/timeline/imageIngress.js";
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

const fakeImage = (id: string, size: number): ImageItem =>
  ({ type: "image", id, src: "data:image/png;base64,AAAA", width: 1, height: 1, size, hash: id });

describe("23-04 shared root-tree image budget (ACCT-03)", () => {
  it("two reducers sharing one budget draw from the same cumulative cap — A's usage reduces B's headroom", () => {
    const budget = sharedBudget();
    const a = createReducer("a", budget);
    const b = createReducer("b", budget);
    // Seed A to (cap − png + 1): only via the SHARED counter does B see it.
    a.restore([fakeImage("img-seed", CHAT_CAP - png.byteLength + 1)]);
    assert.equal(budget.current(), CHAT_CAP - png.byteLength + 1, "A's restore charged the shared budget");
    const op = echo(b, "over", pngB64);
    assert.deepEqual(
      attachmentsOf(op),
      [{ name: "shot.png", kind: "image" }],
      "B rejects with one byte of headroom — A's usage is visible to B",
    );
  });

  it("restore() under a shared budget applies a DELTA — A's rollback refunds only A's contribution, never zeroing the shared total", () => {
    const budget = sharedBudget();
    const a = createReducer("a", budget);
    const b = createReducer("b", budget);
    const preImage = a.snapshot();
    echo(a, "mine", pngB64);
    echo(b, "theirs", pngB64);
    assert.equal(budget.current(), 2 * png.byteLength);
    a.restore(preImage);
    assert.equal(budget.current(), png.byteLength, "B's usage survives A's rollback (no zero-then-recount)");
    // The refunded headroom is real: B can spend it again.
    const op = echo(b, "again", pngB64);
    assert.ok(attachmentsOf(op)[0]?.preview, "freed headroom lets B accept another image");
    assert.equal(budget.current(), 2 * png.byteLength);
  });

  it("teardown-analogue: restoring A to empty leaves exactly the other reducer's usage on the shared counter; dropEcho refunds are visible across reducers", () => {
    const budget = sharedBudget();
    const a = createReducer("a", budget);
    const b = createReducer("b", budget);
    echo(a, "gone", pngB64);
    echo(b, "stays", pngB64);
    a.restore([]);
    assert.equal(budget.current(), png.byteLength, "only B's contribution remains after A's full discard");
    // dropEcho refunds on the shared budget too (CR-01 parity).
    const drop = (b as unknown as { dropEcho(): TimelineOp | null }).dropEcho();
    assert.ok(drop && drop.kind === "remove");
    assert.equal(budget.current(), 0);
    const op = echo(b, "retry", pngB64);
    assert.ok(attachmentsOf(op)[0]?.preview, "refunded bytes accept a fresh echo");
  });
});
