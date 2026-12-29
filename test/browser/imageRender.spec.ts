// 15-02 (IMG-08 real-policy proof): a host-messaged image item must actually
// decode in real Chromium under the REAL production CSP meta (15-01
// openRendererCsp shell), and a deliberately narrowed img-src (no data:) must
// block the decode — proving the policy is live, not decorative.
import { expect, test, testWithOptions } from "./support/fixtures.js";

// Real 1×1 PNG (IHDR + IDAT + IEND) — decodes in Chromium; a header-only
// stub would not.
import { PNG_70_B64 } from "./support/clipboardFixtures.js";

const IMAGE_ITEM = {
  type: "image",
  id: "img-csp-1",
  src: `data:image/png;base64,${PNG_70_B64}`,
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

/** Wait until each rendered image has finished loading or errored (complete). */
async function imagesSettled(page: import("@playwright/test").Page): Promise<void> {
  await page.locator("img.image-frame").evaluateAll((els) => Promise.all(els.map((el) => new Promise<void>((resolve) => {
    const img = el as HTMLImageElement;
    if (img.complete) { resolve(); return; }
    img.addEventListener("load", () => resolve(), { once: true });
    img.addEventListener("error", () => resolve(), { once: true });
  }))));
}

test("real decode under the real CSP meta: naturalWidth > 0", async ({ cspRenderer: r }) => {
  await r.showChat();
  await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: IMAGE_ITEM } });
  await expect(r.page.locator("img.image-frame")).toHaveCount(1);
  await expect
    .poll(() => naturalWidths(r.page), { message: "image decodes under the real policy" })
    .toEqual([1]);
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
});

testWithOptions("control: narrowed img-src without data: blocks the decode (policy is live)", { cspImgSrc: "https: http:" }, async ({ cspRenderer: r }) => {
  await r.showChat();
  await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: IMAGE_ITEM } });
  await expect(r.page.locator("img.image-frame")).toHaveCount(1);
  // The blocked load settles through load/error (complete), then assert no decode.
  await imagesSettled(r.page);
  expect(await naturalWidths(r.page)).toEqual([0]);
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
});
