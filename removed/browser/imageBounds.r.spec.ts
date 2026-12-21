// Extracted from ./imageBounds.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 15-04 (IMG-07 browser-layer proof): a real oversized image must letterbox
// inside max-width:100% / max-height:300px with object-fit:contain — never
// overflowing the timeline horizontally, never cropping — and appending an
// image while pinned to the bottom must produce ZERO post-decode scroll
// shift (the native width/height attributes reserve the layout box before
// decode). Real decodable PNGs are built with node:zlib at load time.
import { test, expect, type Page } from "@playwright/test";
import { deflateSync } from "node:zlib";
import { openRenderer } from "./support/rendererHarness.js";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, payload: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), payload]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** Real solid-color RGB PNG that decodes in Chromium at any requested size. */
function png(width: number, height: number): string {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor
  const raw = Buffer.alloc(height * (1 + width * 3), 0x20);
  for (let y = 0; y < height; y++) raw[y * (1 + width * 3)] = 0; // filter none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

function imageItem(id: string, width: number, height: number, b64: string) {
  return {
    type: "image" as const,
    id,
    src: `data:image/png;base64,${b64}`,
    alt: `Image ${width}×${height}`,
    title: `Image ${width}×${height}`,
    width,
    height,
    size: Math.floor((b64.length * 3) / 4),
    hash: "0".repeat(64),
    animated: false,
    playLabel: "Animated image — select to play",
  };
}

async function overflowState(page: Page): Promise<{ scrollWidth: number; clientWidth: number }> {
  return page.locator("[data-role='timeline']").evaluate((el) => ({
    scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
  }));
}

const WIDE = png(1200, 800); // aspect 1.5 — width-constrained under a narrow viewport
const TALL = png(400, 1200); // aspect 1/3 — height-capped at 300px, letterboxed
const SIZES: Array<[string, number, number]> = [
  ["below-cap", 200, 140],
  ["exactly-at-cap", 240, 300],
  ["above-cap", 160, 640],
];

test("three images at different sizes render three independently bounded frames (zero-one-many)", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 600 } });
  try {
    const r = await openRenderer(ctx);
    await r.showChat();
    for (const [label, w, h] of SIZES) {
      await r.receive({
        t: "op", chatId: "c1", rev: 1,
        op: { kind: "append", item: imageItem(`img-${label}`, w, h, png(w, h)) },
      });
    }
    const imgs = r.page.locator("img.image-frame");
    await expect(imgs).toHaveCount(3);
    await imgs.evaluateAll((els) => Promise.all((els as HTMLImageElement[]).map((el) => el.decode())));
    const boxes = await imgs.evaluateAll((els) => (els as HTMLImageElement[]).map((i) => ({
      h: i.clientHeight, fit: getComputedStyle(i).objectFit, nw: i.naturalWidth,
    })));
    expect(boxes.map((b) => b.nw)).toEqual([200, 240, 160]);
    for (const b of boxes) {
      expect(b.h, "every frame bounded by the 300px cap").toBeLessThanOrEqual(300);
      expect(b.fit, `frame ${b.nw} keeps content unstretched`).toBe("contain");
    }
    const ov = await overflowState(r.page);
    expect(ov.scrollWidth).toBeLessThanOrEqual(ov.clientWidth);
    expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
  } finally {
    await ctx.close();
  }
});
