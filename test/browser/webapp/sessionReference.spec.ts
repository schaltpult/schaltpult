// A tool call that names another session opens that conversation, and a plan
// shows the file it is kept in.
import { SUBAGENT_AGENT_NAME } from "../support/agents.js";
import { expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openChat } from "./support/openChat";
import { startServerWith, test, tempDir } from "./support/serverHarness";
import { typePrompt } from "./support/composer";
import { STANDARD } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: STANDARD });

const AGENT = join(process.cwd(), "test/browser/webapp/support/subagentSmokeAgent.ts");

test("a named session opens its conversation, and a plan names its file", async ({ page }) => {
  const configDir = await tempDir("acp-reference-");
  const configPath = join(configDir, "agents.json");
  const project = await tempDir("acp-reference-project-");
  await writeFile(configPath, JSON.stringify({ smoke: { command: process.execPath, args: [AGENT], displayName: SUBAGENT_AGENT_NAME } }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  try {
    await openChat(page, server.url, project);
    await typePrompt(page, "child:reference");

    await expect(page.locator(".plan-path")).toHaveText("docs/plans/ship-it.md", { timeout: 30_000 });
    await expect(page.locator(".plan-markdown")).toContainText("Ship it");
    const row = page.locator("[data-role='row-tool']", { hasText: "Ask the researcher" });

    const link = page.getByRole("button", { name: "Open conversation — Researcher" });
    if (!await link.isVisible()) await row.getByRole("button", { name: "Toggle tool output" }).click();
    await expect(page.getByText("Session elsewhere")).toBeVisible();
    await expect(page.locator(".session-link")).toHaveCount(1);
    if (process.env.SHOT !== undefined) await page.screenshot({ path: `${process.env.SHOT}-root.png` });
    await link.click();
    await expect(page.getByText("child stream one")).toBeVisible();
    if (process.env.SHOT !== undefined) await page.screenshot({ path: `${process.env.SHOT}-child.png` });
  } finally {
    await server.dispose();
  }
});
