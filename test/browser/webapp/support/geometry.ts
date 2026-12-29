import type { Page } from "@playwright/test";

export type Box = { x: number; y: number; width: number; height: number };

/** Left edge (x) of the first element matching `selector`; throws when absent. */
export function edgeX(page: Page, selector: string): Promise<number> {
  return page.evaluate(sel => {
    const el = document.querySelector<HTMLElement>(sel);
    if (el === null) throw new Error(`missing ${sel}`);
    return el.getBoundingClientRect().x;
  }, selector);
}

/** Bounding box of the first element matching `selector`; throws when absent. */
export function box(page: Page, selector: string): Promise<Box> {
  return page.evaluate(sel => {
    const el = document.querySelector<HTMLElement>(sel);
    if (el === null) throw new Error(`missing ${sel}`);
    const rect = el.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }, selector);
}

/** Horizontal distance between two box centers (second minus first). */
export function centerDelta(first: Pick<Box, "x" | "width">, second: Pick<Box, "x" | "width">): number {
  return (second.x + second.width / 2) - (first.x + first.width / 2);
}
