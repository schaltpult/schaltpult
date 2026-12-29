// An edit of agents.json by hand reaches an open page, and a broken file says so.
import { SUBAGENT_AGENT_NAME } from "../support/agents.js";
import { expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openChat } from "./support/openChat";
import { startServerWith, test, tempDir } from "./support/serverHarness";
import { STANDARD } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: STANDARD });

const AGENT = join(process.cwd(), "test/browser/webapp/support/subagentSmokeAgent.ts");

test("an agent added by hand appears without a restart, and a broken file is reported", async ({ page }) => {
  const configPath = join(await tempDir("acp-config-edit-"), "agents.json");
  const smoke = { command: process.execPath, args: [AGENT], displayName: SUBAGENT_AGENT_NAME };
  await writeFile(configPath, JSON.stringify({ smoke }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  try {
    await openChat(page, server.url, await tempDir("acp-config-edit-project-"));
    const added = page.getByText("Added By Hand", { exact: true }).first();
    await expect(added).toHaveCount(0);
    const both = JSON.stringify({ smoke, extra: { ...smoke, displayName: "Added By Hand" } });
    await writeFile(configPath, both);
    await expect(added).toBeVisible({ timeout: 10_000 });

    const problem = page.locator("[data-role='mbar-text']", { hasText: "agents.json has an error." }).first();
    await writeFile(configPath, both.slice(0, -5));
    await expect(problem).toBeVisible({ timeout: 10_000 });
    if (process.env.SHOT !== undefined) await page.screenshot({ path: process.env.SHOT });
    await expect(added).toBeVisible();
    await writeFile(configPath, both);
    await expect(problem).toBeHidden({ timeout: 10_000 });
  } finally {
    await server.dispose();
  }
});
