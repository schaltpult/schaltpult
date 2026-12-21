// 15-02 (IMG-08 real-policy proof): a host-messaged image item must actually
// decode in real Chromium under the REAL production CSP meta (15-01
// openRendererCsp shell), and a deliberately narrowed img-src (no data:) must
// block the decode — proving the policy is live, not decorative.
import { test, expect } from "@playwright/test";
import { openRendererCsp } from "./support/rendererHarness.js";

// Real 1×1 PNG (IHDR + IDAT + IEND) — decodes in Chromium; a header-only
// stub would not.
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const IMAGE_ITEM = {
  type: "image",
  id: "img-csp-1",
  src: `data:image/png;base64,${PNG_B64}`,
  alt: "Image 1×1",
  title: "Image 1×1 · 70 B",
  width: 1,
  height: 1,
  size: 70,
  hash: "0".repeat(64),
  animated: false,
  playLabel: "Animated image 1×1 — select to play",
};

async function naturalWidths(page: import("@playwright/test").Page): Promise<number[]> {
  return page.locator("img.image-frame").evaluateAll((els) =>
    els.map((el) => (el as HTMLImageElement).naturalWidth));
}

test("real decode under the real CSP meta: naturalWidth > 0", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRendererCsp(ctx);
  try {
    await r.showChat();
    await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: IMAGE_ITEM } });
    await expect(r.page.locator("img.image-frame")).toHaveCount(1);
    await expect
      .poll(() => naturalWidths(r.page), { message: "image decodes under the real policy" })
      .toEqual([1]);
    expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("control: narrowed img-src without data: blocks the decode (policy is live)", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRendererCsp(ctx, "https: http:");
  try {
    await r.showChat();
    await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: IMAGE_ITEM } });
    await expect(r.page.locator("img.image-frame")).toHaveCount(1);
    // Give the (blocked) load a moment to settle, then assert no decode.
    await r.page.waitForTimeout(300);
    expect(await naturalWidths(r.page)).toEqual([0]);
    expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
  } finally {
    await ctx.close();
  }
});
