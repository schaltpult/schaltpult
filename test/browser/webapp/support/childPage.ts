// Page helpers the child-subagent specs share: the running-region locators and
// the two navigation steps (open a root, select a child row).
import { expect, type Page } from "@playwright/test";
import { openProject, startAgent, waitRootReady } from "./openChat";

export const card = (page: Page) => page.locator("#running-region [data-role='running-card']").first();
export const cardState = (page: Page) => card(page).locator("[data-role='card-state']");
export const cardMain = (page: Page) => card(page).locator("[data-role='card-main']");
export const childRows = (page: Page) =>
  page.locator("#running-region [data-role='running-card'] [data-role='child-row'][data-child-id]");
export const rowByTitle = (page: Page, title: string) =>
  childRows(page).filter({ has: page.locator("[data-role='child-title']", { hasText: title }) }).first();
export const designation = (page: Page) => page.locator("[data-role='child-designation']");

/** Open the project, start the `smoke` agent, accept consent and wait for Ready. */
export async function openRoot(page: Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await openProject(page, ctx.server.url, ctx.project);
  await startAgent(page, "smoke");
  await waitRootReady(page);
}

/** Select a child row by title, expanding collapsed disclosures until it shows. */
export async function selectChildRow(page: Page, title: string): Promise<void> {
  const main = rowByTitle(page, title).locator("[data-role='child-row-main']");
  await expect(rowByTitle(page, title)).toHaveCount(1, { timeout: 60_000 });
  await expect(async () => {
    if (await main.isVisible()) return;
    const disclosures = page.locator("#running-region [data-role='card-disclosure'][aria-expanded='false'], #running-region [data-role='child-row-disclosure'][aria-expanded='false']");
    const count = await disclosures.count();
    for (let index = 0; index < count; index += 1) {
      const disclosure = disclosures.nth(index);
      if (await disclosure.isVisible()) await disclosure.click({ timeout: 1_000 }).catch(() => undefined);
    }
    expect(await main.isVisible(), "the child row is actionable after expanding disclosures").toBe(true);
  }).toPass({ timeout: 60_000 });
  await main.click();
  await expect(designation(page)).toContainText(title, { timeout: 20_000 });
}
