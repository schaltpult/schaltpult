// The Running agents pane over several projects: real server, real Chromium.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clickHeaderMenu } from "./support/headerMenu";
import { composer } from "./support/composer";
import { openChat } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

const app = (page: Page) => page.locator("#app");
const projectOf = async (page: Page): Promise<string> => (await app(page).getAttribute("data-project"))!;
const group = (page: Page, projectId: string) => page.locator(`.agent-group[data-project-id="${projectId}"]`);

/** Two tabs of one browser, each with a chat in its own project. */
async function twoChats(page: Page) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-groups-"));
  const configPath = join(configDir, "agents.json");
  await writeFile(configPath, JSON.stringify({ smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke Agent" } }));
  const make = async (name: string): Promise<string> => realpath(await mkdtemp(join(tmpdir(), `acp-groups-${name}-`)));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const [one, two] = [await make("a"), await make("b")];
  await openChat(page, server.url, one);
  const oneId = await projectOf(page);
  await expect(page.locator(".agent-group-head:visible")).toHaveCount(0);
  await expect(page.locator(".overview-list .card")).toHaveCount(1);
  const other = await page.context().newPage();
  await openChat(other, new URL("/", server.url).href, two);
  const twoId = await projectOf(other);
  return { server, other, oneId, twoId };
}

test("other projects appear as groups, and a click switches to the chat", async ({ page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const t = await twoChats(page);
  try {
    // By name: the first directory sorts first, and the open one is only marked.
    await expect(page.locator(".agent-group:visible")).toHaveCount(2);
    expect(await page.locator(".agent-group:visible").evaluateAll(all => all.map(one => (one as HTMLElement).dataset.projectId))).toEqual([t.oneId, t.twoId]);
    await expect(group(page, t.oneId).locator(".agent-group-mark")).toBeVisible();
    await expect(group(page, t.twoId).locator(".agent-group-mark")).toBeHidden();
    await expect(page.locator(".overview-counts-text")).toHaveText("2 open");
    const row = group(page, t.twoId).locator(".other-card a.card-main");
    await expect(row).toHaveAccessibleName(/Ready.*project acp-groups-b-.*Opens the project\./);
    await expect(group(page, t.twoId).locator(".card-menu")).toHaveCount(0);

    if (process.env.GROUPS_SHOT !== undefined) await page.screenshot({ path: process.env.GROUPS_SHOT });
    // A title typed in the other tab arrives while this one renames its chat.
    await group(page, t.oneId).locator(".card-main").focus();
    await page.keyboard.press("F2");
    await page.locator(".card-rename").fill("half a na");
    await t.other.locator(".agent-group-open .card-main").focus();
    await t.other.keyboard.press("F2");
    await t.other.locator(".card-rename").fill("Release notes");
    await t.other.keyboard.press("Enter");
    await expect(row.locator(".card-title")).toHaveText("Release notes");
    await expect(page.locator(".card-rename")).toBeFocused();
    await expect(page.locator(".card-rename")).toHaveValue("half a na");
    await page.keyboard.press("Escape");

    // Arrow keys cross the border of a group; Left and Right fold it.
    await page.keyboard.press("ArrowDown");
    const header = group(page, t.twoId).locator(".agent-group-toggle");
    await expect(header).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(header).toHaveAttribute("aria-expanded", "false");
    await expect(row).toBeHidden();
    await expect(header).toContainText("Ready");
    await page.reload();
    await expect(header).toHaveAttribute("aria-expanded", "false");
    await header.press("ArrowRight");
    await expect(row).toBeVisible();

    await row.click();
    await expect(app(page)).toHaveAttribute("data-project", t.twoId, { timeout: 15_000 });
    await expect(composer(page)).toBeFocused();
    await expect(group(page, t.oneId).locator(".other-card")).toHaveCount(1);
    await expect(group(page, t.twoId).locator(".card.selected .card-title")).toHaveText("Release notes");
    expect(errors).toEqual([]);
  } finally {
    await t.server.dispose();
  }
});

test("search, a new tab and a new chat reach the other project", async ({ page }) => {
  test.setTimeout(90_000);
  const t = await twoChats(page);
  try {
    const row = group(page, t.twoId).locator(".other-card a.card-main");
    await expect(row).toBeVisible();
    // A new tab shows the chat at once and leaves this one alone.
    const [tab] = await Promise.all([page.context().waitForEvent("page"), row.click({ modifiers: ["ControlOrMeta"] })]);
    await expect(app(tab)).toHaveAttribute("data-project", t.twoId, { timeout: 15_000 });
    await expect(composer(tab)).toBeVisible();
    expect(new URL(tab.url()).search).toBe("");
    expect(await projectOf(page)).toBe(t.oneId);
    await tab.close();

    await page.locator("#running-search").click();
    await page.locator("#running-search-input").fill("acp-groups-b");
    const hit = page.locator(".search-result-other");
    await expect(hit).toHaveCount(1);
    await expect(hit).toContainText("Project acp-groups-b-");
    await page.keyboard.press("Escape");

    await clickHeaderMenu(page, "Settings");
    await page.locator("#other-subagents").selectOption("all");
    await page.reload();
    await expect(page.locator("#other-subagents")).toHaveValue("all");
    if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();

    await group(page, t.twoId).locator(".agent-group-new").click();
    await expect(app(page)).toHaveAttribute("data-project", t.twoId, { timeout: 15_000 });
    await expect(page.locator("#launcher-start")).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.locator("#launcher-start")).toBeVisible();
  } finally {
    await t.server.dispose();
  }
});

test("the pane works at 320 px, and marks what is not current", async ({ page }) => {
  test.setTimeout(90_000);
  const t = await twoChats(page);
  try {
    const row = group(page, t.twoId).locator(".other-card a.card-main");
    await expect(row).toBeVisible();
    await t.server.dispose();
    await expect(row).toHaveAttribute("aria-disabled", "true");
    await expect(row).toBeVisible();
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  } finally {
    await t.server.dispose();
  }
});

test("a request in another project reaches the bell, the strip and one notification of two tabs", async ({ page }) => {
  test.setTimeout(90_000);
  await page.context().addInitScript(() => {
    const shown: string[] = [];
    class Fake {
      static permission = "granted";
      static requestPermission(): Promise<string> { return Promise.resolve("granted"); }
      onclick = null;
      constructor(title: string, options: { body: string; tag: string }) { shown.push(`${options.tag} ${options.body}`); }
      close(): void {}
    }
    Object.assign(window, { Notification: Fake, shownNotifications: shown });
    localStorage.setItem("schaltpult.notifications", "on");
    document.hasFocus = () => false;
  });
  const t = await twoChats(page);
  try {
    await expect(page.locator("#attention")).toHaveAttribute("data-state", "none");
    await composer(t.other).fill("please permission");
    await composer(t.other).press("Enter");
    await expect(page.locator("#attention .acp-chip")).toHaveText("1");
    const strip = page.locator("#pending-requests .pending-request-row");
    await expect(strip).toHaveCount(1);
    await expect(strip).toContainText("Project acp-groups-b-");
    const shown = (tab: Page) => tab.evaluate(() => (window as unknown as { shownNotifications: string[] }).shownNotifications);
    await expect.poll(() => shown(page)).toHaveLength(1);
    await expect.poll(() => shown(t.other)).toHaveLength(1);
    const [[one], [two]] = [await shown(page), await shown(t.other)];
    expect(one).toContain("The agent needs your answer (project acp-groups-b-");
    expect(one).toBe(two);

    await page.locator("#attention").click();
    await expect(app(page)).toHaveAttribute("data-project", t.twoId, { timeout: 15_000 });
    await expect(page.locator("#app .permission-card")).toContainText("Smoke permission");
  } finally {
    await t.server.dispose();
  }
});
