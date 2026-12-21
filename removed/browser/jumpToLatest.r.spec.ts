// Extracted from ./jumpToLatest.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 37-02 (UXR-03/UXR-03b): the deliberate return-to-latest control in real
// Chromium. Every claim here is layout truth the fake DOM cannot expose: a
// detached reader must not move when content lands, one activation must reach
// the true bottom, the cue must appear and clear, mounting must cost no
// layout, and precedence must be byte-identical to the pre-phase behavior.
import { test, expect } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";

function assertNoErrors(r: Renderer): void {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

test("the consent view mounts no return control", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 300 } });
  const r = await openRenderer(ctx);
  try {
    await r.receive({
      t: "view", view: "consent", chatId: "k", agentName: "nobs", displayName: "Nobs",
      command: "npx", args: Array.from({ length: 80 }, (_, i) => `--argument-${i}`),
      localCodeWarning: "w", npxNote: null,
    });
    await expect(r.page.locator(".consent")).toBeVisible();
    await expect(r.page.locator(".jump-to-latest")).toHaveCount(0);
    assertNoErrors(r);
  } finally { await ctx.close(); }
});
