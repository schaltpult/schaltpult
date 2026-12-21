// Extracted from ./pasteImage.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// ATT-01-PI (09.1-01): pasted-image acceptance, host-side sniffing/caps,
// the image ContentBlock send path, and the composer paste capture — one
// tracer slice paste → chip → wire, per 09.1-CONTEXT (trust boundary:
// renderer bytes are untrusted; the host owns mime, names, caps, base64).

import assert from "node:assert/strict";
import { appendPastedImage, resetPasteCounterForTests } from "../src/attachments/pasteImage.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const GIF_MAGIC = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00", "latin1");
const WEBP_MAGIC = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "latin1");
const TEXT_BYTES = Buffer.from("just some plain text, not an image", "utf8");
const SVG_SCRIPT = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>`,
  "utf8",
);

describe("pasteImage host acceptance (T-9.1-01/T-9.1-02)", () => {
  beforeEach(() => resetPasteCounterForTests());

  it("counts the paste counter per host across accepts (N increments)", () => {
    const first = appendPastedImage([], { bytes: PNG_1X1 }).list[0]!;
    const second = appendPastedImage([], { bytes: JPEG_MAGIC }).list[0]!;
    assert.notEqual(first.name, second.name);
  });
});
