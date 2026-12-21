// 48-01 (TAB-02): independent project tabs. Real server + real Chromium. One
// other-tab event crosses every layer: facts → per-connection channel → project
// event hub → typed wire → shell DOM → composition root. Tab A keeps its own
// surface and gets exactly one quiet, attributed notice; the acting tab is
// silent. Linux/Chromium evidence only.
import { announcer, statusLine, tabNoticeText, tabNotices } from "../support/messageBar";
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { launchAgent, openProject, presentRoot, startAgent } from "./support/openChat";
import { test } from "./support/serverHarness";
import { ROOT_TIMELINE, rowOffsetFromTop, scrollRowToTop } from "./support/timelineScroll";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


/** Two agent definitions over one real smoke agent: distinct consent identities. */
const tabServer = () => agentServer({
  configPrefix: "acp-tabs-",
  projectPrefix: "acp-project-",
  cleanup: false,
  agents: [
    { key: "smoke", displayName: "Smoke Agent", args: [SMOKE_AGENT] },
    { key: "other", displayName: "Other Agent", args: [SMOKE_AGENT] },
  ],
});

const originOf = (url: string): string => new URL(url).origin;
const notices = tabNotices;
const noticeText = tabNoticeText;
const cards = (page: Page) => page.locator("#running-region .card");
const spawned = (server: { stderr(): string[] }): string[] =>
  server.stderr().filter(line => /standalone ports: spawned agent/.test(line));

/** A tab that has selected the project and sits on the launcher. */
async function launcherTab(page: Page, url: string, dir: string): Promise<void> {
  await page.goto(url);
  await openProject(page, url, dir);
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await page.locator("#new-conversation").click();
  await expect(page.locator("[data-role='launcher']")).toBeVisible();
}

/** A second tab on the same cookie, holding the same project. */
async function secondTab(context: { newPage(): Promise<Page> }, server: { url: string }, dir: string, errors: string[]): Promise<Page> {
  const second = await context.newPage();
  second.on("pageerror", error => errors.push(error.message));
  await second.goto(`${originOf(server.url)}/`);
  await openProject(second, server.url, dir);
  return second;
}

async function cardTitle(page: Page, index = 0): Promise<string> {
  const value = await cards(page).nth(index).locator(".card-title").textContent();
  return (value ?? "").trim();
}

test("another tab's create leaves the launcher and notices once", async ({ page, context }) => {
  const ctx = await tabServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await launcherTab(page, ctx.server.url, ctx.project);

    const second = await secondTab(context, ctx.server, ctx.project, errors);
    await startAgent(second, "other");
    await expect(second.locator("#stop-chat")).toBeVisible();

    // Tab A never moved: the launcher stays, no chat was mounted or presented.
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    await expect(page.locator("#stop-chat")).toBeHidden();
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(0);

    // The shared fact still arrives: one card, titled as the launcher sees it.
    await expect(cards(page)).toHaveCount(1);
    const title = await cardTitle(page);

    // Exactly one quiet notice, attributed and content-free.
    await expect(notices(page)).toHaveCount(1);
    await expect(noticeText(page)).toHaveText(`Created in another tab: ${title}.`);
    await expect(statusLine(page)).toHaveText(`Created in another tab: ${title}.`);
    // The list is never a live region; the polite announcer speaks once.
    await expect(page.locator("[data-role='message-list']")).not.toHaveAttribute("aria-live", /.*/);
    await expect(announcer(page)).toContainText(`Created in another tab: ${title}.`);

    // The acting tab is silent about its own create.
    await expect(notices(second)).toHaveCount(0);

    // TAB-01: one runtime, one process, one registry entry — never one per tab.
    expect(spawned(ctx.server)).toHaveLength(1);
    const listed = await page.evaluate(async () => (await fetch("/api/projects")).json()) as {
      projects: Array<{ selected: boolean; liveChats: number }>;
    };
    expect(listed.projects.filter(project => project.selected).map(project => project.liveChats)).toEqual([1]);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an unanswered consent card is not replaced by another tab's create", async ({ page, context }) => {
  const ctx = await tabServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await openProject(page, ctx.server.url, ctx.project);
    // A leaves its consent card unanswered — no agent starts from this tab.
    await launchAgent(page, "smoke");
    await expect(page.locator("#app .consent")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeHidden();

    const second = await secondTab(context, ctx.server, ctx.project, errors);
    await startAgent(second, "other");
    await expect(second.locator("#stop-chat")).toBeVisible();

    // The consent card survives; the tab is not pulled onto the other root.
    await expect(page.locator("#app .consent")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeHidden();
    await expect(notices(page)).toHaveCount(1);
    await expect(notices(second)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("another tab's rename notices once with the new title", async ({ page, context }) => {
  const ctx = await tabServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await launcherTab(page, ctx.server.url, ctx.project);

    const second = await secondTab(context, ctx.server, ctx.project, errors);
    await startAgent(second, "other");
    await expect(second.locator("#stop-chat")).toBeVisible();
    await expect(notices(page)).toHaveCount(1);
    expect(await noticeText(page).textContent()).toMatch(/^Created in another tab: /);

    // A rename by the acting tab replaces the same row in place (one per chatId).
    await cards(second).first().locator(".card-menu").click();
    await second.locator(".card-menu-popup .card-menu-item", { hasText: "Rename conversation" }).click();
    const input = cards(second).first().locator(".card-rename");
    await input.fill("Shared task");
    await input.press("Enter");
    await expect(cards(second).first().locator(".card-title")).toHaveText("Shared task");

    await expect(notices(page)).toHaveCount(1);
    await expect(noticeText(page)).toHaveText("Renamed in another tab: Shared task.");
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    await expect(notices(second)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

// --- 48-12 (TAB-02/TAB-03): per-tab reading position -------------------------

/** The first row at/under the viewport top — the anchor the renderer reports. */
const firstVisibleId = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const timeline = document.querySelector("#app [data-role='timeline']") as HTMLElement | null;
    if (!timeline) return null;
    const top = timeline.getBoundingClientRect().top;
    for (const row of Array.from(timeline.children) as HTMLElement[]) {
      if (row.getBoundingClientRect().bottom > top + 0.5) return row.dataset.id ?? null;
    }
    return null;
  });

/** Scroll the timeline so the nth data row sits at its top, then notify. */
const scrollRoot = (page: Page, index: number): Promise<void> => scrollRowToTop(page, ROOT_TIMELINE, index);

/** How far the named row sits below the timeline's viewport top (px). */
const rootRowOffsetFromTop = (page: Page, id: string): Promise<number | null> => rowOffsetFromTop(page, ROOT_TIMELINE, id);

/** Start a second root from this tab's launcher (the 47-09 launch loop). */
async function startSecondRoot(page: Page, agentName: string): Promise<void> {
  await page.locator("#new-conversation").click();
  await expect(page.locator("#launcher-agent")).toBeVisible();
  await page.locator("#launcher-agent").selectOption(agentName);
  await page.locator("#launcher-start").click();
  await expect(async () => {
    const consent = page.locator("#app .consent .btn-primary");
    if (await consent.count() > 0) await consent.click({ timeout: 2_000 }).catch(() => {});
    await expect(cards(page)).toHaveCount(2, { timeout: 1_000 });
  }).toPass({ timeout: 25_000 });
}

/** Present a running root from the launcher card list. */
test("each tab keeps its own reading position per root across switches", async ({ page, context }) => {
  test.setTimeout(60_000);
  const ctx = await tabServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    // A short viewport keeps the corpus transcript scrollable.
    await page.setViewportSize({ width: 1000, height: 480 });
    await page.goto(ctx.server.url);
    await openProject(page, ctx.server.url, ctx.project);
    await startAgent(page, "smoke");
    await expect(page.locator("#stop-chat")).toBeVisible();

    const timeline = page.locator("#app [data-role='timeline']");
    const composer = page.locator("textarea[data-role='composer-input']");
    await composer.fill("corpus: viewport");
    await composer.press("Enter");
    await expect(timeline).toContainText("after tool");
    await expect.poll(() => timeline.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);

    // B presents the same root and sits at its own position.
    const second = await secondTab(context, ctx.server, ctx.project, errors);
    await presentRoot(second, 0);
    await expect(second.locator("#stop-chat")).toBeVisible();
    const bPosition = await firstVisibleId(second);
    expect(bPosition).not.toBeNull();

    // A scrolls R1 to a middle row and lets the 200 ms idle report settle.
    const rowCount = await page.evaluate(() =>
      Array.from((document.querySelector("#app [data-role='timeline']") as HTMLElement).children).filter(row => (row as HTMLElement).dataset.id).length);
    expect(rowCount).toBeGreaterThan(2);
    await scrollRoot(page, Math.floor(rowCount / 2));
    const saved = await firstVisibleId(page);
    expect(saved).not.toBeNull();
    await page.waitForTimeout(400);

    // A starts a second root from its own launcher (grant already durable:
    // the same agent definition, so the host presents it without a consent card).
    await startSecondRoot(page, "smoke");
    await expect(cards(page)).toHaveCount(2);
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 2");

    // A switches back to R1: its own anchor is restored.
    await presentRoot(page, 0);
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 1");
    await expect(timeline).toContainText("corpus: viewport");
    await expect.poll(() => rootRowOffsetFromTop(page, saved!)).not.toBeNull();
    const restoredOffset = await rootRowOffsetFromTop(page, saved!);
    expect(Math.abs(restoredOffset!)).toBeLessThanOrEqual(2);

    // B never moved: A's scrolling and switches are not B's fact.
    expect(await firstVisibleId(second)).toBe(bPosition);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
