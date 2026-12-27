// "This chat" beside the conversation, in one column with Files.
import { expect } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { send } from "./support/composer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";

const scripted = () => agentServer({
  configPrefix: "acp-side-config-", projectPrefix: "acp-side-project-", cleanup: true,
  agents: [{
    key: "v2", displayName: "V2 Agent", protocol: "v2",
    args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")], env: { ACP_V2_AGENT_CHILD: "1" },
  }],
});

test("the right column shows the plan and running work, and stays open in this browser", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await scripted();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const sidebar = page.locator("#chat-sidebar");
    await expect(sidebar).toBeHidden();
    await page.keyboard.press("Alt+i");
    await expect(sidebar).toBeVisible();
    await expect(page.locator("#chat-sidebar-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(sidebar).toContainText("The agent has reported no context use");

    await send(page, "please plans");
    await expect(sidebar.locator("[data-section='plan']")).toContainText("Notes");
    await send(page, "please background-list");
    const running = sidebar.locator("[data-section='running']");
    await expect(running.locator("li")).toHaveCount(2);

    // A click leads to the row, unfolded.
    await running.getByRole("button", { name: /^npm run dev/ }).click();
    const terminal = page.locator("#app .row.tool .tool-terminal", { hasText: "npm run dev" });
    await expect(terminal).toBeInViewport();
    await running.getByRole("button", { name: "Stop npm run dev" }).click();
    await expect(running.locator("li")).toHaveCount(1);

    // The two tabs share the column.
    await page.locator("#right-tab-files").click();
    await expect(sidebar).toBeHidden();
    await expect(page.locator("#files-tree")).toBeVisible();
    await expect(page.locator("#files-tree-state")).toHaveAttribute("data-outcome", "empty"); // the folder was asked for
    await expect(page.locator("#right-tab-files")).toBeFocused();
    await expect(page.locator("#files-toggle")).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("ArrowLeft");
    await expect(sidebar).toBeVisible();
    await expect(page.locator("#files-tree")).toBeHidden();

    await page.reload();
    await expect(running.locator("li")).toHaveCount(1);
    await page.keyboard.press("Alt+i");
    await expect(sidebar).toBeHidden();
    await page.reload();
    await expect(page.locator("#app [data-role='composer-input']")).toBeVisible();
    await expect(sidebar).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("in a narrow window it is a drawer, and a subagent opens from it", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await scripted();
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await send(page, "subagents-hold");
    await expect(page.locator("#running-region .child-row")).toHaveCount(1);
    await page.setViewportSize({ width: 420, height: 800 });
    const sidebar = page.locator("#chat-sidebar");
    await expect(sidebar).toBeHidden();
    await page.locator("#chat-head-more").click();
    await page.getByRole("menuitem", { name: "This chat" }).click();
    await expect(page.locator("#shell-drawer-title")).toHaveText("This chat");
    await sidebar.getByRole("button", { name: /^Researcher/ }).click();
    await expect(sidebar).toBeHidden();
    await expect(page.locator("#app .child-designation")).toContainText("Researcher");
    await page.keyboard.press("Alt+i");
    await expect(sidebar.locator(".chat-sidebar-title")).toContainText("Researcher");
    await page.keyboard.press("Alt+i");
    await expect(sidebar).toBeHidden();
  } finally {
    await ctx.dispose();
  }
});

test("what waits to be sent stands in the sidebar instead of above the message box", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await scripted();
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await send(page, "cancel-inserted");
    await expect(page.locator("#app")).toContainText("Working until stopped");
    const queue = async (text: string) => { await page.locator("#app [data-role='composer-input']").fill(text); await page.keyboard.press("Enter"); };
    await queue("later");
    await queue("and this");
    const strip = page.locator("#app [data-role='queue-preview']");
    const queued = page.locator("#chat-sidebar [data-section='queue']");
    await expect(strip).toContainText("later");
    await page.keyboard.press("Alt+i");
    await expect(queued).toContainText("later");
    await expect(queued).toContainText("2 queued");
    await expect(strip).toBeHidden();
    await page.keyboard.press("Alt+i");
    await expect(strip).toBeVisible();
    await page.keyboard.press("Alt+i");
    await queued.getByRole("button", { name: "Remove: later" }).click();
    await expect(queued.locator("li")).toHaveCount(1);
    await expect(queued).toContainText("and this");
    await expect(queued.locator("button:focus, button:focus-visible")).toHaveCount(1);
    await queued.getByRole("button", { name: /^Clear all/ }).click();
    await expect(queued).toHaveCount(0);
    await expect(strip).toBeHidden();
  } finally {
    await ctx.dispose();
  }
});
