// 48-10 (TAB-02, UI-SPEC §8), moved to the one message bar by 2D: real server +
// real Chromium. Other-tab notices are project-scoped transient entries of the
// bar: coalescing per conversation, the 15000 ms lifetime (then Recent), one
// announcer write per event, the a11y invariants, a long title at 320 px, and
// Escape silence. Linux/Chromium evidence only.
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { sentFrames } from "./support/frames";
import { openProject, launchSmokeRoot } from "./support/openChat";
import { announcer, barAnnouncements, expectNoStatus, expireTransient, observeBarAnnouncements, recentEntries, statusLine, tabNoticeText, tabNotices } from "../support/messageBar";
import { test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

/** One unbroken sentence: it can only fit by wrapping mid-word. */
const LONG_TITLE = "UnbrokenSharedTitleThatMustWrapInsideTheNoticeRowWithoutHorizontalScrollOrClipping";
const LONG_NOTICE = `Renamed in another tab: ${LONG_TITLE}.`;

type WireFrame = { command?: string; [key: string]: unknown };

const noticeServer = () => agentServer({
  configPrefix: "acp-notices-",
  projectPrefix: "acp-notices-project-",
  cleanup: false,
  agents: [
    { key: "smoke", displayName: "Smoke Agent", args: [SMOKE_AGENT] },
    { key: "other", displayName: "Other Agent", args: [SMOKE_AGENT] },
  ],
});

/** A notice is a transient entry: it is the line's sentence for 8 s, then lives in Recent. */
const notices = tabNotices;
const noticeTexts = tabNoticeText;
const cards = (page: Page) => page.locator("#running-region .card");

/** A tab that selected the project and sits on the launcher. The receiver tab
 * installs the fake clock BEFORE navigation so the 15000 ms lifetime is
 * controlled by the test, not by wall time, and reuses the actor's session
 * cookie (its full URL's one-shot token is unnecessary there). */
async function launcherTab(
  page: Page, url: string, dir: string, opts: { clock?: boolean; reuseSession?: boolean } = {},
): Promise<void> {
  if (opts.clock === true) await page.clock.install();
  await page.goto(opts.reuseSession === true ? new URL(url).origin : url);
  await openProject(page, url, dir);
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await page.locator("#new-conversation").click();
  await expect(page.locator("[data-role='launcher']")).toBeVisible();
}

/** Start one more conversation through the launcher, resolving consent. */
async function createConversation(page: Page, expectedCards: number): Promise<void> {
  if (expectedCards > 1) await expect(cards(page).nth(expectedCards - 2).locator(".card-state")).toHaveText("Ready");
  await launchSmokeRoot(page, expectedCards);
  await expect(cards(page).nth(expectedCards - 1).locator(".card-state")).toHaveText("Ready");
}

async function renameCard(page: Page, index: number, title: string): Promise<void> {
  await cards(page).nth(index).locator(".card-menu").click();
  await page.locator(".card-menu-popup .card-menu-item", { hasText: "Rename conversation" }).click();
  const input = cards(page).nth(index).locator(".card-rename");
  await input.fill(title);
  await input.press("Enter");
  await expect(cards(page).nth(index).locator(".card-title")).toHaveText(title);
}

const observeAnnouncements = observeBarAnnouncements;
const announcementsOf = barAnnouncements;

const commandsSince = (frames: WireFrame[], from: number): string[] =>
  frames.slice(from).map(frame => frame.command ?? "").filter(command => command.length > 0);

test("other-tab notices coalesce per conversation, take the line and expire into Recent after 8 s", async ({ page, context }) => {
  const ctx = await noticeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await launcherTab(page, ctx.server.url, ctx.project); // A acts
    const beside = await context.newPage();
    beside.on("pageerror", error => errors.push(error.message));
    await launcherTab(beside, ctx.server.url, ctx.project, { clock: true, reuseSession: true }); // B watches
    await observeAnnouncements(beside);

    // One created sentence, never shown to the acting tab.
    await createConversation(page, 1);
    await expect(notices(beside)).toHaveCount(1);
    await expect(noticeTexts(beside).first()).toHaveText("Created in another tab: Conversation 1.");
    await expect(notices(page)).toHaveCount(0);

    // A rename replaces that entry in place: created-then-renamed is one entry.
    await renameCard(page, 0, "Shared plan");
    await expect(notices(beside)).toHaveCount(1);
    await expect(noticeTexts(beside).first()).toHaveText("Renamed in another tab: Shared plan.");
    await expect(notices(page)).toHaveCount(0);

    // Three more conversations: each is its own entry; the line shows one at a
    // time, so the others wait. The old three-row cap is gone (nothing is evicted).
    await createConversation(page, 2);
    await createConversation(page, 3);
    await createConversation(page, 4);
    await expect(notices(beside)).toHaveCount(1);

    // Selecting a root in the acting tab is silent (P5).
    await cards(page).nth(1).locator(".card-main").click();
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 2");
    await page.waitForTimeout(300);
    await expect(notices(beside)).toHaveCount(1);

    // Exactly one announcer write per notice event (the scope label and severity
    // word precede the sentence); the newest text wins.
    const announced = await announcementsOf(beside);
    const events = [
      "Created in another tab: Conversation 1.",
      "Renamed in another tab: Shared plan.",
      "Created in another tab: Conversation 2.",
      "Created in another tab: Conversation 3.",
      "Created in another tab: Conversation 4.",
    ];
    expect(announced).toHaveLength(events.length);
    events.forEach((sentence, index) => expect(announced[index]).toContain(sentence));
    await expect(announcer(beside)).toContainText("Created in another tab: Conversation 4.");

    // The 15000 ms lifetime clears the line and announces nothing; every
    // conversation's notice now waits in Recent.
    await expireTransient(beside);
    await expect(notices(beside)).toHaveCount(0);
    await expectNoStatus(beside);
    expect(await announcementsOf(beside)).toHaveLength(5);
    const recent = await recentEntries(beside);
    await expect(recent.filter({ hasText: "Renamed in another tab: Shared plan." })).toHaveCount(1);
    await expect(recent.filter({ hasText: "Created in another tab: Conversation 4." })).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the notice bar is quiet for assistive tech and truncates a long title at 320 px", async ({ page, context }) => {
  const ctx = await noticeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await launcherTab(page, ctx.server.url, ctx.project);
    const beside = await context.newPage();
    beside.on("pageerror", error => errors.push(error.message));
    await launcherTab(beside, ctx.server.url, ctx.project, { clock: true, reuseSession: true });
    await beside.locator("#new-conversation").focus();
    expect(await beside.evaluate(() => document.activeElement?.id)).toBe("new-conversation");

    await createConversation(page, 1);
    await expect(notices(beside)).toHaveCount(1);

    // §8.4/§15.3: only the two announcers are live, the list is not, and
    // arrival never moves focus.
    expect(await beside.locator("[data-role='message-list']").getAttribute("aria-live")).toBeNull();
    expect(await beside.evaluate(() => document.activeElement?.id)).toBe("new-conversation");

    // Long unbroken title: the line truncates, the document never widens.
    await renameCard(page, 0, LONG_TITLE);
    await expect(noticeTexts(beside).first()).toHaveText(LONG_NOTICE);
    await expect(statusLine(beside)).toHaveText(LONG_NOTICE);
    await beside.setViewportSize({ width: 320, height: 900 });
    // At ≤600px the chat-head actions fold into the overflow menu; focus the
    // visible menu button so the expiry assertion follows a reachable control.
    await beside.locator("#chat-head-more").focus();
    expect(await beside.evaluate(() => document.activeElement?.id)).toBe("chat-head-more");
    const narrow = await beside.evaluate(() => {
      const bar = document.querySelector("[data-role='message-bar']") as HTMLElement;
      const text = bar.querySelector(".mbar-line .mbar-text") as HTMLElement;
      const style = getComputedStyle(text);
      return {
        viewport: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        barWidth: bar.offsetWidth,
        whiteSpace: style.whiteSpace,
        textOverflow: style.textOverflow,
        truncated: text.scrollWidth > text.clientWidth,
      };
    });
    expect(narrow.viewport).toBe(320);
    expect(narrow.scrollWidth).toBe(320);
    expect(narrow.barWidth).toBe(320);
    expect(narrow.whiteSpace).toBe("nowrap");
    expect(narrow.textOverflow).toBe("ellipsis");
    expect(narrow.truncated).toBe(true); // the long sentence is cut on the line; the list holds it whole

    // Expiry leaves focus where it was.
    await expireTransient(beside);
    await expect(notices(beside)).toHaveCount(0);
    expect(await beside.evaluate(() => document.activeElement?.id)).toBe("chat-head-more");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the notice bar carries no motion, keeps a forced-colors border and ignores Escape", async ({ page, context }) => {
  const ctx = await noticeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await launcherTab(page, ctx.server.url, ctx.project);
    const beside = await context.newPage();
    beside.on("pageerror", error => errors.push(error.message));
    const frames = sentFrames<WireFrame>(beside);
    await launcherTab(beside, ctx.server.url, ctx.project, { reuseSession: true });

    await createConversation(page, 1);
    await expect(notices(beside)).toHaveCount(1);

    const motion = () => beside.evaluate(() => {
      const style = getComputedStyle(document.querySelector("[data-role='message-bar']") as HTMLElement);
      return { animationName: style.animationName, transitionDuration: style.transitionDuration };
    });
    await beside.emulateMedia({ reducedMotion: "reduce" });
    expect(await motion()).toEqual({ animationName: "none", transitionDuration: "0s" });

    // §8.5: forced colors keep the bar's CanvasText top border.
    await beside.emulateMedia({ forcedColors: "active" });
    const forced = await beside.evaluate(() => {
      const style = getComputedStyle(document.querySelector("[data-role='message-bar']") as HTMLElement);
      return {
        active: matchMedia("(forced-colors: active)").matches,
        width: style.borderTopWidth,
        lineStyle: style.borderTopStyle,
        color: style.borderTopColor,
      };
    });
    expect(forced.active).toBe(true);
    expect(forced.width).toBe("1px");
    expect(forced.lineStyle).toBe("solid");
    expect(forced.color).not.toBe("rgba(0, 0, 0, 0)");

    // §15.3/§16: a notice installs no Escape surface — only the launcher closes, no frame.
    const from = frames.length;
    await beside.keyboard.press("Escape");
    await beside.waitForTimeout(300);
    expect(commandsSince(frames, from)).toEqual([]);
    await expect(beside.locator("[data-role='launcher']")).toBeHidden();
    await expect(beside.locator("#shell-drawer")).toBeHidden();
    await expect(notices(beside)).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("notices that arrive while the tab is hidden expire unseen and are never replayed on return", async ({ page, context }) => {
  const ctx = await noticeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await launcherTab(page, ctx.server.url, ctx.project); // A acts
    const beside = await context.newPage();
    beside.on("pageerror", error => errors.push(error.message));
    await launcherTab(beside, ctx.server.url, ctx.project, { clock: true, reuseSession: true }); // B watches
    await observeAnnouncements(beside);

    // Stand in for a background tab. The override is the only signal the page
    // receives; the fake clock still lets the notice's own timer elapse.
    const setHidden = (hidden: boolean): Promise<void> => beside.evaluate((next: boolean) => {
      Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => next });
      Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => (next ? "hidden" : "visible") });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    await setHidden(true);
    expect(await beside.evaluate(() => [document.hidden, document.visibilityState])).toEqual([true, "hidden"]);

    // The notice arrives and its 15000 ms lifetime elapses while hidden.
    await createConversation(page, 1);
    await expect(notices(beside)).toHaveCount(1);
    await expireTransient(beside);
    await expect(notices(beside)).toHaveCount(0);
    await expectNoStatus(beside);
    const whileHidden = await announcementsOf(beside);
    expect(whileHidden).toHaveLength(1);
    expect(whileHidden[0]).toContain("Created in another tab: Conversation 1.");

    // Returning replays nothing: no row reappears and no announcement is re-issued.
    await setHidden(false);
    expect(await beside.evaluate(() => [document.hidden, document.visibilityState])).toEqual([false, "visible"]);
    await beside.waitForTimeout(300);
    await expect(notices(beside)).toHaveCount(0);
    await expectNoStatus(beside);
    expect(await announcementsOf(beside)).toEqual(whileHidden);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
