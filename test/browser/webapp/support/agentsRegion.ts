// Agents-region locators and drawer helpers shared by the history specs and
// the non-history specs that only need to reach or dismiss the panel.
import { expect, type Page } from "@playwright/test";

export const agentRowNamed = (page: Page, displayName: string) =>
  page.locator("#agents-region [data-role='agents-row'][data-kind='agent']", { hasText: displayName });
export const agentRow = (page: Page) => agentRowNamed(page, "History Agent");
export const sessionRows = (page: Page) => page.locator("#agents-region [data-role='agents-row'][data-kind='session']");
export const hintRow = (page: Page, text: string) =>
  page.locator("#agents-region [data-role='agents-row']:is([data-kind='hint'],[data-kind='load-more'])", { hasText: text });
export const loadMoreRow = (page: Page) => hintRow(page, "Load more…");
export const consentRow = (page: Page) => hintRow(page, "Grant access…");
export const inlineBlock = (page: Page) => page.locator("#agents-region [data-role='agents-inline']");

/** Close the Projects drawer (it overlays the rail at some widths). */
export async function closeDrawer(page: Page): Promise<void> {
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await expect(page.locator("#shell-drawer")).toBeHidden();
}
