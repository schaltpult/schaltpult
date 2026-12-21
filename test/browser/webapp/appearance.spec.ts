// UI refresh stage 7.1/7.2: the per-browser appearance preferences. Real
// server, real Chromium, computed styles — Mocha is the default regardless of
// the OS setting, Latte is stored per browser and applied before first paint,
// and compact density keeps every shipped geometry floor.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat, openProject, startAgent } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { clickHeaderMenu } from "./support/headerMenu";

const AGENT = join(process.cwd(), "test/browser/webapp/support/toolDetailsAgent.ts");

/** Mocha `--acp-surface`; Latte `--acp-surface`. */
const MOCHA_SURFACE = "rgb(30, 30, 46)";
const LATTE_SURFACE = "rgb(239, 241, 245)";

const rootTheme = (page: Page): Promise<string | null> =>
  page.evaluate(() => document.documentElement.dataset.theme ?? null);

async function openSettings(page: Page): Promise<void> {
  if (await page.locator("#settings-panel").isHidden()) await clickHeaderMenu(page, "Settings");
  await expect(page.locator("#appearance-panel")).toBeVisible();
}

type ToolFixture = { server: Awaited<ReturnType<typeof startServerWith>>; project: string };

async function toolServer(): Promise<ToolFixture> {
  const configDir = await mkdtemp(join(tmpdir(), "acp-appearance-config-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-appearance-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: { command: process.execPath, args: [AGENT], displayName: "Tool Details Agent" },
  }));
  return { server: await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } }), project };
}

test("Mocha is the palette under both OS color-scheme emulations", async ({ page }) => {
  const server = await startServerWith();
  try {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto(server.url);
      await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
      await expect(page.locator("#app")).toHaveCSS("background-color", MOCHA_SURFACE);
      expect(await rootTheme(page), `root theme under colorScheme=${colorScheme}`).toBeNull();
      await expect(page.locator("#app")).toHaveAttribute("data-density", "compact");
    }
  } finally { await server.dispose(); }
});

test("Latte persists across a reload and is on the root at DOMContentLoaded", async ({ page }) => {
  const server = await startServerWith();
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    expect(await rootTheme(page)).toBeNull();

    await openSettings(page);
    await page.getByRole("radio", { name: "Catppuccin Latte" }).click();
    await expect(page.getByRole("radio", { name: "Catppuccin Latte" })).toHaveAttribute("aria-checked", "true");
    expect(await rootTheme(page)).toBe("latte");
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.theme"))).toBe("latte");
    await expect(page.locator("#app")).toHaveCSS("background-color", LATTE_SURFACE);

    // The probe reads the root at DOMContentLoaded: after the inlined <head>
    // bootstrap, before the module script could have applied anything.
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => {
        (window as unknown as { __themeAtReady?: string }).__themeAtReady =
          document.documentElement.dataset.theme ?? "none";
      });
    });
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    expect(await page.evaluate(() => (window as unknown as { __themeAtReady?: string }).__themeAtReady)).toBe("latte");
    await expect(page.locator("#app")).toHaveCSS("background-color", LATTE_SURFACE);
  } finally { await server.dispose(); }
});

test("switching back to Mocha removes the attribute and the stored key", async ({ page }) => {
  const server = await startServerWith();
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openSettings(page);
    await page.getByRole("radio", { name: "Catppuccin Latte" }).click();
    await expect(page.locator("#app")).toHaveCSS("background-color", LATTE_SURFACE);

    await page.getByRole("radio", { name: "Catppuccin Mocha" }).click();
    await expect(page.getByRole("radio", { name: "Catppuccin Mocha" })).toHaveAttribute("aria-checked", "true");
    expect(await rootTheme(page)).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.theme"))).toBeNull();
    await expect(page.locator("#app")).toHaveCSS("background-color", MOCHA_SURFACE);

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    expect(await rootTheme(page)).toBeNull();
  } finally { await server.dispose(); }
});

test("density adds row spacing while every geometry floor holds in both modes", async ({ page }) => {
  const fixture = await toolServer();
  try {
    await openProject(page, fixture.server.url, fixture.project);
    await startAgent(page, "smoke");
    const composer = page.locator("textarea[data-role='composer-input']");
    await composer.fill("show tool details");
    await composer.press("Enter");
    const firstTool = page.locator("#app .row.tool").first();
    await expect(firstTool).toBeVisible({ timeout: 20_000 });

    const measure = async () => page.evaluate(() => {
      const tool = document.querySelector("#app .row.tool") as HTMLElement;
      const card = document.querySelector("#running-region .card") as HTMLElement;
      const toggle = tool.querySelector(".tool-toggle") as HTMLElement;
      const header = document.querySelector("#shell-header") as HTMLElement;
      const iconButton = document.querySelector("#files-toggle") as HTMLElement;
      return {
        density: (document.getElementById("app") as HTMLElement).dataset.density,
        toolPadding: getComputedStyle(tool).paddingTop,
        cardPadding: getComputedStyle(card).paddingTop,
        toggleHeight: toggle.getBoundingClientRect().height,
        headerHeight: header.getBoundingClientRect().height,
        iconButtonHeight: iconButton.getBoundingClientRect().height,
      };
    });

    const compact = await measure();
    expect(compact.density, "no stored choice means compact").toBe("compact");
    expect(compact.toolPadding).toBe("0px");
    expect(compact.cardPadding).toBe("8px");
    expect(compact.toggleHeight).toBeGreaterThanOrEqual(32);
    expect(compact.headerHeight).toBe(44);
    expect(compact.iconButtonHeight).toBeGreaterThanOrEqual(32);

    await openSettings(page);
    await page.getByRole("radio", { name: "Comfortable" }).click();
    await expect(page.getByRole("radio", { name: "Comfortable" })).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.density"))).toBe("comfortable");

    const comfortable = await measure();
    expect(comfortable.density).toBe("comfortable");
    expect(comfortable.toolPadding).toBe("4px");
    expect(comfortable.cardPadding).toBe("12px");
    expect(comfortable.toggleHeight).toBeGreaterThanOrEqual(32);
    expect(comfortable.headerHeight).toBe(44);
    expect(comfortable.iconButtonHeight).toBeGreaterThanOrEqual(32);

    // The choice is per browser and survives a reload.
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(page.locator("#app")).toHaveAttribute("data-density", "comfortable");
  } finally { await fixture.server.dispose(); }
});
