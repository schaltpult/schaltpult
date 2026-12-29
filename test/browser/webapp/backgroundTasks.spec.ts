// The background task list in real Chromium against the scripted v2 agent.
import { expect } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { send } from "./support/composer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

test("background tasks are listed, warned about on close, and stopped one by one", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-bg-config-", projectPrefix: "acp-bg-project-", cleanup: true,
    agents: [{
      key: "v2", displayName: "V2 Agent", protocol: "v2",
      args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")], env: { ACP_V2_AGENT_CHILD: "1" },
    }],
  });
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please background-list");
    const indicator = page.locator("#app [data-role='status-background']");
    await expect(indicator).toHaveText("2 background tasks", { timeout: 15_000 });
    await expect(page.locator("#running-region .card-background")).toHaveText("2 background tasks");

    // Closing an otherwise idle chat asks first.
    await page.locator("#stop-chat").click();
    const decision = page.locator("#stop-decision");
    await expect(decision).toContainText("2 background tasks are still running");
    await decision.locator("[data-role='stop-keep']").click();

    await indicator.click();
    const list = page.locator("[data-role='background-list']");
    await expect(list.locator(".background-item")).toHaveCount(2);
    await expect(list.locator(".background-item").nth(0)).toContainText("npm run dev");
    await expect(list.locator(".background-item").nth(1)).toContainText("Waiting");
    const box = (await list.boundingBox())!;
    const view = page.viewportSize()!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(view.width);
    expect(box.y + box.height).toBeLessThanOrEqual(view.height);

    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(indicator).toBeFocused();
    await indicator.click();

    // A row leads to its terminal, unfolded; a second visit keeps it open.
    await list.locator(".background-item-main").first().click();
    await expect(list).toHaveCount(0);
    await expect(indicator).toBeFocused();
    const terminal = page.locator("#app [data-role='row-tool'] .tool-terminal", { hasText: "npm run dev" });
    await expect(terminal).toBeVisible();
    await expect(terminal).toBeInViewport();
    await indicator.click();
    await list.locator(".background-item-main").first().click();
    await expect(terminal).toBeVisible();

    await indicator.click();
    await list.getByRole("button", { name: "Stop npm run dev" }).click();
    await expect(indicator).toHaveText("1 background task");
    await expect(list.locator(".background-item")).toHaveCount(1);
    await list.getByRole("button", { name: "Stop Watch deploy logs" }).click();
    await expect(indicator).toHaveCount(0);
    await expect(list).toHaveCount(0);
    await expect(page.locator("#running-region .card-background")).toBeHidden();
  } finally {
    await ctx.dispose();
  }
});
