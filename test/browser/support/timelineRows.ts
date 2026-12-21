import type { Page } from "@playwright/test";

/** The row's top, in timeline content coordinates. */
export async function rowTop(page: Page, id: string): Promise<number> {
  return page.evaluate((rowId) => {
    const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
    const row = document.querySelector(`[data-id="${rowId}"]`) as HTMLElement;
    return row.getBoundingClientRect().top - timeline.getBoundingClientRect().top + timeline.scrollTop;
  }, id);
}

/** The id of the first row that still reaches into the viewport. */
export async function topStraddlingRow(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
    const containerTop = timeline.getBoundingClientRect().top;
    for (const row of Array.from(timeline.children) as HTMLElement[]) {
      const rect = row.getBoundingClientRect();
      const top = rect.top - containerTop + timeline.scrollTop;
      if (top + row.offsetHeight > timeline.scrollTop) return row.dataset.id ?? null;
    }
    return null;
  });
}
