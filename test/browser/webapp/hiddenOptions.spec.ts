// Hidden options in the web app: the agent editor renders advertised options as
// checkboxes plus free-text ids, saves them with the existing validation and
// summary count, and the open chat's options UI updates without reconnecting.

import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect, type Page } from "@playwright/test";
import { readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startServerWith, test, tempDir } from "./support/serverHarness";
import { openChat } from "./support/openChat";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu } from "./support/headerMenu";
import { composer } from "./support/composer";


const row = (page: Page, name: string) =>
  page.locator(`#configuration-agent-definitions li.configuration-row[data-agent-definition="${name}"]`);

test("the editor shows advertised options, saves hidden ids with free text, and updates the live chat", async ({ page }) => {
  const configDir = await tempDir("acp-hidden-config-");
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: SMOKE_AGENT_NAME,
      env: { SMOKE_MARKER: markerPath, SMOKE_OPTIONS: "1" },
    },
  }), "utf8");
  const project = await realpath(await tempDir("acp-hidden-project-"));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  try {
    await page.goto(server.url);
    await openChat(page, server.url, project, "smoke");
    await composer(page).fill("establish session");
    await composer(page).press("Enter");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 1." })).toHaveCount(1, { timeout: 20_000 });
    await expect(page.locator("#app [data-role='status-controls'] .model-picker[data-config-id='model']")).toHaveCount(1, { timeout: 20_000 });
    await expect(page.locator("#app [data-role='status-controls'] .model-picker[data-config-id='thought']")).toHaveCount(1);

    await clickHeaderMenu(page, "Agent definitions");
    await expect(page.locator("#configuration-panel")).toBeVisible();
    await row(page, "smoke").locator("[data-role='configuration-edit']").click();
    await expect(page.locator("#configuration-form")).toBeVisible();

    const checkboxes = page.locator("#configuration-hidden-options [data-role='configuration-hidden-option']");
    await expect(checkboxes).toHaveCount(2);
    await expect(page.locator("#configuration-hidden-options")).toContainText("Model (model)");
    await expect(page.locator("#configuration-hidden-options")).toContainText("Thought (thought)");
    const thoughtBox = page.locator("#configuration-hidden-options [data-option-id='thought']");
    await thoughtBox.check();

    // Existing validation refuses an oversized id before anything is written.
    await page.locator("#configuration-hidden-options-extra").fill("x".repeat(257));
    await page.locator("#configuration-save").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "refused");
    await expect(page.locator("#configuration-status")).toContainText("Hidden options");
    const unchanged = JSON.parse(await readFile(configPath, "utf8")) as Record<string, { hiddenOptions?: string[] }>;
    expect(unchanged.smoke.hiddenOptions).toBeUndefined();

    await page.locator("#configuration-hidden-options-extra").fill("busy_prompt, second_id\nthird_id");
    await page.locator("#configuration-save").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "saved");
    await expect(row(page, "smoke").locator(".configuration-summary")).toContainText("4 hidden option(s)");
    const stored = JSON.parse(await readFile(configPath, "utf8")) as Record<string, { hiddenOptions?: string[] }>;
    expect(stored.smoke.hiddenOptions).toEqual(["thought", "busy_prompt", "second_id", "third_id"]);

    // Reopening round-trips checked boxes and unknown ids.
    await row(page, "smoke").locator("[data-role='configuration-edit']").click();
    await expect(page.locator("#configuration-form")).toBeVisible();
    await expect(page.locator("#configuration-hidden-options [data-option-id='thought']")).toBeChecked();
    await expect(page.locator("#configuration-hidden-options [data-option-id='model']")).not.toBeChecked();
    await expect(page.locator("#configuration-hidden-options-extra")).toHaveValue("busy_prompt, second_id, third_id");
    await page.locator("#configuration-cancel").click();

    // The live chat updates in place: the hidden option disappears without a reconnect.
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#app [data-role='status-controls'] .model-picker[data-config-id='model']")).toHaveCount(1);
    await expect(page.locator("#app [data-role='status-controls'] .model-picker[data-config-id='thought']")).toHaveCount(0);
    await expect(page.locator("#stop-chat")).toBeVisible();
    await expect(async () => {
      const lines = (await readFile(markerPath, "utf8")).split("\n").filter(line => line.length > 0);
      expect(lines.filter(line => line === "session-new")).toHaveLength(1);
      expect(lines.filter(line => line === "initialize")).toHaveLength(1);
    }).toPass({ timeout: 10_000 });
  } finally {
    await server.dispose().catch(() => {});
    await rm(configDir, { recursive: true, force: true }).catch(() => {});
    await rm(project, { recursive: true, force: true }).catch(() => {});
  }
});
