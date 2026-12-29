// Earlier messages, jumping, the Markdown file, pins and the notification
// switch in the web app, with a real agent.
import { expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { composer, send } from "./support/composer";
import { clickHeaderMenu } from "./support/headerMenu";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

test("the View menu searches earlier messages and saves the chat; keys jump; a card pins", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-comforts-config-", projectPrefix: "acp-comforts-project-", cleanup: true,
    agents: [{ key: "echo", displayName: "Echo", args: ["--no-warnings", join(process.cwd(), "test/support/echoAgent.ts")], protocol: "v2", env: { ECHO_AGENT_DELAY_MS: "1" } }],
  });
  try {
    await openChat(page, ctx.server.url, ctx.project, "echo");
    const timeline = page.locator("#app [data-role=timeline]");
    for (const text of ["deploy the website", `long ${"text ".repeat(900)}`, "write the tests"]) {
      await send(page, text);
      await expect(timeline.getByText(text.slice(0, 20).trim())).toHaveCount(2);
      await expect(page.locator("[data-role=composer-btn][data-action=send]")).toBeVisible();
    }

    // Alt+R, a filter, Enter: into the box at the cursor, not sent.
    await composer(page).fill("please ");
    await composer(page).press("Alt+r");
    const search = page.locator("[data-role=prompt-search]");
    await expect(search.locator("[role=option]")).toHaveCount(3);
    if (process.env.COMFORT_SHOT) await page.screenshot({ path: process.env.COMFORT_SHOT });
    await page.keyboard.type("website");
    await expect(search.locator("[role=option]")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(search).toBeHidden();
    await expect(composer(page)).toHaveValue("please deploy the website");
    await expect(timeline.locator("[data-role='row-user']")).toHaveCount(3);

    await page.keyboard.press("Alt+ArrowUp");
    await page.keyboard.press("Alt+ArrowUp");
    await page.keyboard.press("Alt+ArrowUp");
    await expect(timeline.locator("[data-role='row-user']").first()).toBeInViewport();
    await page.keyboard.press("Alt+ArrowDown");
    await expect(timeline.locator("[data-role='row-user']").first()).not.toBeInViewport();

    await page.locator("[aria-controls='chat-view-menu']").first().click();
    const download = page.waitForEvent("download");
    await page.locator("[data-role=save-markdown]").click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.md$/);
    const text = await readFile(await file.path(), "utf8");
    expect(text).toContain("## You\n\ndeploy the website\n\n## Echo\n");

    const card = page.locator("#running-region [data-role='running-card']").first();
    await card.hover();
    await card.locator("button[aria-haspopup='true']").first().click();
    await page.getByRole("menuitem", { name: "Pin conversation to the top" }).click();
    await expect(card.locator(".card-pinned")).toBeVisible();
    await card.hover();
    await card.locator("button[aria-haspopup='true']").first().click();
    await page.getByRole("menuitem", { name: "Unpin conversation" }).click();
    await expect(card.locator(".card-pinned")).toBeHidden();
  } finally { await ctx.dispose(); }
});

test("notifications are off until the user allows them", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-notify-config-", projectPrefix: "acp-notify-project-", cleanup: true,
    agents: [{ key: "echo", displayName: "Echo", args: ["--no-warnings", join(process.cwd(), "test/support/echoAgent.ts")], protocol: "v2" }],
  });
  try {
    // Headless browsers refuse the real one.
    await page.addInitScript(() => {
      const shown: string[] = [];
      class Fake {
        static permission = "default";
        static requestPermission(): Promise<string> { Fake.permission = "granted"; return Promise.resolve("granted"); }
        onclick = null;
        constructor(title: string, options: { body: string }) { shown.push(`${title}: ${options.body}`); }
        close(): void {}
      }
      Object.assign(window, { Notification: Fake, shownNotifications: shown });
    });
    await openChat(page, ctx.server.url, ctx.project, "echo");
    await clickHeaderMenu(page, "Settings");
    const box = page.locator("#notifications-enabled");
    await expect(box).not.toBeChecked();
    await box.check();
    await expect(box).toBeChecked();
    if (process.env.NOTIFY_SHOT) { await box.scrollIntoViewIfNeeded(); await page.screenshot({ path: process.env.NOTIFY_SHOT }); }
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.notifications"))).toBe("on");
    const shown = (): Promise<string[]> => page.evaluate(() => (window as unknown as { shownNotifications: string[] }).shownNotifications);
    await page.keyboard.press("Escape");
    await page.evaluate(() => { document.hasFocus = () => false; });
    await send(page, "hello");
    await expect.poll(shown).toEqual([expect.stringMatching(/: The agent finished$/)]);
    await clickHeaderMenu(page, "Settings");
    await box.uncheck();
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.notifications"))).toBeNull();
  } finally { await ctx.dispose(); }
});
