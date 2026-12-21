// Page helpers the child-subagent specs share: the running-region locators and
// the two navigation steps (open a root, select a child row).
import { expect, type Page } from "@playwright/test";
import { launchAgent, openProject } from "./openChat";

export const card = (page: Page) => page.locator("#running-region .card").first();
export const childRows = (page: Page) => page.locator("#running-region .card .child-row[data-child-id]");
export const rowByTitle = (page: Page, title: string) =>
  childRows(page).filter({ has: page.locator(".child-title", { hasText: title }) }).first();
export const designation = (page: Page) => page.locator("[data-role='child-designation']");

/** Open the project, start the `smoke` agent, accept consent and wait for Ready. */
export async function openRoot(page: Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await openProject(page, ctx.server.url, ctx.project);
  await launchAgent(page, "smoke");
  const consent = page.locator("#app .consent .btn-primary");
  await expect(async () => {
    if (await consent.count() > 0) await consent.click({ timeout: 2_000 }).catch(() => {});
    expect(await page.locator("#stop-chat").isVisible()).toBe(true);
  }).toPass({ timeout: 30_000 });
  await expect(card(page).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });
}

/** Select a child row by title, opening collapsed disclosures until it shows. */
export async function selectChildRow(page: Page, title: string): Promise<void> {
  const main = rowByTitle(page, title).locator(".child-row-main");
  await expect(rowByTitle(page, title)).toHaveCount(1, { timeout: 60_000 });
  for (let attempt = 0; attempt < 6 && !(await main.isVisible()); attempt += 1) {
    const disclosures = page.locator("#running-region .card-disclosure[aria-expanded='false'], #running-region .child-row-disclosure[aria-expanded='false']");
    const count = await disclosures.count();
    for (let index = 0; index < count; index += 1) {
      const disclosure = disclosures.nth(index);
      if (await disclosure.isVisible()) await disclosure.click().catch(() => undefined);
    }
    await page.waitForTimeout(250);
  }
  await main.click();
  await expect(designation(page)).toContainText(title, { timeout: 20_000 });
}
