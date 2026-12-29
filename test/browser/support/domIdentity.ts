// Shared DOM-identity and frame-settle probes for browser specs.
import type { Page } from "@playwright/test";

const MARK = "__pwMark";

/** Mark the live element matching `selector` so a later query can prove identity. */
export async function mark(page: Page, selector: string): Promise<void> {
  await page.evaluate(([sel, key]) => {
    const el = document.querySelector(sel);
    if (el) (el as unknown as Record<string, unknown>)[key] = true;
  }, [selector, MARK] as const);
}

/** Whether the element matching `selector` is still the marked node. */
export async function isMarked(page: Page, selector: string): Promise<boolean> {
  return page.evaluate(([sel, key]) =>
    (document.querySelector(sel) as unknown as Record<string, unknown> | null)?.[key] === true, [selector, MARK] as const);
}

/** Wait for `n` animation frames so layout and scroll writes settle. */
export async function nextFrames(page: Page, n = 2): Promise<void> {
  if (n <= 0) return;
  await page.evaluate((frames) => new Promise<void>((resolve) => {
    let seen = 0;
    const tick = (): void => {
      seen += 1;
      if (seen >= frames) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), n);
}
