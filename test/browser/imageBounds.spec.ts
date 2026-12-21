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

interface Box {
  width: number; height: number; left: number; right: number; bottom: number;
  naturalWidth: number; naturalHeight: number; objectFit: string;
}

async function firstImgBox(page: Page): Promise<Box> {
  return page.locator("img.image-frame").first().evaluate((el) => {
    const i = el as HTMLImageElement;
    const r = i.getBoundingClientRect();
    return {
      width: i.clientWidth, height: i.clientHeight, left: r.left,
      right: r.right, bottom: r.bottom,
      naturalWidth: i.naturalWidth, naturalHeight: i.naturalHeight,
      objectFit: getComputedStyle(i).objectFit,
    };
  });
}

async function overflowState(page: Page): Promise<{ scrollWidth: number; clientWidth: number }> {
  return page.locator("[data-role='timeline']").evaluate((el) => ({
    scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
  }));
}

async function deliver(r: Renderer, item: unknown): Promise<void> {
  await r.showChat();
  await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item } });
}

const WIDE = png(1200, 800); // aspect 1.5 — width-constrained under a narrow viewport
const TALL = png(400, 1200);

test("oversized wide image letterboxes inside max-width:100% — no horizontal overflow, aspect preserved", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 600 } });
  try {
    const r = await openRenderer(ctx);
    await deliver(r, imageItem("img-wide", 1200, 800, WIDE));
    const img = r.page.locator("img.image-frame");
    await expect(img).toHaveCount(1);
    await img.evaluate((el) => (el as HTMLImageElement).decode());
    const box = await firstImgBox(r.page);
    expect(box.naturalWidth, "image really decodes at intrinsic size").toBe(1200);
    expect(box.height, "height capped by width, well under 300px").toBeLessThanOrEqual(300);
    const [ov, tlRect] = await Promise.all([
      overflowState(r.page),
      r.page.locator("[data-role='timeline']").evaluate((el) => {
        const r2 = el.getBoundingClientRect();
        return { left: r2.left, right: r2.right };
      }),
    ]);
    expect(ov.scrollWidth, "no horizontal overflow of the timeline").toBeLessThanOrEqual(ov.clientWidth);
    expect(box.left, "img left edge inside the timeline").toBeGreaterThanOrEqual(tlRect.left - 0.5);
    expect(box.right, "img right edge inside the timeline").toBeLessThanOrEqual(tlRect.right + 0.5);
    // The no-stretch guarantee is object-fit:contain (letterbox painting
    // inside the attribute-reserved box), not box-aspect equality — the
    // shipped CSS caps the box and lets contain preserve the content.
    expect(box.objectFit, "object-fit:contain preserves the painted aspect").toBe("contain");
    expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("tall image is height-capped at 300px with contain letterboxing — content never cropped", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 600 } });
  try {
    const r = await openRenderer(ctx);
    await deliver(r, imageItem("img-tall", 400, 1200, TALL));
    const img = r.page.locator("img.image-frame");
    await expect(img).toHaveCount(1);
    await img.evaluate((el) => (el as HTMLImageElement).decode());
    const box = await firstImgBox(r.page);
    expect(box.height, "max-height:300px caps the frame").toBeLessThanOrEqual(300);
    expect(box.height, "the 300px cap is actually binding for a 1200px-tall image").toBeGreaterThanOrEqual(299);
    const ov = await overflowState(r.page);
    expect(ov.scrollWidth).toBeLessThanOrEqual(ov.clientWidth);
    expect(box.objectFit).toBe("contain");
    expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("pinned-bottom append of an image produces zero scroll shift after decode", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 500 } });
  try {
    const r = await openRenderer(ctx);
    await r.showChat();
    // Fill past the viewport so the timeline scrolls.
    for (let i = 0; i < 30; i++) {
      await r.receive({
        t: "op", chatId: "c1", rev: 1,
        op: { kind: "append", item: { type: "agent_message", id: `m${i}`, html: `<div class='md'><p>filler ${i}</p></div>` } },
      });
    }
    await r.page.locator("[data-role='timeline']").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const item = imageItem("img-pin", 200, 150, png(200, 150));
    await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item } });
    const img = r.page.locator("img.image-frame");
    await expect(img).toHaveCount(1);
    // Let the ScrollBurst microtask flush (it sets scrollTop = scrollHeight).
    await r.page.evaluate(() => Promise.resolve());
    await r.page.waitForTimeout(50);
    const read = () => r.page.locator("[data-role='timeline']").evaluate((el) => ({
      top: el.scrollTop, atBottom: el.scrollHeight - el.scrollTop - el.clientHeight,
    }));
    const before = await read();
    expect(before.atBottom, "pinned follow ran: view sits at the bottom").toBeLessThanOrEqual(1);
    // Decode completes AFTER layout was reserved — scroll must not move.
    await img.evaluate((el) => (el as HTMLImageElement).decode());
    await r.page.waitForTimeout(100);
    const after = await read();
    expect(after.top, "zero scroll shift after decode (attrs reserved the height)").toBe(before.top);
    expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
  } finally {
    await ctx.close();
  }
});
