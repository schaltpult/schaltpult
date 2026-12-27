// "Send later" in the browser: the time form, the scheduled row with its
// actions, both themes' layout at 600 px, and the host sending it when due.

import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";

const server = () => agentServer({
  configPrefix: "acp-later-config-",
  projectPrefix: "acp-later-project-",
  cleanup: true,
  agents: [{
    key: "v2", displayName: "V2 Agent", args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")],
    protocol: "v2", env: { ACP_V2_AGENT_CHILD: "1" },
  }],
});

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const row = (page: Page) => page.locator("[data-role='queue-preview'] .queue-item[data-state='scheduled']");
const userRows = (page: Page) => page.locator("#app .row.user");

test("a message is scheduled, edited and sent now, by keyboard and at 600 px", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await server();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await page.setViewportSize({ width: 600, height: 800 });
    await composer(page).fill("write the summary");
    const later = page.getByRole("button", { name: "Send later", exact: true }).first();
    await later.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("When to send")).toBeFocused();
    await expect(page.locator("[data-role='send-later-form']")).toContainText("Schaltpult must keep running");
    await page.getByLabel("How many").fill("2");
    await page.getByLabel("Minutes or hours").selectOption("hours");
    await page.keyboard.press("Tab");
    await page.locator("[data-role='send-later-confirm']").press("Enter");

    await expect(row(page)).toContainText(/Sends (today|tomorrow) at \d\d:\d\d/);
    await expect(composer(page)).toHaveValue("");
    await expect(page.locator(".composer-pending-chip")).toBeHidden();
    // Everything fits, and the actions are visible without hovering.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const name of [/^Send now/, /^Edit/, /^Remove scheduled/]) await expect(row(page).getByRole("button", { name })).toBeVisible();

    await row(page).getByRole("button", { name: /^Edit/ }).click();
    await expect(page.getByLabel("Message text")).toBeFocused();
    await page.getByLabel("Message text").fill("write the long summary");
    await page.locator("[data-role='send-later-confirm']").click();
    await expect(row(page)).toContainText("write the long summary");
    await expect(userRows(page)).toHaveCount(0);

    await row(page).getByRole("button", { name: /^Send now/ }).click();
    await expect(userRows(page)).toHaveText(["write the long summary"]);
    await expect(row(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("after a usage limit the chat goes on later, or now, at 600 px", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await server();
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await page.setViewportSize({ width: 600, height: 800 });
    await composer(page).fill("usage-limit please");
    await composer(page).press("Enter");
    const offer = page.locator("[data-role='usage-limit']");
    await expect(offer).toContainText(/Usage limit reached\. It resets (today|tomorrow) at \d\d:\d\d\./);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(offer.getByRole("button", { name: "Dismiss" })).toBeVisible();
    await offer.getByRole("button", { name: /^Continue (today|tomorrow) at/ }).click();
    await expect(offer).toHaveCount(0);
    await expect(row(page)).toContainText("Continue where you left off.");
    await expect(userRows(page)).toHaveCount(1);
    await row(page).getByRole("button", { name: /^Send now/ }).click();
    await expect(userRows(page)).toHaveText(["usage-limit please", "Continue where you left off."]);

    await composer(page).fill("usage-limit-unknown please");
    await composer(page).press("Enter");
    await offer.getByRole("button", { name: "Continue later…" }).click();
    await expect(page.getByLabel("When to send")).toBeFocused();
    await page.locator("[data-role='send-later-confirm']").click();
    await expect(row(page)).toContainText(/Sends (today|tomorrow) at/);
  } finally {
    await ctx.dispose();
  }
});
