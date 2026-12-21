// Stage 6.2: the launcher presents agents as a radiogroup of cards while the
// hidden #launcher-agent select stays the single value the existing specs drive
// with selectOption. Clicking a card and selecting an option stay in sync, and
// Start still reaches the consent handshake.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProject } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


async function launcherServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-launcher-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-launcher-project-")));
  await writeFile(configPath, JSON.stringify({
    alpha: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Alpha Agent" },
    beta: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Beta Agent" },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, dispose: () => server.dispose() };
}

const card = (page: Page, agentKey: string) =>
  page.locator(`[data-role="launcher-agents"] [role="radio"][data-agent-key="${agentKey}"]`);

test("launcher cards and the hidden select stay in sync and Start launches", async ({ page }) => {
  const ctx = await launcherServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, page.url(), ctx.project);
    // R2-7 (F7): a successful open already closes the drawer and opens the
    // launcher; the flow no longer needs a manual close and New.
    await expect(page.locator("[data-role='launcher']")).toBeVisible();

    const radios = page.locator('[data-role="launcher-agents"] [role="radio"]');
    const optionKeys = await page.locator("#launcher-agent option").evaluateAll(options =>
      options.map(option => (option as HTMLOptionElement).value));
    await expect(radios).toHaveCount(optionKeys.length);
    expect(optionKeys).toEqual(await radios.evaluateAll(cards => cards.map(card => (card as HTMLElement).dataset.agentKey)));

    // The checked card mirrors the select's starting value.
    const checked = page.locator('[data-role="launcher-agents"] [role="radio"][aria-checked="true"]');
    await expect(checked).toHaveCount(1);
    const selected = await page.locator("#launcher-agent").inputValue();
    expect(await checked.getAttribute("data-agent-key")).toBe(selected);

    // Arrow keys move the choice and keep focus on a card.
    await checked.focus();
    await page.keyboard.press("ArrowRight");
    const keys = await radios.evaluateAll(cards => cards.map(card => (card as HTMLElement).dataset.agentKey ?? ""));
    const expectedNext = keys[(keys.indexOf(selected) + 1) % keys.length]!;
    await expect(card(page, expectedNext)).toHaveAttribute("aria-checked", "true");
    await expect(card(page, expectedNext)).toBeFocused();
    await expect(page.locator("#launcher-agent")).toHaveValue(expectedNext);

    // Clicking a card sets the select value and moves aria-checked.
    await card(page, "beta").click();
    await expect(page.locator("#launcher-agent")).toHaveValue("beta");
    await expect(card(page, "beta")).toHaveAttribute("aria-checked", "true");
    for (const other of await radios.evaluateAll(cards => cards.map(card => (card as HTMLElement).dataset.agentKey))) {
      if (other !== "beta") await expect(card(page, other!)).toHaveAttribute("aria-checked", "false");
    }

    // The reverse direction: selectOption (the shared spec path) updates cards.
    await page.locator("#launcher-agent").selectOption("alpha");
    await expect(card(page, "alpha")).toHaveAttribute("aria-checked", "true");
    await expect(card(page, "beta")).toHaveAttribute("aria-checked", "false");

    // Start still launches through the ordinary consent handshake.
    await page.locator("#launcher-start").click();
    await expect(page.locator("#app .consent")).toHaveCount(1);
    await expect(page.locator("#app .consent")).toContainText("Alpha Agent");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("Escape closes the launcher", async ({ page }) => {
  const ctx = await launcherServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, page.url(), ctx.project);
    const launcher = page.locator("[data-role='launcher']");
    await expect(launcher).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(launcher).toBeHidden();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("Duplicate and End stay hidden on the launcher and return with a shown conversation", async ({ page }) => {
  test.setTimeout(90_000);
  const ctx = await launcherServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, page.url(), ctx.project);
    const launcher = page.locator("[data-role='launcher']");
    await expect(launcher).toBeVisible();
    await expect(page.locator("#duplicate-tab")).toBeHidden();
    await expect(page.locator("#stop-chat")).toBeHidden();

    await page.locator("#launcher-start").click();
    await expect(page.locator("#app .consent")).toBeVisible();
    await page.locator("#app .consent .btn-primary").click();
    await expect(page.locator("#stop-chat")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#duplicate-tab")).toBeVisible();

    // The launcher over a live conversation hides both again; Cancel restores them.
    await page.locator("#new-conversation").click();
    await expect(launcher).toBeVisible();
    await expect(page.locator("#duplicate-tab")).toBeHidden();
    await expect(page.locator("#stop-chat")).toBeHidden();
    await page.locator("#launcher-cancel").click();
    await expect(launcher).toBeHidden();
    await expect(page.locator("#duplicate-tab")).toBeVisible();
    await expect(page.locator("#stop-chat")).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("agent cards carry a command line and Enter on a focused card starts", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await launcherServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, page.url(), ctx.project);
    await expect(page.locator("[data-role='launcher']")).toBeVisible();

    const alpha = card(page, "alpha");
    await expect(alpha.locator(".launcher-agent-desc"))
      .toHaveText(process.execPath.split(/[\\/]/).pop() ?? process.execPath);

    await alpha.focus();
    await expect(alpha).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#app .consent")).toBeVisible();
    await expect(page.locator("#app .consent")).toContainText("Alpha Agent");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("Enter in the directory field starts the conversation", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await launcherServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, page.url(), ctx.project);
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    await page.locator("[data-role='launcher-directory-chip'] button").click();
    const directory = page.locator("#launcher-directory");
    await expect(directory).toBeVisible();
    await directory.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#app .consent")).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the launcher sits centred in the chat region like the start page", async ({ page }) => {
  const ctx = await launcherServer();
  try {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, page.url(), ctx.project);
    const launcher = page.locator("[data-role='launcher']");
    await expect(launcher).toBeVisible();
    const box = await launcher.boundingBox();
    const region = await page.locator("#chat-region").boundingBox();
    expect(box).not.toBeNull();
    expect(region).not.toBeNull();
    const launcherMid = box!.x + box!.width / 2;
    const regionMid = region!.x + region!.width / 2;
    expect(Math.abs(launcherMid - regionMid)).toBeLessThanOrEqual(2);
    // Same 640px content column as the start page.
    const contentWidth = await launcher.evaluate(node => {
      const style = getComputedStyle(node);
      return node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    });
    expect(Math.round(contentWidth)).toBe(640);
  } finally { await ctx.dispose(); }
});
