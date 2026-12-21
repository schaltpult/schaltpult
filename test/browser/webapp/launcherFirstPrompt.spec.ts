// Round 3 item 15: the launcher's optional first message starts the
// conversation and goes through the normal chat/send path; a failed start
// keeps the typed text in the field.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat, openLauncher, openProject } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

async function promptServer(
  extraAgents: (markerPath: string) => Record<string, unknown> = () => ({}),
) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-first-prompt-"));
  const markerPath = join(configDir, "marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-first-prompt-project-")));
  await writeFile(join(configDir, "agents.json"), JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Smoke Agent",
      env: { SMOKE_MARKER: markerPath },
    },
    ...extraAgents(markerPath),
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: join(configDir, "agents.json") } });
  return {
    server,
    project,
    markerPath,
    dispose: async () => {
      await server.dispose();
      await rm(configDir, { recursive: true, force: true });
      await rm(project, { recursive: true, force: true });
    },
  };
}

async function markerLines(markerPath: string): Promise<string[]> {
  try {
    return (await readFile(markerPath, "utf8")).split("\n").filter(line => line.length > 0);
  } catch {
    return [];
  }
}

async function openLauncherFor(page: Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await page.goto(ctx.server.url);
  await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
  await openProject(page, page.url(), ctx.project);
  await expect(page.locator("[data-role='launcher']")).toBeVisible();
}

test("a first message typed in the launcher arrives at the agent as the first prompt", async ({ page }) => {
  test.setTimeout(90_000);
  const ctx = await promptServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openLauncherFor(page, ctx);
    const field = page.locator("#launcher-first-message");
    await expect(field).toBeVisible();
    await expect(page.locator("label[for='launcher-first-message']")).toHaveText("First message (optional)");

    // Shift+Enter inserts a newline and leaves the launcher open.
    await field.fill("line one");
    await field.press("Shift+Enter");
    await field.pressSequentially("line two");
    await expect(field).toHaveValue("line one\nline two");
    await expect(page.locator("[data-role='launcher']")).toBeVisible();

    await field.fill("hello from launcher");
    await page.locator("#launcher-agent").selectOption("smoke");
    await field.press("Enter");
    await expect(page.locator("#app .consent")).toBeVisible();
    await page.locator("#app .consent .btn-primary").click();
    await expect(page.locator("#stop-chat")).toBeVisible({ timeout: 20_000 });
    await expect.poll(
      async () => (await markerLines(ctx.markerPath)).filter(line => line.startsWith("prompt-start:")),
      { timeout: 20_000 },
    ).toEqual(["prompt-start:hello from launcher"]);
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a failed start keeps the typed first message in the launcher", async ({ page }) => {
  test.setTimeout(60_000);
  const missing = join(tmpdir(), `acp-missing-agent-${process.pid}-${Date.now()}`);
  const ctx = await promptServer(() => ({
    broken: { command: missing, args: [], displayName: "Broken Agent" },
  }));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openLauncherFor(page, ctx);
    await page.locator("#launcher-agent").selectOption("broken");
    const field = page.locator("#launcher-first-message");
    await field.fill("keep this text");
    await field.press("Enter");
    await expect(page.locator("#app .consent")).toBeVisible({ timeout: 20_000 });
    await page.locator("#app .consent .btn-primary").click();
    await expect(page.locator("[data-role='launcher']")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#launcher-status")).toHaveAttribute("data-result", "refused", { timeout: 20_000 });
    await expect(field).toHaveValue("keep this text");
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a declined launch from a live chat never sends its first message to the existing chat", async ({ page }) => {
  test.setTimeout(90_000);
  const ctx = await promptServer(markerPath => ({
    smoke2: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Smoke Two",
      env: { SMOKE_MARKER: markerPath },
    },
  }));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.server.url, ctx.project, "smoke");
    await expect(page.locator("#stop-chat")).toBeVisible({ timeout: 20_000 });
    await openLauncher(page);
    await page.locator("#launcher-agent").selectOption("smoke2");
    await page.locator("#launcher-first-message").fill("MUST-NOT-REACH-OLD-CHAT");
    await page.locator("#launcher-start").click();
    await expect(page.locator("#app .consent")).toBeVisible({ timeout: 20_000 });
    await page.locator("#app .consent .btn-secondary").click();
    await expect(page.locator("#app .consent")).toHaveCount(0, { timeout: 10_000 });
    // Return to the existing conversation from the rail.
    const card = page.locator("#running-region .card .card-main").first();
    await expect(card).toBeVisible({ timeout: 10_000 });
    await card.click();
    await expect(page.locator("#stop-chat")).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(3000);
    const prompts = (await markerLines(ctx.markerPath)).filter(line => line.startsWith("prompt-start:"));
    expect(prompts).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a consent-pending tab opening another tab's new chat never sends its first message there", async ({ page, context }) => {
  test.setTimeout(90_000);
  const ctx = await promptServer(markerPath => ({
    smoke2: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Smoke Two",
      env: { SMOKE_MARKER: markerPath },
    },
  }));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    // Tab 1 starts with a first message and waits on its consent card.
    await openLauncherFor(page, ctx);
    await page.locator("#launcher-agent").selectOption("smoke");
    await page.locator("#launcher-first-message").fill("MUST-NOT-REACH-B");
    await page.locator("#launcher-start").click();
    await expect(page.locator("#app .consent")).toBeVisible({ timeout: 20_000 });

    // Tab 2 creates its own chat B while tab 1's start is still pending.
    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    try {
      await second.goto(ctx.server.url);
      await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
      await openProject(second, ctx.server.url, ctx.project);
      await expect(second.locator("[data-role='launcher']")).toBeVisible();
      await second.locator("#launcher-agent").selectOption("smoke2");
      await second.locator("#launcher-start").click();
      await expect(second.locator("#app .consent")).toBeVisible({ timeout: 20_000 });
      await second.locator("#app .consent .btn-primary").click();
      await expect(second.locator("#stop-chat")).toBeVisible({ timeout: 20_000 });

      // Tab 1 opens B from the rail; B's agent must never receive tab 1's prompt.
      const card = page.locator("#running-region .card .card-main").first();
      await expect(card).toBeVisible({ timeout: 20_000 });
      await card.click();
      await expect(page.locator("#stop-chat")).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(3000);
      const prompts = (await markerLines(ctx.markerPath)).filter(line => line.startsWith("prompt-start:"));
      expect(prompts).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await second.close();
    }
  } finally {
    await ctx.dispose();
  }
});
