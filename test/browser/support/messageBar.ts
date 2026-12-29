// Shared Playwright helpers for the message bar (2C). Every browser spec that
// used to read the host-notice card or the status-bar error text goes through
// these three, so a change to the bar's markup is fixed in one place.
import { expect, type Locator, type Page } from "@playwright/test";
import { tabNoticesIn } from "../../support/tabNotices.js";

/** The bar's collapsed line (scope label plus the one message on it). */
export function barLine(page: Page): Locator {
  return page.locator("[data-role='message-bar'] [data-role='mbar-line']");
}

/** Open the Messages list (idempotent) and return it. */
export async function openMessages(page: Page): Promise<Locator> {
  const list = page.locator("[data-role='message-list']");
  if (!(await list.isVisible())) {
    await page.locator("[data-role='message-bar'] [data-role='mbar-toggle']").click();
  }
  await expect(list).toBeVisible();
  return list;
}

/** The list entry containing `text` (opens the list first). */
export async function barEntry(page: Page, text: string | RegExp): Promise<Locator> {
  const list = await openMessages(page);
  return list.locator("[data-role='mbar-entry']").filter({ hasText: text }).first();
}

// ---- 2D: the web app's one bar replaced #chat-status, #chat-health and #tab-notices ----

const BAR = "[data-role='message-bar']";

/** The sentence on the collapsed line (no match while the line is quiet). The scope
 * label ("App · ", "Chat X · ") is a separate span, so the text is the bare sentence. */
export function statusLine(page: Page): Locator {
  return page.locator(`${BAR} [data-role='mbar-line'] [data-role='mbar-text']:not([data-role='mbar-quiet'])`);
}

/** The line is quiet: it reserves its row and says "No current messages". */
export async function expectNoStatus(page: Page, options?: { timeout?: number }): Promise<void> {
  await expect(statusLine(page)).toHaveCount(0, options);
}

/** The severity glyph beside the line's sentence ("info" | "warning" | "error" | "success"). */
export function statusGlyph(page: Page): Locator {
  return page.locator(`${BAR} [data-role='mbar-line'] [data-role='mbar-glyph']`);
}

/** The visually hidden live regions: polite (role=status) and assertive (role=alert). */
export function announcer(page: Page, kind: "polite" | "assertive" = "polite"): Locator {
  return page.locator(`${BAR} [aria-live='${kind}']`);
}

/** Record every write to the polite and assertive announcers, one entry per mutation batch. */
export async function observeBarAnnouncements(page: Page): Promise<void> {
  await page.evaluate((bar) => {
    const log: string[] = [];
    (window as unknown as { barAnnouncements: string[] }).barAnnouncements = log;
    for (const node of document.querySelectorAll<HTMLElement>(`${bar} [aria-live]`)) {
      new MutationObserver(() => { if ((node.textContent ?? "") !== "") log.push(node.textContent ?? ""); })
        .observe(node, { childList: true, characterData: true, subtree: true });
    }
  }, BAR);
}

export const barAnnouncements = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { barAnnouncements?: string[] }).barAnnouncements ?? []);

/** The sentence on the line right now, "" while it is quiet (never waits). */
export const statusText = (page: Page): Promise<string> =>
  page.evaluate((bar) => document.querySelector(`${bar} [data-role='mbar-line'] [data-role='mbar-text']:not([data-role='mbar-quiet'])`)?.textContent ?? "", BAR);

/** The other-tab notice on the line, if it is the one there: a notice is transient, so it
 * takes the line for 8 s and is never in the Current list (it moves to Recent). */
export const tabNotices = (page: Page): Locator =>
  page.locator(`${BAR} [data-role='mbar-line'] [data-role='mbar-text']:not([data-role='mbar-quiet'])`).filter({ hasText: "in another tab" });

/** The answered cross-tab notice on the line: the four notice sentences all say
 * "in another tab", and a live created notice can be replayed by a snapshot. */
export const answeredNotice = (page: Page): Locator =>
  page.locator(`${BAR} [data-role='mbar-line'] [data-role='mbar-text']:not([data-role='mbar-quiet'])`).filter({ hasText: "Answered in another tab: " });

/** Host `message/set` frames that carry another tab's notice (4E). */
export function otherTabMessageFrames(frames: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  return tabNoticesIn(frames);
}

/** Let a transient expire on an installed fake clock. The host stamps
 * `createdAt` with its own clock, so the fake clock first jumps to now. */
export async function expireTransient(page: Page): Promise<void> {
  await page.clock.setSystemTime(Date.now());
  await page.clock.fastForward(15_000);
}

/** Entries of the Recent tab (opens the list and selects the tab). */
export async function recentEntries(page: Page): Promise<Locator> {
  const list = await openMessages(page);
  await list.getByRole("tab", { name: "Recent" }).click();
  return list.locator("[data-role='mbar-entry']");
}

/** The line carries no sentence. The "Go to" pointers of the form sections (Delivery,
 * Failed to send, Not sent) are headings, not sentences, and may be there. */
export async function expectNoSentence(page: Page, options?: { timeout?: number }): Promise<void> {
  await expect(statusLine(page).filter({ hasNotText: /^(Delivery|Failed to send|Not sent)(\b.*)?$/ })).toHaveCount(0, options);
}

/** The line does not say `text` (whole sentence, or a substring with `contains`). Passes while the line is
 * quiet: a missing element makes `not.toHaveText` fail in Playwright, so this polls the text instead. */
export async function expectStatusNot(
  page: Page,
  text: string | RegExp,
  options: { contains?: boolean; timeout?: number } = {},
): Promise<void> {
  const says = (line: string): boolean =>
    typeof text !== "string" ? text.test(line) : options.contains === true ? line.includes(text) : line === text;
  await expect.poll(async () => says(await statusText(page)), { timeout: options.timeout ?? 5_000 }).toBe(false);
}
