// Reads the resume/unread-ack specs take of a page's timeline and of the frames
// it received.
import type { Page } from "@playwright/test";

type ReceivedFrame = { t?: string; view?: string; chatId?: string; rev?: number; childId?: string; [key: string]: unknown };

export const timeline = (page: Page) => page.locator("#app [data-role='timeline']");

/** The topmost rendered row, by id. */
export async function topRowId(page: Page): Promise<string | null> {
  return timeline(page).evaluate(el => {
    const top = el.getBoundingClientRect().top;
    for (const row of Array.from(el.querySelectorAll<HTMLElement>("[data-id]"))) {
      if (row.getBoundingClientRect().bottom > top + 1) return row.getAttribute("data-id");
    }
    return null;
  });
}

/** Direct timeline rows only — never nested control ids. */
export async function rowIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const container = document.querySelector("#app [data-role='timeline']");
    if (container === null) return [];
    return Array.from(container.children)
      .map(child => (child as HTMLElement).dataset.id ?? "")
      .filter(id => id.length > 0);
  });
}

/** The root this connection was last told to present. */
export function presentedChatId(frames: ReceivedFrame[]): string {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = frames[index];
    if (frame.t === "view" && frame.view === "show-chat" && typeof frame.chatId === "string") return frame.chatId;
  }
  return "";
}

/** The revision the renderer was last given for a chat (snapshot or root op). */
export function renderedRevision(frames: ReceivedFrame[], chatId: string): number {
  return frames.reduce((max, frame) => {
    if ((frame.t !== "snapshot" && frame.t !== "op") || frame.chatId !== chatId || frame.childId !== undefined) return max;
    return typeof frame.rev === "number" && frame.rev > max ? frame.rev : max;
  }, -1);
}
