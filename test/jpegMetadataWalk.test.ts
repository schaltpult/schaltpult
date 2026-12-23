// F41: the JPEG marker walk accepts real files with large EXIF/ICC/MPF
// metadata before SOF, stays bounded by the walk/size caps, and caps the
// number of segments so a hostile file cannot make the walk expensive.

import assert from "node:assert/strict";
import { validateImageBlock, type ImageBlockVerdict } from "../src/timeline/imageIngress.js";

const b64 = (buf: Uint8Array): string => Buffer.from(buf).toString("base64");

function segment(marker: number, length: number): Buffer {
  const b = Buffer.alloc(length + 2);
  b[0] = 0xff;
  b[1] = marker;
  b.writeUInt16BE(length, 2);
  return b;
}

function sof0(width: number, height: number): Buffer {
  return Buffer.from([
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  ]);
}

function jpegWithMetadata(segments: Buffer[], width = 20, height = 10): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...segments,
    sof0(width, height),
    Buffer.from([0xff, 0xda]),
  ]);
}

function expectAccept(v: ImageBlockVerdict): Extract<ImageBlockVerdict, { accept: unknown }>["accept"] {
  if (!("accept" in v)) assert.fail(`expected accept, got reject ${v.reject.reason}`);
  return v.accept;
}

function expectReject(v: ImageBlockVerdict, reason: string): void {
  if (!("reject" in v)) assert.fail(`expected reject ${reason}, got accept`);
  assert.equal(v.reject.reason, reason);
}

describe("JPEG metadata walk caps (F41)", () => {
  it("reads SOF after more than 64 KiB of metadata segments", () => {
    // 2 x 60 KB APP2 (ICC/XMP-sized) before SOF: ~120 KB of metadata.
    const metadata = [segment(0xe2, 60_000), segment(0xe2, 60_000)];
    const accept = expectAccept(
      validateImageBlock({ data: b64(jpegWithMetadata(metadata, 640, 480)), mimeType: "image/jpeg" }, { usedBytes: 0 }),
    );
    assert.equal(accept.width, 640);
    assert.equal(accept.height, 480);
  });

  it("still rejects when SOF lies beyond the 1 MiB walk cap", () => {
    const metadata = Array.from({ length: 18 }, () => segment(0xe2, 60_000));
    expectReject(
      validateImageBlock({ data: b64(jpegWithMetadata(metadata)), mimeType: "image/jpeg" }, { usedBytes: 0 }),
      "unreadable-dims",
    );
  });

  it("rejects a hostile file with more segments than the segment cap even within the walk cap", () => {
    const metadata = Array.from({ length: 300 }, () => segment(0xe0, 2));
    expectReject(
      validateImageBlock({ data: b64(jpegWithMetadata(metadata)), mimeType: "image/jpeg" }, { usedBytes: 0 }),
      "unreadable-dims",
    );
  });
});
