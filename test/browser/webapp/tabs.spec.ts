// 48-01 (TAB-02): independent project tabs. Real server + real Chromium. One
// other-tab event crosses every layer: facts → per-connection channel → project
// event hub → typed wire → shell DOM → composition root. Tab A keeps its own
// surface and gets exactly one quiet, attributed notice; the acting tab is
// silent. Linux/Chromium evidence only.
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { announcer, statusLine, tabNotices } from "../support/messageBar";
import { expect, type Page } from "@playwright/test";
import { agentServer } from "./support/agentServer";
import { launchAgent, launchSmokeRoot, openProject, presentRoot, startAgent } from "./support/openChat";
import { test } from "./support/serverHarness";
import { ROOT_TIMELINE, rowOffsetFromTop, scrollRowToTop } from "./support/timelineScroll";
import { topRowId } from "./support/readPosition";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { typePrompt } from "./support/composer";
import { SHORT } from "./support/timeouts";
import { sentFrames, type WireFrame } from "./support/frames";

/** Two agent definitions over one real smoke agent: distinct consent identities. */
const tabServer = () => agentServer({
  configPrefix: "acp-tabs-",
  projectPrefix: "acp-project-",
  cleanup: false,
  agents: [
    { key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT] },
    { key: "other", displayName: "Other Agent", args: [SMOKE_AGENT] },
  ],
});

const originOf = (url: string): string => new URL(url).origin;
const cards = (page: Page) => page.locator("#running-region [data-role='running-card']");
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
async function secondTab(context: { newPage(): Promise<Page> }, server: { url: string }, dir: string): Promise<Page> {
  const second = await context.newPage();
  await second.goto(`${originOf(server.url)}/`);
  await openProject(second, server.url, dir);
  return second;
}

async function cardTitle(page: Page, index = 0): Promise<string> {
  const value = await cards(page).nth(index).locator("[data-role='card-title']").textContent();
  return (value ?? "").trim();
}

test("another tab's create leaves the launcher and notices once", async ({ page, context }) => {
  const ctx = await tabServer();
  try {
    await launcherTab(page, ctx.server.url, ctx.project);

    const second = await secondTab(context, ctx.server, ctx.project);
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
    await expect(tabNotices(page)).toHaveCount(1);
    await expect(tabNotices(page)).toHaveText(`Created in another tab: ${title}.`);
    await expect(statusLine(page)).toHaveText(`Created in another tab: ${title}.`);
    // The list is never a live region; the polite announcer speaks once.
    await expect(page.locator("[data-role='message-list']")).not.toHaveAttribute("aria-live", /.*/);
    await expect(announcer(page)).toContainText(`Created in another tab: ${title}.`);

    // The acting tab is silent about its own create.
    await expect(tabNotices(second)).toHaveCount(0);

    // TAB-01: one runtime, one process, one registry entry — never one per tab.
    expect(spawned(ctx.server)).toHaveLength(1);
    const listed = await page.evaluate(async () => (await fetch("/api/projects")).json()) as {
      projects: Array<{ selected: boolean; liveChats: number }>;
    };
    expect(listed.projects.filter(project => project.selected).map(project => project.liveChats)).toEqual([1]);
  } finally { await ctx.dispose(); }
});

test("an unanswered consent card is not replaced by another tab's create", async ({ page, context }) => {
  const ctx = await tabServer();
  try {
    await page.goto(ctx.server.url);
    await openProject(page, ctx.server.url, ctx.project);
    // A leaves its consent card unanswered — no agent starts from this tab.
    await launchAgent(page, "smoke");
    await expect(page.locator("#app .consent")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeHidden();

    const second = await secondTab(context, ctx.server, ctx.project);
    await startAgent(second, "other");
    await expect(second.locator("#stop-chat")).toBeVisible();

    // The consent card survives; the tab is not pulled onto the other root.
    await expect(page.locator("#app .consent")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeHidden();
    await expect(tabNotices(page)).toHaveCount(1);
    await expect(tabNotices(second)).toHaveCount(0);
  } finally { await ctx.dispose(); }
});

test("another tab's rename notices once with the new title", async ({ page, context }) => {
  const ctx = await tabServer();
  try {
    await launcherTab(page, ctx.server.url, ctx.project);

    const second = await secondTab(context, ctx.server, ctx.project);
    await startAgent(second, "other");
    await expect(second.locator("#stop-chat")).toBeVisible();
    await expect(tabNotices(page)).toHaveCount(1);
    expect(await tabNotices(page).textContent()).toMatch(/^Created in another tab: /);

    // A rename by the acting tab replaces the same row in place (one per chatId).
    await cards(second).first().locator("[data-role='card-menu']").click();
    await second.locator("[data-role='card-menu-popup'] [data-role='card-menu-item']", { hasText: "Rename conversation" }).click();
    const input = cards(second).first().locator(".card-rename");
    await input.fill("Shared task");
    await input.press("Enter");
    await expect(cards(second).first().locator("[data-role='card-title']")).toHaveText("Shared task");

    await expect(tabNotices(page)).toHaveCount(1);
    await expect(tabNotices(page)).toHaveText("Renamed in another tab: Shared task.");
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    await expect(tabNotices(second)).toHaveCount(0);
  } finally { await ctx.dispose(); }
});

// --- 48-12 (TAB-02/TAB-03): per-tab reading position -------------------------

/** Scroll the timeline so the nth data row sits at its top, then notify. */
const scrollRoot = (page: Page, index: number): Promise<void> => scrollRowToTop(page, ROOT_TIMELINE, index);

/** How far the named row sits below the timeline's viewport top (px). */
const rootRowOffsetFromTop = (page: Page, id: string): Promise<number | null> => rowOffsetFromTop(page, ROOT_TIMELINE, id);

async function startSecondRoot(page: Page, agentName: string): Promise<void> {
  await launchSmokeRoot(page, 2, { agentName });
}

/** Present a running root from the launcher card list. */
test("each tab keeps its own reading position per root across switches", async ({ page, context }) => {
  test.setTimeout(SHORT);
  const ctx = await tabServer();
  const sent = sentFrames<WireFrame>(page);
  try {
    // A short viewport keeps the corpus transcript scrollable.
    await page.setViewportSize({ width: 1000, height: 480 });
    await page.goto(ctx.server.url);
    await openProject(page, ctx.server.url, ctx.project);
    await startAgent(page, "smoke");
    await expect(page.locator("#stop-chat")).toBeVisible();

    const timeline = page.locator("#app [data-role='timeline']");
    await typePrompt(page, "corpus: viewport");
    await expect(timeline).toContainText("after tool");
    await expect.poll(() => timeline.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);

    // B presents the same root and sits at its own position.
    const second = await secondTab(context, ctx.server, ctx.project);
    await presentRoot(second, 0);
    await expect(second.locator("#stop-chat")).toBeVisible();
    const bPosition = await topRowId(second);
    expect(bPosition).not.toBeNull();

    // A scrolls R1 to a middle row and lets the 200 ms idle report settle.
    const rowCount = await page.evaluate(() =>
      Array.from((document.querySelector("#app [data-role='timeline']") as HTMLElement).children).filter(row => (row as HTMLElement).dataset.id).length);
    expect(rowCount).toBeGreaterThan(2);
    const anchorsBefore = sent.filter(frame => frame.command === "chat/anchor").length;
    await scrollRoot(page, Math.floor(rowCount / 2));
    const saved = await topRowId(page);
    expect(saved).not.toBeNull();
    // The 200 ms idle anchor report reached the host.
    await expect.poll(() => sent.filter(frame => frame.command === "chat/anchor").length).toBeGreaterThan(anchorsBefore);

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
    expect(await topRowId(second)).toBe(bPosition);
  } finally { await ctx.dispose(); }
});
