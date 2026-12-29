// 15-03 (IMG-09): GIF autoplay must respect both motion-reduction signals —
// the OS-level prefers-reduced-motion media query AND the VS Code
// vscode-reduce-motion body class (additive OR, owner decision 2026-10-28).
// Proofs: (a) reducedMotion:"reduce" context gates the GIF behind a native
// click-to-play button; activating it swaps in the autoplaying img; a fresh
// reload re-delivering the same snapshot shows the unplayed row again
// (transient played state, never persisted). (b) The body class alone gates
// identically in a plain context. (c) Motion allowed → plain autoplaying img.
import { expect, test, testWithOptions } from "./support/fixtures.js";
import type { Renderer } from "./support/rendererHarness.js";
import { TINY_GIF_B64 } from "./support/clipboardFixtures.js";

const PLAY_LABEL = "Animated image 1×1 — select to play";
const GIF_ITEM = {
  type: "image",
  id: "img-gif-1",
  src: `data:image/gif;base64,${TINY_GIF_B64}`,
  alt: "Image 1×1",
  title: "Image 1×1 · 42 B",
  width: 1,
  height: 1,
  size: 42,
  hash: "0".repeat(64),
  animated: true,
  playLabel: PLAY_LABEL,
};

async function deliverGif(r: Renderer): Promise<void> {
  await r.showChat();
  await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: GIF_ITEM } });
}

testWithOptions("reducedMotion:reduce context gates the GIF behind click-to-play; play is one-way and transient across reload", { reducedMotion: "reduce" }, async ({ renderer: r }) => {
  await deliverGif(r);
  const btn = r.page.locator("button.image-play");
  await expect(btn).toHaveCount(1);
  await expect(btn).toHaveText(PLAY_LABEL);
  await expect(btn).toHaveAttribute("aria-label", PLAY_LABEL);
  await expect(r.page.locator("img.image-frame")).toHaveCount(0);
  // activate → autoplaying img swaps in, button is gone (no toggle-back)
  await btn.click();
  await expect(r.page.locator("img.image-frame")).toHaveCount(1);
  await expect(r.page.locator("button.image-play")).toHaveCount(0);
  // fresh reload + same snapshot → unplayed row again (played set is transient)
  await r.page.reload();
  await deliverGif(r);
  await expect(r.page.locator("button.image-play")).toHaveCount(1);
  await expect(r.page.locator("img.image-frame")).toHaveCount(0);
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
});

test("vscode-reduce-motion body class alone gates identically in a plain context", async ({ renderer: r }) => {
  // class before render — the signal is evaluated at render time
  await r.page.evaluate(() => document.body.classList.add("vscode-reduce-motion"));
  await deliverGif(r);
  const btn = r.page.locator("button.image-play");
  await expect(btn).toHaveCount(1);
  await expect(r.page.locator("img.image-frame")).toHaveCount(0);
  await btn.click();
  await expect(r.page.locator("img.image-frame")).toHaveCount(1);
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
});

testWithOptions("motion allowed: the GIF autoplays with no gate", { reducedMotion: "no-preference" }, async ({ renderer: r }) => {
  await deliverGif(r);
  await expect(r.page.locator("img.image-frame")).toHaveCount(1);
  await expect(r.page.locator("button.image-play")).toHaveCount(0);
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
});
