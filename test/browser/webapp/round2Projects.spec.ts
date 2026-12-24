// R2-7 (F6/F7/F8, D2): project flows and the consent card. A successful add
// lands on the launcher; a pinned tab is honest about new-tab-only switching;
// the consent card is a centred, refreshed surface with no composer under it.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchAgent, openProject } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


async function projectServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-r2-projects-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-r2-projects-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke Agent" },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, configPath, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof projectServer>>;

const launcher = (page: Page) => page.locator('[data-role="launcher"]');
const drawer = (page: Page) => page.locator("#shell-drawer");
const composer = (page: Page) => page.locator("#app .composer");

test("a successful open closes the drawer, lands on the launcher and focuses its first control", async ({ page }) => {
  const ctx: Ctx = await projectServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");

    // R2-7 (F7): with no saved projects the empty list leaves no divider.
    await page.locator("#projects-toggle").click();
    await expect(page.locator("#recents")).toBeHidden();
    await expect(page.locator("#project-form")).toBeVisible();
    await expect(page.locator("#project-form")).toHaveCSS("border-top-width", "0px");

    await page.locator("#directory").fill(ctx.project);
    await page.locator("#select-project").click();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");

    await expect(drawer(page)).toBeHidden();
    await expect(launcher(page)).toBeVisible();
    expect(await page.evaluate(() => document.activeElement?.closest('[data-role="launcher"]') !== null)).toBe(true);

    // R2-7 (F7): the reopened drawer marks the open project and hides the
    // duplicate "Selected project" line and path (kept for the status role).
    await page.locator("#projects-toggle").click();
    const current = page.locator("#recents li[data-current='true']");
    await expect(current).toHaveCount(1);
    await expect(current.locator(".recents-current")).toHaveText("Current");
    await expect(current.locator(".open-recent")).toHaveCount(0);
    await expect(current.locator(".open-in-new-tab")).toHaveCount(1);
    await expect(page.locator("#canonical-dir")).toHaveCSS("width", "1px");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the consent card is centred, keeps its facts and hides the composer until Accept", async ({ page }) => {
  const ctx: Ctx = await projectServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await launchAgent(page, "smoke");
    const card = page.locator("#app .consent");
    await expect(card).toBeVisible();
    await expect(card.locator(".consent-title")).toHaveText("Run Smoke Agent?");
    await expect(card.locator(".consent-icon svg")).toHaveCount(1);
    await expect(card).toContainText("command: " + process.execPath);
    await expect(card).toContainText(ctx.project);
    await expect(card).toContainText("local code");

    // No native ▶ glyph: a chevron icon carries the disclosure.
    expect(await card.locator("summary").textContent()).not.toContain("▶");
    await expect(card.locator(".consent-argv-chevron svg")).toHaveCount(1);
    await expect(card.locator("summary")).toHaveText("Show launch arguments (1)");

    // Centred in the chat column (2px tolerance).
    const delta = await page.evaluate(() => {
      const column = document.querySelector("#chat-region")!.getBoundingClientRect();
      const box = document.querySelector("#app .consent")!.getBoundingClientRect();
      return Math.abs((column.left + column.right) / 2 - (box.left + box.right) / 2);
    });
    expect(delta).toBeLessThanOrEqual(2);

    // Consent owns the surface: no composer, and the rail claims nothing.
    await expect(composer(page)).toBeHidden();
    await expect(page.locator("#running-region .overview-empty")).toBeHidden();
    await expect(page.locator("#running-region .overview-counts")).toBeHidden();

    await card.locator(".btn-primary").click();
    await expect(page.locator("#stop-chat")).toBeVisible({ timeout: 20_000 });
    await expect(composer(page).locator("textarea")).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
