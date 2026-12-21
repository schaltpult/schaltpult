// UI refresh stage 7.3: the command palette. Real server, real Chromium and the
// real smoke agent; every activation goes through the shipped path (drawer
// toggle, project open, theme choice), and focus restoration is the evidence
// for the Escape-stack registration.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


const dialog = (page: Page) => page.getByRole("dialog", { name: "Command palette" });
const options = (page: Page) => page.locator("#palette-listbox .palette-option");
const rootTheme = (page: Page): Promise<string | null> =>
  page.evaluate(() => document.documentElement.dataset.theme ?? null);

async function authorized(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
}

test("the header button opens the palette, filtering marks the match and Enter activates", async ({ page }) => {
  const server = await startServerWith();
  try {
    await authorized(page, server.url);
    await page.locator("#command-palette").click();
    await expect(dialog(page)).toBeVisible();

    await page.locator("#palette-input").fill("settings");
    // "Settings" and "Schaltpult: Reset Settings and State..." both match; the panel ranks first.
    await expect(options(page)).toHaveCount(2);
    await expect(options(page).first().locator("mark")).toHaveText("Settings");
    await expect(options(page).first()).toHaveAttribute("aria-selected", "true");

    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator("#settings-panel")).toBeVisible();
  } finally { await server.dispose(); }
});

test("Ctrl+K opens the palette, and Escape and the backdrop close it with focus restored", async ({ page }) => {
  const server = await startServerWith();
  try {
    await authorized(page, server.url);
    await page.locator("#files-toggle").focus();
    await page.keyboard.press("Control+k");
    await expect(dialog(page)).toBeVisible();
    await expect(page.locator("#palette-input")).toBeFocused();
    await expect(page.locator("#palette-input")).toHaveAttribute("aria-expanded", "true");

    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("files-toggle");

    await page.keyboard.press("Control+k");
    await expect(dialog(page)).toBeVisible();
    await page.locator(".palette-backdrop").click({ position: { x: 8, y: 8 } });
    await expect(dialog(page)).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("files-toggle");
  } finally { await server.dispose(); }
});

test("arrow keys move the active option and Enter applies the chosen theme", async ({ page }) => {
  const server = await startServerWith();
  try {
    await authorized(page, server.url);
    await page.keyboard.press("Control+k");
    await page.locator("#palette-input").fill("theme");
    await expect(options(page)).toHaveCount(7);
    await expect(options(page).nth(0)).toContainText("Theme: Catppuccin Mocha");
    await expect(options(page).nth(0)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#palette-input")).toHaveAttribute("aria-activedescendant", "palette-option-0");

    await page.keyboard.press("ArrowDown");
    await expect(options(page).nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#palette-input")).toHaveAttribute("aria-activedescendant", "palette-option-1");

    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeHidden();
    expect(await rootTheme(page)).toBe("macchiato");
  } finally { await server.dispose(); }
});

test("a saved project entry opens that project", async ({ page }) => {
  const configDir = await mkdtemp(join(tmpdir(), "acp-palette-project-config-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-palette-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke Agent" },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  try {
    await authorized(page, server.url);
    // Record the project through the shipped form so the catalog has a row.
    await page.locator("#projects-toggle").click();
    await page.locator("#directory").fill(project);
    await page.locator("#select-project").click();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
    // R2-7 (F7): a successful open closes the drawer by itself.
    await expect(page.locator("#shell-drawer")).toBeHidden();

    const name = project.split("/").pop() ?? project;
    await page.locator("#command-palette").click();
    await page.locator("#palette-input").fill(name.slice(0, Math.min(name.length, 12)));
    const projectOption = page.locator('#palette-listbox [data-kind="project"]');
    await expect(projectOption).toHaveCount(1);
    await expect(projectOption).toContainText(name);
    await projectOption.click();
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
  } finally { await server.dispose(); }
});

test("a live chat offers its conversation, the launcher agents and the panels", async ({ page }) => {
  const configDir = await mkdtemp(join(tmpdir(), "acp-palette-config-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-palette-chat-")));
  await writeFile(configPath, JSON.stringify({
    smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke Agent" },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  try {
    await openChat(page, server.url, project);
    await page.keyboard.press("Control+k");
    await expect(dialog(page)).toBeVisible();
    await expect(page.locator('#palette-listbox [data-kind="conversation"]')).toHaveCount(1);
    await expect(page.locator('#palette-listbox [data-kind="new-conversation"]').first()).toContainText("New conversation with");
    await expect(page.locator('#palette-listbox [data-kind="panel"]')).toHaveCount(7);
    await expect(page.locator('#palette-listbox [data-kind="theme"]')).toHaveCount(7);
    // A live chat pins this tab's project, so no project row is offered.
    await expect(page.locator('#palette-listbox [data-kind="project"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
  } finally { await server.dispose(); }
});

test("the agent management command opens its own drawer", async ({ page }) => {
  const server = await startServerWith();
  try {
    await authorized(page, server.url);
    await page.keyboard.press("Control+k");
    await page.locator("#palette-input").fill("agent management");
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await expect(page.locator("#shell-drawer")).toHaveAttribute("aria-label", "Agent management");
    await expect(page.locator("#configuration-panel")).toBeVisible();
    await expect(page.locator("#settings-panel")).toBeHidden();
  } finally { await server.dispose(); }
});

test("the Files command toggles the docked column like the header button, never a drawer", async ({ page }) => {
  const server = await startServerWith();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await authorized(page, server.url);
    const run = async (): Promise<void> => {
      await page.keyboard.press("Control+k");
      await page.locator("#palette-input").fill("Files");
      await expect(options(page).first()).toContainText("Files");
      await page.keyboard.press("Enter");
      await expect(dialog(page)).toBeHidden();
    };
    await run();
    await expect(page.locator("#files-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#shell-drawer")).toBeHidden();
    await run();
    await expect(page.locator("#files-toggle")).toHaveAttribute("aria-expanded", "false");
  } finally { await server.dispose(); }
});
