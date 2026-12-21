import type { Page } from "@playwright/test";

/** The root timeline. */
export const ROOT_TIMELINE = "#app [data-role='timeline']";
/** The displayed child's timeline. */
export const CHILD_TIMELINE = "[data-role='timeline'][aria-label='Subagent conversation']";

/** Scroll the `selector` timeline so the nth data row sits at its top, then notify. */
export function scrollRowToTop(page: Page, selector: string, index: number): Promise<void> {
  return page.evaluate(({ selector, index }) => {
    const timeline = document.querySelector(selector) as HTMLElement;
    const rows = (Array.from(timeline.children) as HTMLElement[]).filter(row => row.dataset.id);
    const target = rows[index];
    // Two pixels into the row: the framework's anchor is "first row at or
    // under the viewport top", so land unambiguously inside the target.
    timeline.scrollTop = target.getBoundingClientRect().top - timeline.getBoundingClientRect().top + timeline.scrollTop + 2;
    timeline.dispatchEvent(new Event("scroll"));
  }, { selector, index });
}

/** How far the named row sits below the `selector` timeline's viewport top (px). */
export function rowOffsetFromTop(page: Page, selector: string, id: string): Promise<number | null> {
  return page.evaluate(({ selector, id }) => {
    const timeline = document.querySelector(selector) as HTMLElement | null;
    const row = timeline === null ? null : timeline.querySelector(`[data-id="${CSS.escape(id)}"]`) as HTMLElement | null;
    if (timeline === null || row === null) return null;
    return row.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
  }, { selector, id });
}
