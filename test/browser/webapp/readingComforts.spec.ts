// Finding the way in a long chat, with a real agent: the list of your own
// messages, the line after a finished turn, and the list of keys.
import { expect } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { composer, send } from "./support/composer";
import { openHeaderMenu } from "./support/headerMenu";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

test("lists your messages, sums up a turn and shows the keys", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-reading-config-", projectPrefix: "acp-reading-project-", cleanup: true,
    agents: [{
      key: "v2", displayName: "v2", args: ["--no-warnings", join(process.cwd(), "test/support", "v2Agent.ts")], protocol: "v2" as const,
      env: { ACP_V2_AGENT_CHILD: "1" },
    }],
  });
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const ready = page.locator("[data-role=composer-btn][data-action=send]");
    await send(page, "please show diffs");
    const receipt = page.locator("#app [data-role=turn-receipt]");
    await expect(receipt).toHaveCount(1);
    await expect(receipt).toHaveText(/^(\d+ s, )?\d+ tool calls?$/);

    await expect(ready).toBeVisible();
    await send(page, `a long one\n${"line\n".repeat(80)}`);
    await expect(ready).toBeVisible();
    await expect(page.locator("#app [data-role='row-user']")).toHaveCount(2);
    await composer(page).focus();
    await page.keyboard.press("Alt+j");
    const list = page.locator("[data-role=own-prompts][role=region]");
    await expect(list.locator("[role=option]")).toHaveText([/a long one.*2 of 2/, /please show diffs.*1 of 2/]);
    await page.keyboard.type("diffs");
    await page.keyboard.press("Enter");
    await expect(list).toHaveCount(0);
    const first = page.locator("#app [data-role='row-user']").first();
    await expect(first).toBeInViewport();
    await expect(first).toBeFocused();

    // A text inside the folded diffs, with the real rows of a real agent.
    await page.keyboard.press("Alt+k");
    await page.keyboard.type("debug");
    await expect(page.locator("[data-role=find-count]")).toHaveText(/^1 of 1/);
    await expect(page.locator("#app [data-role='row-tool'].open").filter({ hasText: "debug" }).first()).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(page.locator(".find-bar")).toHaveCount(0);
    await first.focus();

    // `?` is a character in a text field and a key everywhere else.
    const keys = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await page.keyboard.press("?");
    await expect(keys).toContainText("Alt+J");
    await page.keyboard.press("Escape");
    await expect(keys).toHaveCount(0);
    await expect(first).toBeFocused();
    await composer(page).fill("");
    await composer(page).press("?");
    await expect(composer(page)).toHaveValue("?");
    await expect(keys).toHaveCount(0);

    await page.setViewportSize({ width: 600, height: 700 });
    await openHeaderMenu(page);
    await page.getByRole("menuitem", { name: "Keyboard shortcuts" }).click();
    await expect(keys).toBeVisible();
    await keys.getByRole("button", { name: "Close" }).click();
    await page.keyboard.press("Control+k");
    await page.keyboard.type("shortcuts");
    await page.keyboard.press("Enter");
    await expect(keys).toBeVisible();
  } finally { await ctx.dispose(); }
});
