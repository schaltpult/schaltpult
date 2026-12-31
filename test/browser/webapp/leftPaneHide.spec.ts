// Hiding the whole left pane: the chat takes its place, and showing the pane pushes the chat.
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SHORT } from "./support/timeouts";

test.describe.configure({ timeout: SHORT });

const scripted = () => agentServer({
  configPrefix: "acp-left-hide-config-", projectPrefix: "acp-left-hide-project-", cleanup: true,
  agents: [{
    key: "v2", displayName: "V2 Agent", protocol: "v2",
    args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")], env: { ACP_V2_AGENT_CHILD: "1" },
  }],
});

const show = (page: Page) => page.getByRole("button", { name: "Show Agents and chats" });
const close = (page: Page) => page.getByRole("button", { name: "Close Agents and chats" });
const pane = (page: Page) => page.locator("#shell-rail");

async function box(page: Page, selector: string): Promise<{ left: number; right: number }> {
  return page.locator(selector).evaluate(node => {
    const { left, right } = node.getBoundingClientRect();
    return { left, right };
  });
}

test("the ✕ hides the left pane, the chat takes its place, and a reload and a new tab keep it", async ({ page, context }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1024, height: 768 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await expect(show(page)).toBeHidden();
    // Another width than the default, to see that it comes back.
    await page.locator("#rail-resize").focus();
    await page.keyboard.press("Shift+ArrowRight");
    const shown = await box(page, "#shell-rail");
    const chat = await box(page, "#chat-region");
    expect(chat.left).toBeGreaterThanOrEqual(shown.right);

    await close(page).click();
    await expect(pane(page)).toBeHidden();
    await expect(show(page)).toBeFocused();
    await expect(page.locator("#rail-resize")).toBeHidden();
    expect((await box(page, "#chat-region")).left).toBe(0);

    await page.reload();
    await expect(page.locator("[data-role='composer-input']")).toBeVisible();
    await expect(pane(page)).toBeHidden();
    const second = await context.newPage();
    await second.setViewportSize({ width: 1024, height: 768 });
    await second.goto(ctx.server.url);
    await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(pane(second)).toBeHidden();
    await second.close();

    await show(page).click();
    await expect(pane(page)).toBeVisible();
    await expect(show(page)).toBeHidden();
    await expect(close(page)).toBeFocused();
    expect(await box(page, "#shell-rail")).toEqual(shown);
    expect((await box(page, "#chat-region")).left).toBe(chat.left);
  } finally {
    await ctx.dispose();
  }
});

test("Alt+L and the command palette do the same, the focus never stays in the hidden pane, and a right column still fits", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1024, height: 768 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await page.locator("#agents-heading .fold-toggle").focus();
    await page.keyboard.press("Alt+l");
    await expect(pane(page)).toBeHidden();
    await expect(show(page)).toBeFocused();

    const files = page.locator("#files-toggle");
    if (await files.getAttribute("aria-expanded") !== "true") await files.click();
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "column");
    const chat = await box(page, "#chat-region");
    const column = await box(page, "#files-region");
    expect(chat.left).toBe(0);
    expect(column.left).toBeGreaterThanOrEqual(chat.right);
    expect(column.right).toBe(1024);

    await page.keyboard.press("Control+k");
    await page.keyboard.type("Agents and chats");
    await page.keyboard.press("Enter");
    await expect(pane(page)).toBeVisible();
  } finally {
    await ctx.dispose();
  }
});

test("a phone keeps its tabs while the pane is hidden, and has no buttons for it", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1024, height: 768 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await close(page).click();
    await expect(pane(page)).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("#left-pane-show")).toBeHidden();
    await expect(page.locator("#shell-strip-nav")).toBeVisible();
    await page.locator("#strip-running").click();
    await expect(page.locator("#shell-drawer #running-region")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.locator("#strip-agents").click();
    await expect(page.locator("#shell-drawer #agents-region")).toBeVisible();
    await expect(page.locator("#left-pane-close")).toBeHidden();
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(pane(page)).toBeHidden();
  } finally {
    await ctx.dispose();
  }
});
