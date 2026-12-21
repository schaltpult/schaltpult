// 16-01 (IMG-06): shared tri-path fixture table for image determinism —
// live streaming vs replaceSnapshot reload vs session/load replay. The
// expected verdict is DERIVED by calling validateImageBlock directly (the
// single authority); the harness re-implements nothing. No child processes;
// I/O limited to committed fixtures.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_CHAT_IMAGE_BYTES,
  MAX_IMAGE_BYTES,
  validateImageBlock,
  type ImageBlockVerdict,
} from "../../src/timeline/imageIngress.js";
import { createTimelineReducer } from "../../src/timeline/reducer.js";
import type { TimelineItem } from "../../src/timeline/types.js";
import { SOAK_IMAGE_GIF_BASE64, SOAK_IMAGE_PNG_BASE64 } from "../mocks/agent.js";
import { pngWith } from "../support/png.js";

export interface Fixture {
  id: string;
  block: Record<string, unknown>;
  /** Budget-ordering seed (IMG-04): the chat-budget reject path is exercised
   * in the UNIT layer only — see the Pitfall-4 comment in the fixture table. */
  usedBytesSeed?: number;
  /** Budget-ordering rejects are unit-layer-only (Pitfall 4). */
  unitOnly?: boolean;
}

/** Expected verdict derived ONCE per fixture from the one authority. */
const expectedCache = new Map<string, ImageBlockVerdict>();
export function expectedVerdict(fixture: Fixture): ImageBlockVerdict {
  let v = expectedCache.get(fixture.id);
  if (v === undefined) {
    v = validateImageBlock(fixture.block, { usedBytes: fixture.usedBytesSeed ?? 0 });
    expectedCache.set(fixture.id, v);
  }
  return v;
}

export const FIXED_NOW = 1_760_000_000_000;

/** Path 1 (live, unit layer): the real reducer ingesting the fixture as an
 * agent_message_chunk image block — the byte source of truth the e2e paths
 * must converge on. */
export function unitPathItems(fixture: Fixture): TimelineItem[] {
  // 25-01 (FIX-04): one pinned clock — the e2e live path cannot inject a clock
  // (it lives inside ChatAggregate), so replay comparisons strip the stamps; a
  // pinned clock here keeps the unit path itself deterministic.
  const reducer = createTimelineReducer("c", { now: () => FIXED_NOW });
  reducer.apply({
    sessionUpdate: "agent_message_chunk",
    messageId: "m1",
    content: fixture.block as { type: string },
  });
  return reducer.snapshot();
}

const b64 = (buf: Uint8Array): string => Buffer.from(buf).toString("base64");

/** SOF0 segment + JPEG wrapper (imageIngress.test.ts builders). */
function sof0(width: number, height: number): number[] {
  return [
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  ];
}
function jpegFrom(parts: number[][]): Buffer {
  return Buffer.from([0xff, 0xd8, ...parts.flat(), 0xff, 0xd9]);
}

/** Accept fixtures — real-encoder bytes only (committed corpus). */
export const acceptFixtures: Fixture[] = [
  // real-encoder 1×1 PNG committed with the soak corpus (test/mocks/agent.ts)
  { id: "png-real-encoder", block: { type: "image", data: SOAK_IMAGE_PNG_BASE64, mimeType: "image/png" } },
  // JPEG via the SOF0 builder (imageIngress.test.ts analog)
  { id: "jpeg-sof0", block: { type: "image", data: b64(jpegFrom([sof0(320, 240)])), mimeType: "image/jpeg" } },
  // real two-frame animated GIF87a (committed soak corpus)
  { id: "gif-real-animated", block: { type: "image", data: SOAK_IMAGE_GIF_BASE64, mimeType: "image/gif" } },
  // real-encoder WebP (committed gallery fixture)
  {
    id: "webp-real-encoder",
    block: {
      type: "image",
      data: readFileSync(join(__dirname, "..", "..", "..", "test", "fixtures", "webp", "gallery-550x368.webp")).toString("base64"),
      mimeType: "image/webp",
    },
  },
];

/** Reject fixtures — expected reason/label derived via expectedVerdict (never
 * re-implemented); rejects carry no hash and are keyed by reason + id. */
export const rejectFixtures: Fixture[] = [
  // Every block declares a mime so the ACP SDK's content-block schema admits
  // it on the e2e wire paths; each verdict still fires before/at the
  // mime-mismatch gate (svg/unknown-magic sniff first, base64/dims/size run
  // earlier), so the declared value never changes the expected reason.
  { id: "svg-payload", block: { type: "image", mimeType: "image/png", data: b64(Buffer.from("<svg onload=\"alert(1)\"></svg>", "utf8")) } },
  { id: "oversize-bytes", block: { type: "image", mimeType: "image/png", data: Buffer.alloc(MAX_IMAGE_BYTES + 1, 1).toString("base64") } },
  { id: "oversize-dimensions", block: { type: "image", mimeType: "image/png", data: b64(pngWith(40000, 100)) } },
  { id: "non-canonical-base64", block: { type: "image", mimeType: "image/png", data: "QR==" } },
  { id: "unknown-magic", block: { type: "image", mimeType: "image/png", data: b64(Buffer.from("not an image at all, just text", "utf8")) } },
  { id: "mime-mismatch", block: { type: "image", data: SOAK_IMAGE_PNG_BASE64, mimeType: "image/jpeg" } },
  { id: "empty", block: { type: "image", mimeType: "image/png", data: "" } },
  // Pitfall 4 (16-RESEARCH Pattern 2): the chat-budget reject is a
  // budget-ORDERING property, not a source-branch property — it is
  // path-sensitive by design (only the reducer that already accepted
  // `usedBytes` worth of bytes rejects). Exercising it through the live/replay
  // e2e paths would require staging accepted bytes ahead of it on every path,
  // and a source-conditional branch keyed on ingestion path is exactly what
  // IMG-06 forbids. Hence: explicitly seeded counter, unit layer only.
  {
    id: "chat-budget",
    unitOnly: true,
    usedBytesSeed: MAX_CHAT_IMAGE_BYTES,
    block: { type: "image", data: SOAK_IMAGE_PNG_BASE64, mimeType: "image/png" },
  },
];
