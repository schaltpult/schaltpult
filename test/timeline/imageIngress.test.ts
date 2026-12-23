// 14-02 (IMG-02/IMG-03/IMG-05): Layer-1 adversarial corpus for the pure
// host validator src/timeline/imageIngress.ts — header dimension parsers
// (PNG/JPEG/GIF/WebP), pixel/side budget, SVG text-prefix detection,
// mime-mismatch, chat-budget boundary. Inline binary fixtures only; no
// child processes, no I/O (mocha hang rule).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  IMAGE_REJECT_REASONS,
  type ImageBlockVerdict,
  MAX_CHAT_IMAGE_BYTES,
  MAX_IMAGE_BASE64_CHARS,
  MAX_IMAGE_BYTES,
  validateImageBlock,
} from "../../src/timeline/imageIngress.js";
import { formatSize } from "../../src/util/format.js";
import { SOAK_IMAGE_GIF_BASE64 } from "../mocks/agent.js";
import { pngWith } from "../support/png.js";

const b64 = (buf: Uint8Array): string => Buffer.from(buf).toString("base64");

function expectAccept(v: ImageBlockVerdict, ctx = "") {
  if (!("accept" in v)) assert.fail(`expected accept${ctx ? ` (${ctx})` : ""}, got reject ${v.reject.reason}`);
  return v.accept;
}

function expectReject(v: ImageBlockVerdict, reason: string, ctx = "") {
  if (!("reject" in v)) assert.fail(`expected reject ${reason}${ctx ? ` (${ctx})` : ""}, got accept`);
  assert.equal(v.reject.reason, reason, ctx);
  return v.reject;
}

/** GIF logical screen descriptor with LE u16 width/height at 6-9. */
function gifWith(width: number, height: number): Buffer {
  const b = Buffer.alloc(13); // header + LSD + one trailing byte
  b.write("GIF89a", 0, "latin1");
  b.writeUInt16LE(width, 6);
  b.writeUInt16LE(height, 8);
  return b;
}

/** SOF0 segment (height/width BE u16) for the JPEG builder. */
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

/** RIFF/WEBP container wrapping one chunk. */
function webpChunk(fourcc: string, payload: number[]): Buffer {
  const body = Buffer.alloc(12 + 8 + payload.length);
  body.write("RIFF", 0, "latin1");
  body.writeUInt32LE(4 + 8 + payload.length, 4);
  body.write("WEBP", 8, "latin1");
  body.write(fourcc, 12, "latin1");
  body.writeUInt32LE(payload.length, 16);
  Buffer.from(payload).copy(body, 20);
  return body;
}

/** VP8 lossy keyframe payload (frame tag + start code + 14-bit dims;
 * the 14-bit fields hold the actual dimensions — no −1 convention). */
function vp8Payload(width: number, height: number): number[] {
  return [
    0x30, 0x01, 0x00, // keyframe frame tag
    0x9d, 0x01, 0x2a, // keyframe start code
    width & 0xff, (width >> 8) & 0xff,
    height & 0xff, (height >> 8) & 0xff,
  ];
}

/** VP8L payload: 0x2F signature + LE32 word (w-1 bits 0-13, h-1 bits 14-27). */
function vp8lPayload(width: number, height: number): number[] {
  const word = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  return [0x2f, word & 0xff, (word >> 8) & 0xff, (word >> 16) & 0xff, (word >> 24) & 0xff];
}

/** VP8X payload: flags/reserved 4 bytes + 24-bit LE canvas-1 fields. */
function vp8xPayload(width: number, height: number): number[] {
  const w = width - 1;
  const h = height - 1;
  return [
    0x10, 0, 0, 0, // alpha flag + reserved
    w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff,
    h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff,
  ];
}

const PNG_1X1 = pngWith(1, 1);

describe("imageIngress header dimension parsers (IMG-03)", () => {
  it("GIF logical screen descriptor: LE u16 width/height at bytes 6-9", () => {
    const a = expectAccept(validateImageBlock({ data: b64(gifWith(800, 542)) }, { usedBytes: 0 }));
    assert.equal(a.width, 800);
    assert.equal(a.height, 542);
  });

  it("JPEG plain SOF0: BE height/width in the segment after length/precision", () => {
    const a = expectAccept(validateImageBlock({ data: b64(jpegFrom([sof0(320, 240)])) }, { usedBytes: 0 }));
    assert.equal(a.width, 320);
    assert.equal(a.height, 240);
  });

  it("JPEG with EXIF APP1 before SOF still reads SOF", () => {
    const exif = [0xff, 0xe1, 0x00, 0x10, ...Array(14).fill(0x00)];
    const a = expectAccept(validateImageBlock({ data: b64(jpegFrom([exif, sof0(640, 480)])) }, { usedBytes: 0 }));
    assert.equal(a.width, 640);
    assert.equal(a.height, 480);
  });

  it("JPEG with 0xFF stuffing between markers and multiple APPn/COM skips fills", () => {
    const stuffed = [0xff, 0xff, 0xff, 0xe0, 0x00, 0x04, 0, 0];
    const com = [0xff, 0xfe, 0x00, 0x04, 0x41, 0x42];
    const a = expectAccept(validateImageBlock({ data: b64(jpegFrom([stuffed, com, sof0(100, 50)])) }, { usedBytes: 0 }));
    assert.equal(a.width, 100);
    assert.equal(a.height, 50);
  });

  it("WebP VP8 lossy: keyframe start code + 14-bit dims (A2 falsification)", () => {
    const a = expectAccept(validateImageBlock({ data: b64(webpChunk("VP8 ", vp8Payload(320, 240))) }, { usedBytes: 0 }));
    assert.equal(a.width, 320);
    assert.equal(a.height, 240);
  });

  it("real-encoder WebP fixtures parse to their true dimensions (A2 discharge, 14-VERIFICATION item 2)", () => {
    // libwebp-encoded files from Google's WebP gallery; ground truth from the
    // gallery's published dimensions (independent of this parser)
    const cases: [string, number, number][] = [
      ["gallery-550x368.webp", 550, 368],
      ["gallery-1280x720.webp", 1280, 720],
    ];
    for (const [name, width, height] of cases) {
      const a = expectAccept(validateImageBlock(
        { data: readFileSync(join(__dirname, "..", "..", "..", "test", "fixtures", "webp", name)).toString("base64") },
        { usedBytes: 0 },
      ));
      assert.equal(a.width, width, name);
      assert.equal(a.height, height, name);
    }
  });

  it("WebP VP8L lossless: 0x2F signature + packed 14-bit w-1/h-1 (A2 falsification)", () => {
    const a = expectAccept(validateImageBlock({ data: b64(webpChunk("VP8L", vp8lPayload(320, 240))) }, { usedBytes: 0 }));
    assert.equal(a.width, 320);
    assert.equal(a.height, 240);
  });

  it("WebP VP8X extended: 24-bit LE canvas-1 fields (chunk payload after 8-byte header)", () => {
    const a = expectAccept(validateImageBlock({ data: b64(webpChunk("VP8X", vp8xPayload(320, 240))) }, { usedBytes: 0 }));
    assert.equal(a.width, 320);
    assert.equal(a.height, 240);
  });

  it("truncated headers reject unreadable-dims per format", () => {
    const cases: [string, Buffer][] = [
      ["png", pngWith(1, 1).subarray(0, 20)],
      ["gif", gifWith(1, 1).subarray(0, 8)],
      ["jpeg", jpegFrom([[0xff, 0xc0, 0x00]])],
      ["webp", webpChunk("VP8 ", [0x30, 0x01])],
    ];
    for (const [name, bytes] of cases) {
      const r = expectReject(validateImageBlock({ data: b64(bytes) }, { usedBytes: 0 }), "unreadable-dims", name);
      assert.equal(r.label, IMAGE_REJECT_REASONS["unreadable-dims"], name);
    }
  });

  it("PNG first chunk not IHDR rejects unreadable-dims", () => {
    const b = pngWith(1, 1);
    b.write("IDAT", 12, "latin1");
    expectReject(validateImageBlock({ data: b64(b) }, { usedBytes: 0 }), "unreadable-dims");
  });

  it("PNG IHDR width 0 or height 0 rejects unreadable-dims", () => {
    for (const [w, h] of [[0, 1], [1, 0]] as const) {
      expectReject(validateImageBlock({ data: b64(pngWith(w, h)) }, { usedBytes: 0 }), "unreadable-dims", `${w}x${h}`);
    }
  });

  it("decode bomb: PNG IHDR claiming 20000x20000 with tiny content rejects oversize-dimensions", () => {
    const r = expectReject(validateImageBlock({ data: b64(pngWith(20000, 20000)) }, { usedBytes: 0 }), "oversize-dimensions");
    assert.equal(r.label, "Image not shown — 20000×20000 exceeds the dimension budget");
  });

  it("GIF 65535x65535 rejects oversize-dimensions", () => {
    const r = expectReject(validateImageBlock({ data: b64(gifWith(65535, 65535)) }, { usedBytes: 0 }), "oversize-dimensions");
    assert.equal(r.label, "Image not shown — 65535×65535 exceeds the dimension budget");
  });

  it("VP8X near-spec-max canvas rejects oversize-dimensions, not overflow", () => {
    const r = expectReject(
      validateImageBlock({ data: b64(webpChunk("VP8X", vp8xPayload(16_777_216, 16_777_216))) }, { usedBytes: 0 }),
      "oversize-dimensions",
    );
    assert.equal(r.label, "Image not shown — 16777216×16777216 exceeds the dimension budget");
  });

  it("per-side cap rejects even when the pixel product passes", () => {
    // 40000 x 100 = 4,000,000 pixels (< 33 MP) but width > 32,768.
    const r = expectReject(validateImageBlock({ data: b64(pngWith(40000, 100)) }, { usedBytes: 0 }), "oversize-dimensions");
    assert.equal(r.label, "Image not shown — 40000×100 exceeds the dimension budget");
  });

  it("boundary: 32768 x 1024 (pixels and sides within budget) accepts", () => {
    const a = expectAccept(validateImageBlock({ data: b64(pngWith(32768, 1024)) }, { usedBytes: 0 }));
    assert.equal(a.width, 32768);
  });

  it("JPEG walk bomb: no SOF before SOS rejects unreadable-dims without looping", () => {
    const sos = [0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00];
    expectReject(validateImageBlock({ data: b64(jpegFrom([sos])) }, { usedBytes: 0 }), "unreadable-dims");
  });

  it("JPEG walk bomb: no SOF before the end of the data rejects unreadable-dims", () => {
    // ~130 COM segments of 512 bytes each: >64 KiB but under the walk cap, no SOF.
    const seg = [0xff, 0xfe, 0x02, 0x00, ...Array(510).fill(0x61)];
    const parts = Array.from({ length: 130 }, () => seg);
    expectReject(validateImageBlock({ data: b64(jpegFrom(parts)) }, { usedBytes: 0 }), "unreadable-dims");
  });
});

describe("imageIngress SVG detection (IMG-02, T-14-04)", () => {
  const svgCases: [string, string][] = [
    ["plain <svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"],
    ["<?xml prolog", "<?xml version=\"1.0\"?><svg/>"],
    ["BOM + <svg", "\uFEFF<svg/>"],
    ["whitespace + <svg", "\n\t <svg onload=\"alert(1)\">"],
    ["uppercase variant", "<SVG/>"],
    ["case-mixed prolog", "<?XML version=\"1.0\"?><svg/>"],
  ];
  for (const [name, text] of svgCases) {
    it(`rejects svg (${name}) with the pinned label`, () => {
      const r = expectReject(validateImageBlock({ data: b64(Buffer.from(text, "utf8")) }, { usedBytes: 0 }), "svg", name);
      assert.equal(r.label, "Image not shown — SVG images are not supported", name);
    });
  }

  it("an SVG declared image/png still rejects svg, never unknown-magic", () => {
    expectReject(
      validateImageBlock(
        { data: b64(Buffer.from("<svg onload=\"alert(1)\"></svg>", "utf8")), mimeType: "image/png" },
        { usedBytes: 0 },
      ),
      "svg",
    );
  });
});

describe("imageIngress mime-mismatch gate (IMG-02)", () => {
  it("valid PNG declared image/jpeg rejects mime-mismatch with echoed mimes", () => {
    const r = expectReject(validateImageBlock({ data: b64(PNG_1X1), mimeType: "image/jpeg" }, { usedBytes: 0 }), "mime-mismatch");
    assert.equal(r.label, "Image not shown — declared image/jpeg, sniffed image/png");
  });

  it("WR-01: an oversized declared mime is truncated and control chars collapsed in the label", () => {
    const r = expectReject(
      validateImageBlock({ data: b64(PNG_1X1), mimeType: "image/jpeg" + "\nX".repeat(200) }, { usedBytes: 0 }),
      "mime-mismatch",
    );
    assert.equal(r.label.length < 130, true, "label stays bounded");
    assert.ok(r.label.startsWith("Image not shown — declared image/jpeg"), r.label);
    assert.ok(!r.label.includes("\n"), "no raw control chars echoed");
  });

  it("absent declared mime accepts; matching declared mime accepts", () => {
    expectAccept(validateImageBlock({ data: b64(PNG_1X1) }, { usedBytes: 0 }));
    expectAccept(validateImageBlock({ data: b64(PNG_1X1), mimeType: "image/png" }, { usedBytes: 0 }));
  });

  it("declared mime is never echoed outside the mime-mismatch label", () => {
    // the oversize-dimensions path (declared mime matches the sniff) must not name the mime
    const r = expectReject(
      validateImageBlock({ data: b64(pngWith(20000, 20000)), mimeType: "image/png" }, { usedBytes: 0 }),
      "oversize-dimensions",
    );
    assert.ok(!r.label.includes("image/png"));
  });
});

describe("imageIngress chat-budget gate boundary (IMG-04)", () => {
  it("usedBytes + size == 64 MiB exactly accepts; one byte over rejects chat-budget", () => {
    const size = PNG_1X1.length;
    expectAccept(validateImageBlock({ data: b64(PNG_1X1) }, { usedBytes: MAX_CHAT_IMAGE_BYTES - size }), "exact boundary");
    const over = expectReject(
      validateImageBlock({ data: b64(PNG_1X1) }, { usedBytes: MAX_CHAT_IMAGE_BYTES - size + 1 }, ),
      "chat-budget",
    );
    assert.equal(
      over.label,
      "Chat image budget (64 MB) reached — image not shown; earlier images are unchanged",
    );
  });

  it("rejected blocks consume nothing: a chat-budget reject followed by a small accept still accepts", () => {
    const used = MAX_CHAT_IMAGE_BYTES - PNG_1X1.length + 1;
    expectReject(validateImageBlock({ data: b64(PNG_1X1) }, { usedBytes: used }), "chat-budget");
    // caller only bumps usedBytes on accept — simulate that
    expectReject(validateImageBlock({ data: b64(PNG_1X1) }, { usedBytes: used }), "chat-budget");
    expectAccept(validateImageBlock({ data: b64(PNG_1X1) }, { usedBytes: 0 }));
  });
});

describe("imageIngress layering (14-02 Task 1)", () => {
  it("host module imports no webview code (src/timeline/imageIngress.ts)", () => {
    const src = readFileSync(join(__dirname, "..", "..", "..", "src", "timeline", "imageIngress.ts"), "utf8");
    assert.ok(!src.includes("../webview"));
  });

  it("formatSize is the shared decimal formatter used by labels (A1: MB, not MiB)", () => {
    assert.equal(formatSize(3_400_000), "3.4 MB");
  });
});

// 15-02 (IMG-07): the accept verdict carries host-built presentation
// strings — the renderer consumes them verbatim and never formats.
describe("imageIngress accept presentation strings (15-02)", () => {
  it("a PNG accept carries alt/title with exact U+00D7 dims and formatSize bytes, animated false", () => {
    const png = pngWith(1280, 720);
    const a = expectAccept(validateImageBlock({ data: b64(png) }, { usedBytes: 0 }));
    assert.equal(a.alt, "Image 1280×720");
    assert.equal(a.title, `Image 1280×720 · ${formatSize(png.length)}`);
    assert.equal(a.animated, false);
    assert.equal(a.playLabel, "Animated image 1280×720 — select to play");
  });

  it("a GIF accept sets animated true (sniffed === image/gif); PNG/JPEG/WebP stay false", () => {
    const gif = expectAccept(validateImageBlock({ data: b64(gifWith(800, 542)) }, { usedBytes: 0 }));
    assert.equal(gif.animated, true);
    assert.equal(gif.alt, "Image 800×542");
    assert.equal(gif.playLabel, "Animated image 800×542 — select to play");
    const jpeg = expectAccept(validateImageBlock({ data: b64(jpegFrom([sof0(320, 240)])) }, { usedBytes: 0 }));
    assert.equal(jpeg.animated, false);
    const webp = expectAccept(validateImageBlock({ data: b64(webpChunk("VP8 ", vp8Payload(320, 240))) }, { usedBytes: 0 }));
    assert.equal(webp.animated, false);
  });
});

describe("imageIngress constants sanity", () => {
  it("caps stay pinned", () => {
    assert.equal(MAX_IMAGE_BYTES, 2_097_152);
    assert.equal(MAX_CHAT_IMAGE_BYTES, 67_108_864);
    assert.equal(MAX_IMAGE_BASE64_CHARS, 2_796_204);
  });
});

describe("imageIngress reason table (IMG-05, byte-exact pins)", () => {
  it("all 8 pinned strings match 14-UI-SPEC lines 104-113 exactly", () => {
    assert.deepEqual(IMAGE_REJECT_REASONS, {
      "oversize-bytes": "Image not shown — {size} exceeds the 2 MiB per-image limit",
      "chat-budget": "Chat image budget (64 MB) reached — image not shown; earlier images are unchanged",
      "invalid-base64": "Image not shown — invalid base64 encoding",
      "unknown-magic": "Image not shown — unrecognized image format",
      "mime-mismatch": "Image not shown — declared {declared}, sniffed {sniffed}",
      "svg": "Image not shown — SVG images are not supported",
      "oversize-dimensions": "Image not shown — {width}×{height} exceeds the dimension budget",
      "unreadable-dims": "Image not shown — image dimensions could not be read",
    });
  });

  it("oversize-bytes interpolates via the shared decimal formatter (A1: MB)", () => {
    // 2,097,153 decoded bytes → "2.1 MB"
    const big = Buffer.alloc(MAX_IMAGE_BYTES + 1, 1);
    const r = expectReject(validateImageBlock({ data: b64(big) }, { usedBytes: 0 }), "oversize-bytes");
    assert.equal(r.label, `Image not shown — ${formatSize(MAX_IMAGE_BYTES + 1)} exceeds the 2 MiB per-image limit`);
    assert.equal(r.label, "Image not shown — 2.1 MB exceeds the 2 MiB per-image limit");
  });

  it("oversize-dimensions and mime-mismatch interpolations are byte-exact", () => {
    const d = expectReject(validateImageBlock({ data: b64(pngWith(40000, 100)) }, { usedBytes: 0 }), "oversize-dimensions");
    assert.equal(d.label, "Image not shown — 40000×100 exceeds the dimension budget");
    const m = expectReject(validateImageBlock({ data: b64(PNG_1X1), mimeType: "image/jpeg" }, { usedBytes: 0 }), "mime-mismatch");
    assert.equal(m.label, "Image not shown — declared image/jpeg, sniffed image/png");
  });
});

describe("imageIngress base64 policy corpus (IMG-02)", () => {
  it("canonical base64 of a valid PNG accepts", () => {
    expectAccept(validateImageBlock({ data: b64(PNG_1X1) }, { usedBytes: 0 }));
  });

  it("URL-safe alphabet (-_) rejects invalid-base64", () => {
    const data = b64(Buffer.alloc(64, 0xff)).replaceAll("/", "_"); // 0xff bytes encode as all "/"
    expectReject(validateImageBlock({ data }, { usedBytes: 0 }), "invalid-base64");
  });

  it("missing padding rejects invalid-base64", () => {
    const data = b64(Buffer.alloc(64, 7)).slice(0, -1); // drop one '='
    expectReject(validateImageBlock({ data }, { usedBytes: 0 }), "invalid-base64");
  });

  it("embedded whitespace and newline reject invalid-base64", () => {
    const data = b64(Buffer.alloc(64, 7));
    const withSpace = data.slice(0, 10) + " " + data.slice(10);
    expectReject(validateImageBlock({ data: withSpace }, { usedBytes: 0 }), "invalid-base64");
    const withNewline = data.slice(0, 10) + "\n" + data.slice(10);
    expectReject(validateImageBlock({ data: withNewline }, { usedBytes: 0 }), "invalid-base64");
  });

  it("empty string rejects with reason empty folded into the invalid-base64 label", () => {
    const r = expectReject(validateImageBlock({ data: "" }, { usedBytes: 0 }), "empty");
    assert.equal(r.label, "Image not shown — invalid base64 encoding");
  });

  it("non-canonical re-encode (trailing bits set) rejects invalid-base64", () => {
    // "QR==" decodes then re-encodes to "QQ==" — round-trip mismatch
    expectReject(validateImageBlock({ data: "QR==" }, { usedBytes: 0 }), "invalid-base64");
  });

  it("char length exactly MAX_IMAGE_BASE64_CHARS passes the length gate (then trips the byte cap)", () => {
    const data = "A".repeat(MAX_IMAGE_BASE64_CHARS); // canonical zeros, 2,097,153 decoded bytes
    expectReject(validateImageBlock({ data }, { usedBytes: 0 }), "oversize-bytes");
  });

  it("char length cap+1 rejects oversize-bytes BEFORE any decode (non-canonical tail still oversize)", () => {
    const data = "A".repeat(MAX_IMAGE_BASE64_CHARS) + "!";
    expectReject(validateImageBlock({ data }, { usedBytes: 0 }), "oversize-bytes");
  });

  it("WR-02: non-multiple-of-4 over-cap strings get the floor estimate, never an over-report", () => {
    // 2,796,207 chars (% 4 === 3): floor(len*3/4) = 2,097,155 bytes — "2.1 MB"
    const data = "A".repeat(MAX_IMAGE_BASE64_CHARS + 2);
    const r = expectReject(validateImageBlock({ data }, { usedBytes: 0 }), "oversize-bytes");
    assert.equal(r.label, "Image not shown — 2.1 MB exceeds the 2 MiB per-image limit");
  });

  it("decoded exactly 2,097,152 bytes passes the byte cap (then unknown-magic); 2,097,153 rejects oversize-bytes", () => {
    const at = Buffer.alloc(MAX_IMAGE_BYTES, 1).toString("base64");
    expectReject(validateImageBlock({ data: at }, { usedBytes: 0 }), "unknown-magic");
    const over = Buffer.alloc(MAX_IMAGE_BYTES + 1, 1).toString("base64");
    expectReject(validateImageBlock({ data: over }, { usedBytes: 0 }), "oversize-bytes");
  });

  it("unknown magic bytes reject unknown-magic with the pinned label", () => {
    const r = expectReject(
      validateImageBlock({ data: b64(Buffer.from("not an image at all, just text", "utf8")) }, { usedBytes: 0 }),
      "unknown-magic",
    );
    assert.equal(r.label, "Image not shown — unrecognized image format");
  });
});

// 15-04 (IMG-09): the real two-frame animated GIF87a soak fixture (exported
// from test/mocks/agent.ts as SOAK_IMAGE_GIF_BASE64) clears every Phase-14
// gate — the header parse yields real dimensions and the sniffed image/gif
// mime marks it animated.
describe("imageIngress soak GIF fixture (15-04)", () => {
  it("SOAK_IMAGE_GIF_BASE64 accepts with animated === true and real dimensions", () => {
    const a = expectAccept(validateImageBlock({ data: SOAK_IMAGE_GIF_BASE64, mimeType: "image/gif" }, { usedBytes: 0 }));
    assert.equal(a.animated, true);
    assert.equal(a.alt, "Image 8×8");
    assert.equal(a.playLabel, "Animated image 8×8 — select to play");
  });
});
