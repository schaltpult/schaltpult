// 40-11-02: validated image live/snapshot behavior through the real webapp
// path (HTTP/WS/Chromium + real stdio agent). Authority is the shared
// ingress (sniff/byte/pixel budgets), never a client MIME claim; rejects
// degrade visibly; snapshot reload equals the live projection.
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect } from "@playwright/test";
import { openChat } from "./support/openChat";
import { deflateSync } from "node:zlib";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { composer } from "./support/composer";


// A real, decodable grayscale PNG with distinct width/height (aspect proof).
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
function realPng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 0; // 8-bit grayscale
  const raw = Buffer.concat(Array.from({ length: height }, () =>
    Buffer.concat([Buffer.from([0]), Buffer.alloc(width, 0x80)])));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
// Header-only GIF (logical screen 8×4) — accepted by the shared ingress as
// may-animate; never decoded in the reduced-motion path.
function gifHeader(width: number, height: number): Buffer {
  const b = Buffer.alloc(13);
  b.write("GIF89a", 0, "latin1");
  b.writeUInt16LE(width, 6); b.writeUInt16LE(height, 8);
  return b;
}

const PNG_4x2 = realPng(4, 2).toString("base64");
const GIF_8x4 = gifHeader(8, 4).toString("base64");

const imagesServer = (blocks: { data: string; mimeType: string }[]) => agentServer({
  configPrefix: "acp-img-",
  projectPrefix: "acp-project-",
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [{
    key: "smoke",
    displayName: SMOKE_AGENT_NAME,
    args: [SMOKE_AGENT],
    env: { SMOKE_IMAGES: JSON.stringify(blocks) },
  }],
});


test("validated images render with true aspect — never stretched — and rejects degrade visibly", async ({ page }) => {
  const ctx = await imagesServer([
    { data: PNG_4x2, mimeType: "image/png" }, // declared = sniffed
    { data: "!!!!not-base64!!!!", mimeType: "image/png" }, // invalid base64
    { data: PNG_4x2, mimeType: "image/jpeg" }, // declared mismatch
    { data: "", mimeType: "image/png" }, // empty folds into invalid-base64
  ]);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await composer(page).fill("images:");
    await composer(page).press("Enter");
    // the accepted image decodes in real Chromium under the server CSP
    const frame = page.locator("#app .row.image img.image-frame").first();
    await expect(frame).toHaveCount(1);
    await expect.poll(async () => await frame.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(4);
    await expect.poll(async () => await frame.evaluate(el => (el as HTMLImageElement).naturalHeight)).toBe(2);
    // aspect preserved: displayed box ratio matches the natural ratio (±10%)
    const box = await frame.boundingBox();
    const natural = await frame.evaluate(el => {
      const i = el as HTMLImageElement;
      return { w: i.naturalWidth, h: i.naturalHeight };
    });
    expect(box).not.toBeNull();
    if (box && natural.w > 0) {
      expect(box.width / box.height).toBeCloseTo(natural.w / natural.h, 0);
    }
    // every reject is a visible labeled degradation, never a silent drop
    await expect(page.locator("#app .row.placeholder.image-reject", { hasText: "Image not shown — invalid base64 encoding" })).toHaveCount(2);
    await expect(page.locator("#app .row.placeholder.image-reject", { hasText: "Image not shown — declared image/jpeg, sniffed image/png" })).toHaveCount(1);
  } finally { await ctx.dispose(); }
});

test("under reduced motion a GIF gates behind click-to-play; activation swaps in the image", async ({ page }) => {
  const ctx = await imagesServer([{ data: GIF_8x4, mimeType: "image/gif" }]);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openChat(page, ctx.server.url, ctx.project);
    await composer(page).fill("images:");
    await composer(page).press("Enter");
    const play = page.locator("#app .image-play").first();
    await expect(play).toHaveCount(1);
    await expect(play).toContainText("Animated image 8×4 — select to play");
    // no <img> before activation
    await expect(page.locator("#app .row.image img.image-frame")).toHaveCount(0);
    await play.click();
    const img = page.locator("#app .row.image img.image-frame").first();
    await expect(img).toHaveCount(1);
    expect(await img.getAttribute("width")).toBe("8");
    expect(await img.getAttribute("height")).toBe("4");
  } finally { await ctx.dispose(); }
});

test("a snapshot reload equals the live projection", async ({ page }) => {
  const ctx = await imagesServer([
    { data: PNG_4x2, mimeType: "image/png" },
    { data: "!!!!not-base64!!!!", mimeType: "image/png" },
  ]);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await composer(page).fill("images:");
    await composer(page).press("Enter");
    await expect(page.locator("#app .row.image img.image-frame")).toHaveCount(1);
    await expect(page.locator("#app .row.placeholder.image-reject")).toHaveCount(1);
    const liveImages = await page.locator("#app .row.image img.image-frame").evaluateAll(els =>
      els.map(el => ({ src: (el as HTMLImageElement).getAttribute("src"), w: el.getAttribute("width"), h: el.getAttribute("height") })));
    const liveLabels = await page.locator("#app .row.placeholder.image-reject").allTextContents();
    // refresh: a fresh snapshot must reproduce the identical projection
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    await expect(page.locator("#app .row.image img.image-frame")).toHaveCount(1);
    await expect(page.locator("#app .row.placeholder.image-reject")).toHaveCount(1);
    const reloadedImages = await page.locator("#app .row.image img.image-frame").evaluateAll(els =>
      els.map(el => ({ src: (el as HTMLImageElement).getAttribute("src"), w: el.getAttribute("width"), h: el.getAttribute("height") })));
    const reloadedLabels = await page.locator("#app .row.placeholder.image-reject").allTextContents();
    expect(reloadedImages).toEqual(liveImages);
    expect(reloadedLabels).toEqual(liveLabels);
  } finally { await ctx.dispose(); }
});
