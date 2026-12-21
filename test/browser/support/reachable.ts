import { expect, type Locator, type Page } from "@playwright/test";

/** An action is reachable when its rectangle is inside the viewport — after
 * deliberate scrolling of its nearest scrollable ancestor when needed. */
export async function reachable(page: Page, loc: Locator): Promise<void> {
  await expect(loc).toBeAttached();
  const vp = page.viewportSize()!;
  const inView = async (): Promise<boolean> => {
    const box = await loc.boundingBox();
    return box !== null && box.y >= -1 && box.y + box.height <= vp.height + 1;
  };
  if (await inView()) return;
  await loc.scrollIntoViewIfNeeded();
  expect(await inView(), "action reachable by deliberate scroll").toBe(true);
}
