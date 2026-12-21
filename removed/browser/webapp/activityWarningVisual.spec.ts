// 52-WR-03 visual evidence: the persistent head bar at the responsive
// breakpoints in both shipped themes and in forced colors. Real server, real
// agent stall, shipped bundle. Artefacts live under temp/activity-warning/.
import { expect, type Page } from "@playwright/test";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat } from "./support/openChat";
import { statusLine } from "../support/messageBar";
import { startServerWith, test } from "./support/serverHarness";

const SMOKE_AGENT = join(process.cwd(), "test/support/installedSmokeAgent.ts");
const OUT = join(process.cwd(), "temp/activity-warning");

async function stallServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-warning-visual-"));
  const configPath = join(configDir, "agents.json");
  const settingsPath = join(configDir, "settings.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-warning-visual-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Stall Agent",
      env: { SMOKE_PROGRESS_DELAY_MS: "600000" },
    },
  }));
  await writeFile(settingsPath, JSON.stringify({ version: 1, settings: { inactivityWarningSeconds: 1 } }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, dispose: () => server.dispose() };
}

async function closeDrawer(page: Page): Promise<void> {
  if (await page.locator("#shell-drawer-close").isVisible()) {
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#shell-drawer")).toBeHidden();
  }
}

async function chooseTheme(page: Page, label: "Catppuccin Mocha" | "Catppuccin Latte"): Promise<void> {
  if (await page.locator("#settings-panel").isHidden()) await page.locator("#settings-toggle").click();
  await expect(page.locator("#appearance-panel")).toBeVisible();
  await page.getByRole("radio", { name: label }).click();
  await expect(page.getByRole("radio", { name: label })).toHaveAttribute("aria-checked", "true");
  await closeDrawer(page);
}

test("the inactivity bar at the breakpoints, both themes and forced colors", async ({ page }) => {
  test.setTimeout(150_000);
  const ctx = await stallServer();
  try {
    await mkdir(OUT, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.server.url, ctx.project);
    await page.locator("[data-role='composer-input']").fill("stay silent");
    await page.locator("[data-role='composer-input']").press("Enter");
    await expect(statusLine(page)).toContainText("No agent activity for", { timeout: 20_000 });

    await chooseTheme(page, "Catppuccin Latte");
    for (const [width, height] of [[1440, 900], [900, 800], [700, 800], [390, 844], [320, 700]] as const) {
      await page.setViewportSize({ width, height });
      await expect(statusLine(page)).toBeVisible();
      await page.screenshot({ path: join(OUT, `bar-latte-${width}.png`), fullPage: false });
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await chooseTheme(page, "Catppuccin Mocha");
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await expect(statusLine(page)).toBeVisible();
      await page.screenshot({ path: join(OUT, `bar-mocha-${width}.png`), fullPage: false });
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ forcedColors: "active" });
    await expect(statusLine(page)).toBeVisible();
    await page.screenshot({ path: join(OUT, "bar-forced-colors-1440.png"), fullPage: false });
    await page.emulateMedia({ forcedColors: "none" });
  } finally {
    await ctx.dispose();
  }
});
