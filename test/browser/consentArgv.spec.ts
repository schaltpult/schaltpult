// 36-01 (UXR-02a): real-browser geometry proof for the consent argv list.
// The fake DOM cannot measure layout, so the 200px scroll bound and the
// absence of horizontal overflow are asserted against the built renderer.

import { test, expect } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";

test("argv list scrolls inside its 200px bound with no horizontal overflow", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    const args = Array.from({ length: 40 }, (_, i) => `--argument-${i}-${"x".repeat(60)}`);
    await r.receive({
      t: "view",
      view: "consent",
      chatId: "k",
      agentName: "demo-agent",
      displayName: "Demo Agent",
      command: "npx",
      args,
      localCodeWarning: "w",
      npxNote: null,
    });

    const summary = r.page.locator("details.consent-argv summary");
    const list = r.page.locator("pre.consent-argv-list");
    await expect(list).toBeHidden();

    await summary.click();
    await expect(list).toBeVisible();
    await expect(list.locator(".argv-line")).toHaveCount(args.length);

    const metrics = await list.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
    expect(metrics.clientHeight).toBeLessThanOrEqual(200);
    expect(metrics.scrollWidth - metrics.clientWidth).toBeLessThanOrEqual(1);

    await summary.click();
    await expect(list).toBeHidden();

    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("the composer is not usable under an open consent and returns with the created chat", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await r.receive({
      t: "view", view: "consent", chatId: "pending", agentName: "demo-agent", displayName: "Demo Agent",
      command: "npx", args: [], localCodeWarning: "w", npxNote: null,
    });
    await expect(r.page.locator(".consent")).toBeVisible();
    // Accept creates a chat with another id: text typed here would be lost.
    await expect(r.page.locator(".composer textarea")).toBeHidden();

    await r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", draft: null });
    await expect(r.page.locator(".composer textarea")).toBeEditable();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
