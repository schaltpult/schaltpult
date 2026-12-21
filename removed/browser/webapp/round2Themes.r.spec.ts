// Extracted from ./round2Themes.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// Round 2 (F23/D9): the built-in theme registry in the real browser. Six
// palettes apply before first paint, System follows the OS scheme live, the
// swatch grid is keyboard operable, and the command palette lists every theme.
import { expect, type Page } from "@playwright/test";
import { startServerWith, test } from "./support/serverHarness";

async function authorized(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
}

async function openSettings(page: Page): Promise<void> {
  if (await page.locator("#settings-panel").isHidden()) await page.locator("#settings-toggle").click();
  await expect(page.locator("#appearance-panel")).toBeVisible();
}

test("the command palette lists every theme and activates System", async ({ page }) => {
  const server = await startServerWith();
  try {
    await authorized(page, server.url);
    await page.keyboard.press("Control+k");
    await page.locator("#palette-input").fill("theme");
    const entries = page.locator('#palette-listbox [data-kind="theme"]');
    await expect(entries).toHaveCount(7);
    const texts = await entries.allTextContents();
    for (const label of ["Catppuccin Mocha", "Catppuccin Macchiato", "Catppuccin Frappé", "Catppuccin Latte", "Tokyo Night", "Tokyo Night Day", "System"]) {
      expect(texts.join("|")).toContain(`Theme: ${label}`);
    }

    await entries.filter({ hasText: "Theme: System" }).click();
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeHidden();
    await openSettings(page);
    await expect(page.getByRole("radio", { name: "System" })).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("#appearance-system")).toBeVisible();
  } finally { await server.dispose(); }
});
