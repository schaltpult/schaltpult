import { expect, type Page } from "@playwright/test";

export const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");

/** Type `text` and press Enter, retrying until exactly one user row shows it. */
export async function send(page: Page, text: string): Promise<void> {
  await expect(async () => {
    await composer(page).fill(text);
    await composer(page).press("Enter");
    await expect(page.locator("#app .row.user", { hasText: text })).toHaveCount(1, { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}
