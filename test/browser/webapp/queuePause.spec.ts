// queue-steer §5.5 / §11.17: a user Stop pauses the queued FIFO on real
// Chromium; a message sent while paused joins the back; Send queued drains in
// order and Discard clears everything and ends the pause.

import { expect, type Page } from "@playwright/test";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { v2Server as sharedV2Server } from "./support/v2AgentServer";
import { composerButton, composer, typePrompt, userRows } from "./support/composer";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

const v2Server = () => sharedV2Server({ configPrefix: "acp-pause-config-", projectPrefix: "acp-pause-project-" });
const strip = (page: Page) => page.locator("[data-role='queue-preview']");
const queueTexts = (page: Page) => strip(page).locator(".queue-text");

async function pausedWithTwoQueued(page: Page): Promise<void> {
  await typePrompt(page, "please stop");
  await expect(page.locator("#app [data-role='row-md']", { hasText: "Working until stopped..." })).toHaveCount(1);
  await typePrompt(page, "q a");
  await typePrompt(page, "q b");
  await expect(queueTexts(page)).toHaveText(["q a", "q b"]);
  await expect(composerButton(page)).toHaveText(/Stop/);
  await composerButton(page).click();
  await expect(composerButton(page)).toHaveText(/Send/, { timeout: 10_000 });
  await expect(strip(page).locator(".queue-preview-title")).toHaveText("Queued · paused");
  await expect(strip(page).locator(".queue-resume")).toHaveText("Send queued");
  await expect(strip(page).locator(".queue-discard")).toHaveText("Discard");
  await expect(strip(page).locator(".queue-clear")).toHaveCount(0);
}

test("Stop pauses the queue; a new message joins the back and Send queued drains in FIFO order (§11.17)", async ({ page }) => {
  const ctx = await v2Server();
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await pausedWithTwoQueued(page);
    await expect(page.locator("#failed-work")).toBeHidden();

    // A message sent while paused joins the back of the paused FIFO.
    await typePrompt(page, "q c");
    await expect(queueTexts(page)).toHaveText(["q a", "q b", "q c"]);
    await expect(page.locator(".composer-pending-chip")).toHaveText("3 queued");
    await expect(strip(page).locator(".queue-preview-title")).toHaveText("Queued · paused");
    // The queued row is in the paused queue (above); no user row may appear for it.
    await expect(userRows(page)).toHaveCount(1);
    await expect(queueTexts(page)).toHaveText(["q a", "q b", "q c"]);

    await strip(page).locator(".queue-resume").click();
    await expect(userRows(page)).toHaveCount(4, { timeout: 20_000 });
    expect(await userRows(page).allTextContents()).toEqual(["please stop", "q a", "q b", "q c"]);
    await expect(strip(page).locator(".queue-item")).toHaveCount(0);
    await expect(page.locator(".composer-pending-chip")).toBeHidden();
  } finally {
    await ctx.dispose();
  }
});

test("Discard clears all paused rows including one added while paused and ends the pause (§11.17)", async ({ page }) => {
  const ctx = await v2Server();
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await pausedWithTwoQueued(page);
    await typePrompt(page, "q c");
    await expect(queueTexts(page)).toHaveText(["q a", "q b", "q c"]);
    await expect(page.locator(".composer-pending-chip")).toHaveText("3 queued");

    await strip(page).locator(".queue-discard").click();
    await expect(strip(page).locator(".queue-item")).toHaveCount(0, { timeout: 5_000 });
    await expect(strip(page)).toBeHidden();
    await expect(page.locator(".composer-pending-chip")).toBeHidden();
    await expect(userRows(page)).toHaveCount(1, { timeout: 2_000 });

    // The pause ended: a later idle send goes out normally.
    await typePrompt(page, "after discard");
    await expect(userRows(page)).toHaveCount(2, { timeout: 10_000 });
    expect(await userRows(page).allTextContents()).toEqual(["please stop", "after discard"]);
  } finally {
    await ctx.dispose();
  }
});
