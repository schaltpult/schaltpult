// Ways out of the open launcher: the conversation behind it, and a first
// message that is too long, which must not be lost.
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect } from "@playwright/test";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { openLauncher, openProject, startAgent } from "./support/openChat";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { MEDIUM } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: MEDIUM });

test("the launcher keeps a first message that is too long, and closes for the conversation behind it", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-launcher-",
    projectPrefix: "acp-project-",
    agents: [{ key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT] }],
  });
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await startAgent(page);
    await openLauncher(page);
    const launcher = page.locator('[data-role="launcher"]');
    const message = page.locator("#launcher-first-message");
    const text = "x".repeat(100_001);
    await message.fill(text);
    await page.locator("#launcher-start").click();
    await expect(launcher).toContainText("This message is too long");
    expect((await message.inputValue()).length).toBe(text.length);
    await page.locator("#running-region [data-role='running-card'] [data-role='card-main']").first().click();
    await expect(launcher).toBeHidden();
    await expect(page.locator("[data-role='composer-input']")).toBeVisible();
  } finally {
    await ctx.dispose();
  }
});
