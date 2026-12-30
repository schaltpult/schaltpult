// The desktop top bar hides the drawer toggles behind one More menu (the
// mobile tab bar has its own More plus a Projects tab); every spec that
// opens a drawer by pointer goes through here.
import { expect, type Page } from "@playwright/test";

export type HeaderMenuLabel = "Projects" | "Settings" | "Agent definitions" | "Diagnostics";

const menu = (page: Page) => page.locator("#header-more-menu, #strip-more-menu").filter({ visible: true });

/** At ≤600px the header More is hidden; the tab bar's More holds the same drawers except Projects. */
async function mobile(page: Page): Promise<boolean> {
  return !(await page.locator("#header-more").isVisible());
}

export async function openHeaderMenu(page: Page): Promise<void> {
  if (await menu(page).count() === 0) {
    await page.locator((await mobile(page)) ? "#strip-more" : "#header-more").click();
  }
  await expect(menu(page)).toBeVisible();
}

export async function clickHeaderMenu(page: Page, label: HeaderMenuLabel): Promise<void> {
  if (label === "Projects" && await mobile(page)) {
    await page.locator("#strip-projects").click();
    return;
  }
  await openHeaderMenu(page);
  await menu(page).getByRole("menuitem", { name: label, exact: true }).click();
  await expect(page.locator("#header-more-menu, #strip-more-menu").filter({ visible: true })).toHaveCount(0);
}

/** Open the drawer holding `label`, closing the same drawer first if it is already open. */
export async function openHeaderDrawer(page: Page, label: HeaderMenuLabel): Promise<void> {
  const drawer = page.locator("#shell-drawer");
  if (await drawer.isVisible() && (await drawer.getAttribute("aria-label")) === label) {
    await page.locator("#shell-drawer-close").click();
    await expect(drawer).toBeHidden();
  }
  await clickHeaderMenu(page, label);
  await expect(drawer).toBeVisible();
}

export async function closeShellDrawer(page: Page): Promise<void> {
  if (await page.locator("#shell-drawer").isVisible()) {
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#shell-drawer")).toBeHidden();
  }
}
