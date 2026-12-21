// 16-05 (G-16-1, EVID-01 enabler): the user's own sent images render inline
// under the user echo row. Reducer-level: echoUser accepts optional image
// payloads, runs them through the same host-side validateImageBlock gates as
// agent images (base64/mime/sniff/dims/chat budget), stores only the validated
// preview, and rejects degrade to the existing label-only row. Renderer-level:
// the user row builds an img.image-frame from the preview, attribute-verbatim
// (Phase-14/15 rule: the renderer never formats strings). Inline fixtures
// only; no child processes, no I/O (mocha hang rule).

import assert from "node:assert/strict";
import { createTimelineReducer } from "../../src/timeline/reducer.js";
import type { ImageItem, TimelineItem, TimelineOp } from "../../src/timeline/types.js";
import { MAX_CHAT_IMAGE_BYTES as CHAT_CAP } from "../../src/timeline/imageIngress.js";
import { renderer } from "../support/fakeDom.js";
import type { Element } from "../support/fakeDom.js";
import { pngWith } from "../support/png.js";

const b64 = (buf: Uint8Array): string => Buffer.from(buf).toString("base64");

type EchoAttachment = { name: string; kind: string; image?: { data: string; mimeType: string } };
type PersistedEntry = { name: string; kind: string; image?: unknown; preview?: {
  src: string; width: number; height: number; size: number; hash: string; alt: string; title: string;
} };

const png = pngWith(64, 48);
const pngB64 = b64(png);

/** Widened echoUser input (16-05) — cast until the reducer ships the type. */
type EchoUserWide = (text: string, attachments?: EchoAttachment[]) => TimelineOp;
function assertAppend(op: TimelineOp): Extract<TimelineOp, { kind: "append" }> {
  if (op.kind !== "append") assert.fail(`expected append, got ${op.kind}`);
  return op as Extract<TimelineOp, { kind: "append" }>;
}

describe("reducer.echoUser image previews (16-05 G-16-1)", () => {
  it("a valid pasted PNG yields a validated preview on the echoed user row (data: src, dims, size, hash, alt=name)", () => {
    const r = createTimelineReducer("c");
    const op = assertAppend((r.echoUser as EchoUserWide)("see this", [{ name: "pasted-image-1.png", kind: "image", image: { data: pngB64, mimeType: "image/png" } }]));
    const item = op.item as { type: string; attachments?: PersistedEntry[] };
    assert.equal(item.type, "user");
    const entry = item.attachments?.[0];
    assert.ok(entry, "attachment entry present");
    assert.equal(entry!.name, "pasted-image-1.png");
    assert.equal(entry!.kind, "image");
    assert.ok(entry!.preview, "preview present on accept");
    assert.equal(entry!.preview!.src, `data:image/png;base64,${pngB64}`);
    assert.equal(entry!.preview!.width, 64);
    assert.equal(entry!.preview!.height, 48);
    assert.equal(entry!.preview!.size, png.byteLength);
    assert.match(entry!.preview!.hash, /^[0-9a-f]{64}$/);
    assert.equal(entry!.preview!.alt, "pasted-image-1.png");
    assert.equal(entry!.image, undefined, "the raw base64 input is never persisted");
    // snapshot never leaks the input either
    const snap = r.snapshot().find((i) => i.type === "user") as { attachments?: PersistedEntry[] };
    assert.equal(snap.attachments?.[0]?.image, undefined);
    assert.ok(snap.attachments?.[0]?.preview);
  });

  it("an invalid image (declared mime mismatch) degrades to the existing label-only entry — no crash, no reject row", () => {
    const r = createTimelineReducer("c");
    const op = assertAppend((r.echoUser as EchoUserWide)("bad", [{ name: "lie.png", kind: "image", image: { data: pngB64, mimeType: "image/jpeg" } }]));
    const item = op.item as { type: string; attachments?: PersistedEntry[] };
    assert.equal(item.type, "user");
    assert.deepEqual(item.attachments, [{ name: "lie.png", kind: "image" }], "label-only entry unchanged");
  });

  it("non-image attachments keep byte-identical label behavior", () => {
    const r = createTimelineReducer("c");
    const op = assertAppend((r.echoUser as EchoUserWide)("doc", [{ name: "notes.txt", kind: "file" }]));
    const item = op.item as { attachments?: PersistedEntry[] };
    assert.deepEqual(item.attachments, [{ name: "notes.txt", kind: "file" }]);
  });

  it("snapshot() → restore() preserves the preview", () => {
    const r = createTimelineReducer("c");
    (r.echoUser as EchoUserWide)("keep me", [{ name: "shot.png", kind: "image", image: { data: pngB64, mimeType: "image/png" } }]);
    const snap = r.snapshot();
    const r2 = createTimelineReducer("c");
    r2.restore(snap);
    const restored = r2.snapshot().find((i) => i.type === "user") as { attachments?: PersistedEntry[] };
    assert.equal(restored.attachments?.[0]?.preview?.src, `data:image/png;base64,${pngB64}`);
  });
});

describe("timelineView user-row image preview (16-05 G-16-1)", () => {
  const preview = {
    src: `data:image/png;base64,${pngB64}`, width: 64, height: 48,
    size: png.byteLength, hash: "0".repeat(64), alt: "pasted-image-1.png",
    title: `Image 64×48 · ${png.byteLength} B`,
  };

  it("a user row with an attachment preview renders an img.image-frame with verbatim attributes", () => {
    const rd = renderer();
    rd.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: {
      type: "user", id: "user-1", text: "see this",
      attachments: [{ name: "pasted-image-1.png", kind: "image", preview }],
    } } });
    const row = rd.root.find((el) => el.dataset.id === "user-1");
    assert.ok(row, "user row rendered");
    const img = row.children.find((c) => c.tag === "img") as Element | undefined;
    assert.ok(img, "img child rendered under the user row");
    assert.equal(img!.className, "image-frame");
    assert.equal(img!.getAttribute("src"), preview.src);
    assert.equal(img!.getAttribute("alt"), "pasted-image-1.png");
    assert.equal(img!.getAttribute("width"), "64");
    assert.equal(img!.getAttribute("height"), "48");
    assert.equal(img!.getAttribute("loading"), "lazy");
    assert.equal(img!.getAttribute("decoding"), "async");
    // the label summary still renders alongside the preview
    const summary = row.children.find((c) => c.classList.contains("attachments"));
    assert.ok(summary, "Attached: summary kept");
    assert.ok((summary!.textContent ?? "").includes("pasted-image-1.png"));
  });

  it("a user row without previews renders exactly as before (labels only, no img)", () => {
    const rd = renderer();
    rd.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: {
      type: "user", id: "user-2", text: "plain", attachments: [{ name: "a.txt", kind: "file" }],
    } } });
    const row = rd.root.find((el) => el.dataset.id === "user-2")!;
    assert.equal(row.children.find((c) => c.tag === "img"), undefined, "no img without preview");
  });
});

describe("user-echo preview budget, restore, and drop semantics (16-05)", () => {
  const fakeImage = (id: string, size: number): ImageItem =>
    ({ type: "image", id, src: "data:image/png;base64,AAAA", width: 1, height: 1, size, hash: id });
  const userWithPreview = (id: string, size: number): TimelineItem => ({
    type: "user", id, text: "x",
    attachments: [{ name: "n.png", kind: "image", preview: {
      src: "data:image/png;base64,AAAA", width: 1, height: 1, size, hash: "h", alt: "n.png", title: "t",
    } }],
  });

  it("echo previews count against the shared chat budget: a seeded budget rejects the overflow echo to label-only", () => {
    const r = createTimelineReducer("c");
    // Fill the budget to exactly (cap − pngSize) + 1 via restore, so the echo
    // PNG (size png.byteLength) overflows by one byte only if previews count.
    r.restore([fakeImage("img-seed", CHAT_CAP - png.byteLength + 1)]);
    const op = assertAppend((r.echoUser as EchoUserWide)("over", [{ name: "shot.png", kind: "image", image: { data: pngB64, mimeType: "image/png" } }]));
    const item = op.item as { attachments?: PersistedEntry[] };
    assert.deepEqual(item.attachments, [{ name: "shot.png", kind: "image" }], "chat-budget reject → label-only");
  });

  it("restore() recounts imageBudgetUsed including user-echo previews", () => {
    const r = createTimelineReducer("c");
    // Agent images alone leave exactly png.byteLength of headroom; the user
    // preview consumes it, so a follow-up echo PNG must reject — proving the
    // preview (not just item.type === \"image\") feeds the recount.
    r.restore([
      // Without the preview counted, the echo lands exactly at the cap
      // (accepted); with it, one byte over (rejected).
      fakeImage("img-a", CHAT_CAP - 2 * png.byteLength + 1),
      userWithPreview("user-seed", png.byteLength),
    ]);
    const op = assertAppend((r.echoUser as EchoUserWide)("again", [{ name: "shot.png", kind: "image", image: { data: pngB64, mimeType: "image/png" } }]));
    const item = op.item as { attachments?: PersistedEntry[] };
    assert.equal(item.attachments?.[0]?.preview, undefined, "no headroom left once the preview is recounted");
  });

  it("dropEcho withdraws the row and its previewed bytes: a re-echo after snapshot→restore accepts again", () => {
    const r = createTimelineReducer("c");
    // Same seed as above — the budget rejects while the previewed row exists.
    r.restore([fakeImage("img-a", CHAT_CAP - 2 * png.byteLength)]);
    const first = assertAppend((r.echoUser as EchoUserWide)("claimed", [{ name: "a.png", kind: "image", image: { data: pngB64, mimeType: "image/png" } }]));
    assert.ok((first.item as { attachments?: PersistedEntry[] }).attachments?.[0]?.preview, "first echo accepted");
    // Withdraw and replay the surviving timeline: the counter is consistent
    // by construction (the withdrawn preview is absent from the snapshot).
    const drop = (r as unknown as { dropEcho(): TimelineOp | null }).dropEcho();
    assert.ok(drop && drop.kind === "remove", "echo withdrawn");
    const r2 = createTimelineReducer("c");
    r2.restore(r.snapshot());
    const again = assertAppend((r2.echoUser as EchoUserWide)("again", [{ name: "b.png", kind: "image", image: { data: pngB64, mimeType: "image/png" } }]));
    assert.ok((again.item as { attachments?: PersistedEntry[] }).attachments?.[0]?.preview, "freed bytes allow a fresh accept");
  });

  it("CR-01: dropEcho refunds preview bytes on the SAME reducer — a retried failed prompt's preview is accepted", () => {
    const r = createTimelineReducer("c");
    // Fill the budget so exactly one more png fits.
    r.restore([fakeImage("img-a", CHAT_CAP - png.byteLength)]);
    const first = assertAppend((r.echoUser as EchoUserWide)("attempt", [{ name: "a.png", kind: "image", image: { data: pngB64, mimeType: "image/png" } }]));
    assert.ok((first.item as { attachments?: PersistedEntry[] }).attachments?.[0]?.preview, "first echo accepted");
    const drop = (r as unknown as { dropEcho(): TimelineOp | null }).dropEcho();
    assert.ok(drop && drop.kind === "remove", "echo withdrawn");
    // Without the refund the retry hits chat-budget and degrades to label-only.
    const retry = assertAppend((r.echoUser as EchoUserWide)("retry", [{ name: "b.png", kind: "image", image: { data: pngB64, mimeType: "image/png" } }]));
    assert.ok((retry.item as { attachments?: PersistedEntry[] }).attachments?.[0]?.preview, "refunded bytes let the retry preview through");
  });
});
