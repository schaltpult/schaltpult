// Ways out of the open launcher: the conversation behind it, and a first
// message that is too long, which must not be lost.
import { expect } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { openLauncher, openProject, startAgent } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";

test("the launcher keeps a first message that is too long, and closes for the conversation behind it", async ({ page }) => {
  test.setTimeout(120_000);
  const configPath = join(await mkdtemp(join(tmpdir(), "acp-launcher-")), "agents.json");
  await writeFile(configPath, JSON.stringify({ smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke Agent" } }));
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  try {
    await openProject(page, server.url, project);
    await startAgent(page);
    await openLauncher(page);
    const launcher = page.locator('[data-role="launcher"]');
    const message = page.locator("#launcher-first-message");
    const text = "x".repeat(100_001);
    await message.fill(text);
    await page.locator("#launcher-start").click();
    await expect(launcher).toContainText("This message is too long");
    expect((await message.inputValue()).length).toBe(text.length);
    await page.locator("#running-region .card .card-main").first().click();
    await expect(launcher).toBeHidden();
    await expect(page.locator("[data-role='composer-input']")).toBeVisible();
  } finally {
    await server.dispose();
  }
});
