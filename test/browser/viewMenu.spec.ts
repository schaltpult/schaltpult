// BH-8: the shared View menu closes when Tab moves focus out, leaving focus
// on the next normal control instead of trapping it in a hidden menu.
import { expect, test } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";

test("the banner View menu closes on Tab out and leaves focus on the next control", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
  const r = await openRenderer(ctx);
  try {
    await r.showChat();
    const toggle = r.page.locator("[data-role=view-menu-toggle]").first();
    const menu = r.page.locator("[data-role=view-menu]").first();
    const firstItem = menu.locator("button").first();
    const resizeHandle = r.page.locator("[data-role=composer-resize]").first();

    await expect(menu).toBeHidden();
    await toggle.focus();
    await r.page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    await expect(firstItem).toBeFocused();

    await r.page.keyboard.press("Tab");
    await expect(menu).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(resizeHandle).toBeFocused();

    // Shift+Tab leaves the menu too and lands normally on the toggle.
    await toggle.focus();
    await r.page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    await expect(firstItem).toBeFocused();
    await r.page.keyboard.press("Shift+Tab");
    await expect(menu).toBeHidden();
    await expect(toggle).toBeFocused();
    expect(r.pageErrors()).toEqual([]);
  } finally { await ctx.close(); }
});
