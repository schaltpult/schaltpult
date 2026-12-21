// queue-steer §5.5 / §11.17: a user Stop pauses the queued FIFO on real
// Chromium; a message sent while paused joins the back; Send queued drains in
// order and Discard clears everything and ends the pause.

import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";

const V2_AGENT = join(process.cwd(), "test/support/v2Agent.ts");

const v2Server = () => agentServer({
  configPrefix: "acp-pause-config-",
  projectPrefix: "acp-pause-project-",
  cleanup: true,
  agents: [{
    key: "v2",
    displayName: "V2 Agent",
    args: ["--no-warnings", V2_AGENT],
    protocol: "v2",
    env: { ACP_V2_AGENT_CHILD: "1" },
  }],
});

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const action = (page: Page) => page.locator("[data-role='composer-btn']");
const strip = (page: Page) => page.locator("[data-role='queue-preview']");
const queueTexts = (page: Page) => strip(page).locator(".queue-text");
const userRows = (page: Page) => page.locator("#app .row.user");

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function pausedWithTwoQueued(page: Page): Promise<void> {
  await send(page, "please stop");
  await expect(page.locator("#app .row.md", { hasText: "Working until stopped..." })).toHaveCount(1);
  await send(page, "q a");
  await send(page, "q b");
  await expect(queueTexts(page)).toHaveText(["q a", "q b"]);
  await expect(action(page)).toHaveText(/Stop/);
  await action(page).click();
  await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
  await expect(strip(page).locator(".queue-preview-title")).toHaveText("Queued · paused");
  await expect(strip(page).locator(".queue-resume")).toHaveText("Send queued");
  await expect(strip(page).locator(".queue-discard")).toHaveText("Discard");
  await expect(strip(page).locator(".queue-clear")).toHaveCount(0);
}

test("Stop pauses the queue; a new message joins the back and Send queued drains in FIFO order (§11.17)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await pausedWithTwoQueued(page);
    await expect(page.locator("#failed-work")).toBeHidden();

    // A message sent while paused joins the back of the paused FIFO.
    await send(page, "q c");
    await expect(queueTexts(page)).toHaveText(["q a", "q b", "q c"]);
    await expect(page.locator(".composer-pending-chip")).toHaveText("3 queued");
    await expect(strip(page).locator(".queue-preview-title")).toHaveText("Queued · paused");
    await page.waitForTimeout(400);
    await expect(userRows(page)).toHaveCount(1, { timeout: 1_000 });
    await expect(queueTexts(page)).toHaveText(["q a", "q b", "q c"]);

    await strip(page).locator(".queue-resume").click();
    await expect(userRows(page)).toHaveCount(4, { timeout: 20_000 });
    expect(await userRows(page).allTextContents()).toEqual(["please stop", "q a", "q b", "q c"]);
    await expect(strip(page).locator(".queue-item")).toHaveCount(0);
    await expect(page.locator(".composer-pending-chip")).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("Discard clears all paused rows including one added while paused and ends the pause (§11.17)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await pausedWithTwoQueued(page);
    await send(page, "q c");
    await expect(queueTexts(page)).toHaveText(["q a", "q b", "q c"]);
    await expect(page.locator(".composer-pending-chip")).toHaveText("3 queued");

    await strip(page).locator(".queue-discard").click();
    await expect(strip(page).locator(".queue-item")).toHaveCount(0, { timeout: 5_000 });
    await expect(strip(page)).toBeHidden();
    await expect(page.locator(".composer-pending-chip")).toBeHidden();
    await expect(userRows(page)).toHaveCount(1, { timeout: 2_000 });

    // The pause ended: a later idle send goes out normally.
    await send(page, "after discard");
    await expect(userRows(page)).toHaveCount(2, { timeout: 10_000 });
    expect(await userRows(page).allTextContents()).toEqual(["please stop", "after discard"]);
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
