// "Review changes" in the web app, from its View menu, with a real v2 agent.
import { expect } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { send } from "./support/composer";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

test("the View menu opens the changes of the chat, and Escape returns to it", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-review-config-", projectPrefix: "acp-review-project-", cleanup: true,
    agents: [{ key: "v2", displayName: "V2 Agent", args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")], protocol: "v2", env: { ACP_V2_AGENT_CHILD: "1" } }],
  });
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please show diffs");
    await expect(page.locator("#app [data-role='row-tool']", { hasText: "+1" }).first()).toBeVisible();
    const toggle = page.locator("[aria-controls='chat-view-menu']").first();
    await toggle.click();
    await page.locator("[data-role=review-changes]").click();
    const panel = page.locator("[data-role=review-panel]");
    await expect(panel.locator(".review-file")).toHaveCount(3);
    await expect(panel.locator("[data-role=review-summary]")).toHaveText("3 files +1 -1");
    await expect(panel.locator("[data-role=review-back]")).toBeFocused();
    if (process.env.REVIEW_SHOT) await page.screenshot({ path: process.env.REVIEW_SHOT });
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  } finally { await ctx.dispose(); }
});
