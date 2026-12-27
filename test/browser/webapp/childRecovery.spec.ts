// 56-10 (SUB-12, SUB-05, AC-14, D-05, D-06): the child recovery banner in real
// Chromium. A real built server, a real bundle and a real agent child — no DOM
// stubs, no route interception. A failed load keeps the child navigable under
// the host's request-only sentence, a successful resume stages silently and
// clears, an unrestorable retained child keeps its strip and ancestors, and a
// retired root never claims success. Widths, forced colors and reduced motion
// are measured on the live banner.
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { sentFrames } from "./support/frames";
import { dismissLauncher, openChat as openChatShared, openProject } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { observeBarAnnouncements, statusLine } from "../support/messageBar";
import { startSubagentServer } from "./support/subagentServer";
import { card, designation, rowByTitle, selectChildRow } from "./support/childPage";

const REQUEST_ONLY_COPY =
  "This request is still available, but this subagent's earlier work was not restored. Answer it here or open an ancestor.";
const UNAVAILABLE_COPY = "This subagent's transcript is unavailable.";
const STAGING_COPY = "Restoring this conversation. This subagent's current work is not confirmed.";

/** Child-frame intents that must never exist (UI-SPEC §7.2): no retry,
 * reconnect, restore or root redirect is offered from a child view. */
const FORBIDDEN_CHILD_INTENTS = new Set([
  "chat/reconnect",
  "chat/restart",
  "recovery/retry",
  "receipt/restore",
  "overview/activate",
]);

type WireFrame = { command?: string; [key: string]: unknown };

type BannerState = { hidden: boolean; text: string; cancel: boolean };

type Ctx = {
  server: Awaited<ReturnType<typeof startServerWith>>;
  project: string;
  markerLines: () => Promise<string[]>;
  dispose: () => Promise<void>;
};

async function childServer(env: Record<string, string>): Promise<Ctx> {
  return startSubagentServer({ prefix: "acp-child-recovery", env });
}

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const banner = (page: Page) => page.locator("#child-recovery-banner");
const breadcrumb = (page: Page) => page.locator("[data-role='child-breadcrumb']");
const childTimeline = (page: Page) => page.locator("[data-role='timeline'][aria-label='Subagent conversation']");
const status = (page: Page) => statusLine(page);

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Every banner state the browser painted, plus whether the child offered a
 * cancel at that moment. A MutationObserver catches a short-lived staging
 * state that a later frame overwrites. */
async function observeBanner(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state: { log: BannerState[] } = { log: [] };
    (window as unknown as { __banner: typeof state }).__banner = state;
    const snapshot = (): void => {
      const el = document.querySelector<HTMLElement>("#child-recovery-banner");
      if (el === null) return;
      const next: BannerState = {
        hidden: el.hidden,
        text: el.textContent ?? "",
        cancel: document.querySelector("[data-role='child-cancel']") !== null,
      };
      const last = state.log[state.log.length - 1];
      if (last === undefined || last.hidden !== next.hidden || last.text !== next.text || last.cancel !== next.cancel) {
        state.log.push(next);
      }
    };
    new MutationObserver(snapshot).observe(document.querySelector("#app")!, {
      subtree: true, childList: true, attributes: true, characterData: true,
    });
    snapshot();
  });
}

const bannerLog = (page: Page): Promise<BannerState[]> =>
  page.evaluate(() => (window as unknown as { __banner: { log: BannerState[] } }).__banner.log);

/** Count real writes to the bar's announcers (the shell's live regions). */
async function observeStatus(page: Page): Promise<void> {
  await observeBarAnnouncements(page);
}

const statusWrites = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { barAnnouncements: string[] }).barAnnouncements);

/** Record every focusin target so a banner can be proven inert. */
async function observeFocus(page: Page): Promise<void> {
  await page.evaluate(() => {
    const log: string[] = [];
    (window as unknown as { __focusLog: string[] }).__focusLog = log;
    document.addEventListener("focusin", event => {
      const el = event.target as HTMLElement | null;
      log.push(`${el?.tagName ?? ""}.${el?.className ?? ""}#${el?.id ?? ""}`);
    });
  });
}

const focusLog = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { __focusLog: string[] }).__focusLog);

async function openRoot(page: Page, ctx: Ctx): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project);
  await expect(card(page).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });
}

/** Announce the recovery children and display the named one. */
async function displayChild(page: Page, title: string): Promise<void> {
  await send(page, "child:recovery");
  await expect(rowByTitle(page, title)).toHaveCount(1, { timeout: 30_000 });
  await rowByTitle(page, title).locator(".child-row-main").click();
  await expect(designation(page)).toContainText(title, { timeout: 20_000 });
}

/** Crash the agent from the root-presenting tab while the first tab keeps the
 * child displayed. The 56-09 sequence crashes from the root surface; doing it
 * from the second tab avoids re-shelling the displayed child. */
async function crashFromRoot(second: Page): Promise<void> {
  await send(second, "child:crash");
  await expect(second.locator("#app .row.crash")).toBeVisible({ timeout: 30_000 });
}

/** A child row can sit under a collapsed card or idle-group disclosure after a
 * presentation change. Expand what is collapsed, then select the row. */
/** A second tab presenting the same root: the explicit restore is a root
 * action from a root-presenting connection, never forged from the child view. */
async function rootTab(context: BrowserContext, ctx: Ctx): Promise<Page> {
  const second = await context.newPage();
  await second.goto(new URL(ctx.server.url).origin);
  await openProject(second, ctx.server.url, ctx.project);
  if (await second.locator("#shell-drawer").isVisible()) await second.locator("#shell-drawer-close").click();
  await second.locator("#new-conversation").click();
  await expect(second.locator("#running-region .card")).toHaveCount(1, { timeout: 30_000 });
  await second.locator("#running-region .card").first().locator(".card-main").click();
  await dismissLauncher(second);
  await expect(composer(second)).toBeVisible({ timeout: 20_000 });
  return second;
}

async function reconnect(second: Page): Promise<void> {
  await second.locator("#app .row.crash").getByRole("button", { name: "Reconnect" }).click({ timeout: 30_000 });
}

test("a failed load keeps the child navigable under one request-only banner and one announcement", async ({ page }) => {
  test.setTimeout(300_000);
  const ctx = await childServer({ SUB_LOAD: "1", SUB_RESTORE: "fail" });
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  let second: Page | undefined;
  const sent = sentFrames<WireFrame>(page);
  try {
    await openRoot(page, ctx);
    await displayChild(page, "Researcher");
    await observeBanner(page);
    await observeStatus(page);
    await observeFocus(page);
    const childIntentsFrom = sent.length;
    second = await rootTab(page.context(), ctx);
    await crashFromRoot(second);
    await reconnect(second);

    // The host's own request-only sentence, verbatim, in the labelled group.
    await expect(banner(page)).toHaveText(REQUEST_ONLY_COPY, { timeout: 60_000 });
    await expect(banner(page)).toBeVisible();
    await expect(banner(page)).toHaveAttribute("role", "group");
    await expect(banner(page)).not.toHaveAttribute("role", "alert");
    await expect(designation(page)).toHaveText("Subagent · Researcher");

    // Ancestors stay navigable; nothing redirects until the user chooses it.
    await expect(breadcrumb(page)).toBeVisible();
    await expect(breadcrumb(page).locator(".crumb").first()).toBeVisible();
    await expect(childTimeline(page)).toBeVisible();

    // Exactly one announcement, and it is the banner's own sentence.
    const writes = await statusWrites(page);
    expect(writes.filter(text => text.endsWith(REQUEST_ONLY_COPY))).toHaveLength(1);
    expect(writes.filter(text => text === STAGING_COPY)).toHaveLength(0);

    // The request announced during the restore is answerable exactly once.
    const requestCards = page.locator("#app .permission-card:not(.frozen)").filter({ hasText: "Restore request" });
    await expect(requestCards.first()).toBeVisible({ timeout: 30_000 });
    await requestCards.first().getByRole("button", { name: "Allow", exact: true }).click({ timeout: 15_000 });
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line === "restore-request-outcome:selected").length)
      .toBe(1);
    // The answered card settles away and the agent keeps exactly one outcome.
    await expect(requestCards).toHaveCount(0, { timeout: 30_000 });
    await page.waitForTimeout(400);
    expect((await ctx.markerLines()).filter(line => line === "restore-request-outcome:selected")).toHaveLength(1);

    // No retry/reconnect/restore control and no redirect intent inside the child frame.
    await expect(page.locator("#app [data-role='child-cancel']")).toHaveCount(0);
    await expect(page.locator("#app [data-role='recovery-card']")).toHaveCount(0);
    await expect(page.locator("#app button", { hasText: /^(Retry|Reconnect)$/ })).toHaveCount(0);
    const childIntents = sent.slice(childIntentsFrom).map(frame => frame.command).filter((command): command is string => typeof command === "string");
    expect(childIntents.filter(command => FORBIDDEN_CHILD_INTENTS.has(command))).toEqual([]);

    // The banner never receives focus; it is not a control.
    await expect(banner(page)).not.toHaveAttribute("tabindex", /.+/);
    expect((await focusLog(page)).filter(entry => entry.includes("child-recovery-banner"))).toEqual([]);

    // Three rail widths: the sentence wraps, the page never scrolls sideways.
    for (const width of [240, 320, 480]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(200);
      await expect(banner(page)).toBeVisible();
      const metrics = await banner(page).evaluate(el => ({
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        inner: el.scrollWidth - el.clientWidth,
        wrap: getComputedStyle(el).overflowWrap,
      }));
      expect(metrics.overflow, `no horizontal page scroll at ${width}px`).toBeLessThanOrEqual(0);
      expect(metrics.inner, `the banner wraps its own text at ${width}px`).toBeLessThanOrEqual(0);
      expect(metrics.wrap).toBe("anywhere");
    }

    // Forced colors keeps a real border and visible text.
    await page.emulateMedia({ forcedColors: "active" });
    const forced = await banner(page).evaluate(el => {
      const style = getComputedStyle(el);
      return { borderStyle: style.borderTopStyle, borderWidth: style.borderTopWidth, color: style.color };
    });
    expect(forced.borderStyle).not.toBe("none");
    expect(forced.borderWidth).not.toBe("0px");
    expect(forced.color).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);

    // Reduced motion: nothing animates on the banner.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const motion = await banner(page).evaluate(el => {
      const style = getComputedStyle(el);
      return { transition: style.transitionDuration, animation: style.animationName };
    });
    expect(motion.transition).toBe("0s");
    expect(motion.animation).toBe("none");

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    await expect(status(page)).toBeVisible();
  } finally {
    await second?.close();
    await ctx.dispose();
  }
});

test("a successful resume shows the staging sentence first, offers no cancel, then clears the banner", async ({ page }) => {
  test.setTimeout(300_000);
  const ctx = await childServer({ SUB_RESUME: "1", SUB_RESTORE: "ok" });
  let second: Page | undefined;
  try {
    await openRoot(page, ctx);
    await displayChild(page, "Researcher");
    await observeBanner(page);
    second = await rootTab(page.context(), ctx);
    await crashFromRoot(second);
    await reconnect(second);

    // The host re-presents the same child and clears the banner.
    await expect.poll(async () => (await bannerLog(page)).some(state => state.text === STAGING_COPY), { timeout: 60_000 })
      .toBe(true);
    const log = await bannerLog(page);
    const staging = log.filter(state => state.text === STAGING_COPY);
    expect(staging.length).toBeGreaterThan(0);
    for (const state of staging) {
      expect(state.hidden, "staging is visible").toBe(false);
      expect(state.cancel, "staging offers no cancel control").toBe(false);
    }
    // The clear arrives as kind none: hidden with its text emptied, or gone
    // entirely when the post-restore re-presentation re-shells the child.
    await expect.poll(async () => {
      if (await banner(page).count() === 0) return true;
      return await banner(page).isHidden();
    }, { timeout: 60_000 }).toBe(true);

    await expect(designation(page)).toContainText("Researcher");
    await expect(childTimeline(page)).toBeVisible();
    await expect(page.locator("[data-role='child-cancel']")).toHaveCount(1);
  } finally {
    await second?.close();
    await ctx.dispose();
  }
});

test("a retained child with no content shows the unavailable placeholder with its strip and ancestors", async ({ page }) => {
  test.setTimeout(300_000);
  const ctx = await childServer({ SUB_LOAD: "1", SUB_RESTORE: "empty" });
  let second: Page | undefined;
  try {
    await openRoot(page, ctx);
    await displayChild(page, "Researcher");
    second = await rootTab(page.context(), ctx);
    await crashFromRoot(second);
    await reconnect(second);

    // The empty load succeeds without replaying anything: Silent stays retained
    // with no content and is reachable by selection.
    await selectChildRow(page, "Silent");

    const placeholder = page.locator("[data-role='child-unavailable']");
    await expect(placeholder).toBeVisible({ timeout: 30_000 });
    await expect(placeholder).toHaveText(UNAVAILABLE_COPY);
    await expect(placeholder).toHaveAttribute("title", "No retained content exists for this subagent.");
    await expect(breadcrumb(page)).toBeVisible();
    await expect(banner(page)).toHaveText(UNAVAILABLE_COPY, { timeout: 30_000 });
    // Only the middle region is replaced; the transcript is absent, never a root view.
    await expect(childTimeline(page)).toHaveCount(0);
    await expect(page.locator("#app [data-role='composer-input']")).toHaveCount(0);
  } finally {
    await second?.close();
    await ctx.dispose();
  }
});

test("closing the root after a failed load ends the child surface without claiming success", async ({ page }) => {
  test.setTimeout(300_000);
  const ctx = await childServer({ SUB_LOAD: "1", SUB_RESTORE: "fail" });
  let second: Page | undefined;
  let beside: Page | undefined;
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  try {
    await openRoot(page, ctx);
    await displayChild(page, "Researcher");
    await observeBanner(page);
    second = await rootTab(page.context(), ctx);
    await crashFromRoot(second);
    await reconnect(second);
    await expect(banner(page)).toHaveText(REQUEST_ONLY_COPY, { timeout: 60_000 });

    // The other tab closes the root through the shipped card menu.
    // The root-presenting tab owns the direct stop decision (the overview card
    // shows the local confirmation only when the root is not presented).
    await second.locator("#running-region .card").first().locator(".card-menu").click({ timeout: 15_000 });
    await second.locator(".card-menu-popup .card-menu-item", { hasText: "Stop and close conversation" }).click({ timeout: 15_000 });
    // A crashed root with no live turn settles directly; a live one asks first.
    // `isVisible` does not wait, so look again until the card is gone.
    const stopConfirm = second.locator("[data-role='stop-confirm']");
    const cards = second.locator("#running-region .card");
    await expect(async () => {
      if (await stopConfirm.isVisible()) await stopConfirm.click({ timeout: 1_000 });
      await expect(cards).toHaveCount(0, { timeout: 1_000 });
    }).toPass({ timeout: 30_000 });

    // The displayed child surface ends with its root; no recovery frame ever
    // claims the work was restored.
    await expect(designation(page)).toHaveCount(0, { timeout: 30_000 });
    const texts = (await bannerLog(page)).map(state => state.text);
    expect(texts.every(text => text === "" || text === STAGING_COPY || text === REQUEST_ONLY_COPY)).toBe(true);

    // Another root in the same project is still usable.
    beside = await page.context().newPage();
    beside.on("pageerror", error => pageErrors.push(error.message));
    await openRoot(beside, ctx);
    await send(beside, "hello again");
    await expect(beside.locator("#app .row.md", { hasText: "Smoke stream 1." })).toHaveCount(1, { timeout: 30_000 });
    expect(pageErrors).toEqual([]);
  } finally {
    await beside?.close();
    await second?.close();
    await ctx.dispose();
  }
});
