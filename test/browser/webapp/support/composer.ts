import { expect, type Page } from "@playwright/test";

export const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
export const composerButton = (page: Page) => page.locator("[data-role='composer-btn']");
export const queueItems = (page: Page) => page.locator("[data-role='queue-preview'] .queue-item");
export const userRows = (page: Page) => page.locator("#app [data-role='row-user']");

/** Wait until the composer is enabled, type `text` and press Enter once.
 *  Use this when the send may queue or be refused (no user row yet). */
export async function typePrompt(page: Page, text: string): Promise<void> {
  const input = composer(page);
  await expect(input).toBeEnabled({ timeout: 30_000 });
  await input.fill(text);
  await input.press("Enter");
}

/** Type `text` and press Enter, retrying until exactly one user row shows it. */
export async function send(page: Page, text: string): Promise<void> {
  await expect(async () => {
    await composer(page).fill(text);
    await composer(page).press("Enter");
    await expect(userRows(page).filter({ hasText: text })).toHaveCount(1, { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}
