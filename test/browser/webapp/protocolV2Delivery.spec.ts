// V9 (D6/D6a/D6b/D6c): ACP v2 prompt delivery in real Chromium. A prompt sent
// during a running turn keeps its queue row ("Sent, waiting for the agent",
// offering Cancel when the agent advertises held-prompt cancellation) and
// becomes the user bubble at insertion; Stop turns a held prompt into a
// failed-work row; Retry resends an uncertain row with its stored key and
// releases it only after the agent accepts the insertion.
// Real server, real v2 child agent (test/support/v2Agent.ts), no stubs.

import { expect, type Page } from "@playwright/test";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { v2Server as sharedV2Server } from "./support/v2AgentServer";
import { composerButton, composer, queueItems, userRows } from "./support/composer";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

const v2Server = () => sharedV2Server({ configPrefix: "acp-v9-config-", projectPrefix: "acp-v9-project-" });

async function type(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

test("a prompt sent during a running turn stays queued until settlement, then delivers in order", async ({ page }) => {
  const ctx = await v2Server();
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await type(page, "slow first");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "working on the first turn" })).toHaveCount(1);
    await type(page, "held second");
    // The queue waits for settlement: a plain waiting row, no handoff claim.
    const queued = queueItems(page).filter({ hasText: "held second" });
    await expect(queued).toHaveCount(1, { timeout: 5_000 });
    await expect(queued).not.toHaveAttribute("data-state", "sent");
    await expect(queued.locator(".queue-item-state")).toHaveCount(0);
    await expect(queued.locator(".queue-remove")).toHaveCount(1);
    await expect(queued.locator(".queue-remove")).toHaveAttribute("aria-label", "Remove queued message 1 of 1");
    await expect(userRows(page)).toHaveCount(1, { timeout: 5_000 });
    await expect(userRows(page).first()).toHaveText("slow first");
    // The first work idles; the queued prompt drains and delivers in order.
    await expect(userRows(page)).toHaveCount(2, { timeout: 10_000 });
    await expect(userRows(page).nth(0)).toHaveText("slow first");
    await expect(userRows(page).nth(1)).toHaveText("held second");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Answer to: held second" })).toHaveCount(1);
    await expect(queueItems(page)).toHaveCount(0);
    await expect(composerButton(page)).toHaveText(/Send/, { timeout: 10_000 });
  } finally {
    await ctx.dispose();
  }
});

test("removing a queued prompt during a running turn drops it without a failed-work row or a bubble", async ({ page }) => {
  const ctx = await v2Server();
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await type(page, "slow first");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "working on the first turn" })).toHaveCount(1);
    await type(page, "held second");
    const queued = queueItems(page).filter({ hasText: "held second" });
    await expect(queued).toHaveCount(1, { timeout: 5_000 });
    await queued.locator(".queue-remove").click();
    await expect(queueItems(page)).toHaveCount(0, { timeout: 5_000 });
    await expect(page.locator("#failed-work")).toBeHidden();
    await expect(userRows(page)).toHaveCount(1, { timeout: 10_000 });
    await expect(userRows(page).first()).toHaveText("slow first");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "first turn done" })).toHaveCount(1, { timeout: 10_000 });
    await expect(userRows(page)).toHaveCount(1);
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Answer to: held second" })).toHaveCount(0);
    await expect(composerButton(page)).toHaveText(/Send/, { timeout: 10_000 });
  } finally {
    await ctx.dispose();
  }
});

test("a held send-now offers per-row Cancel and becomes failed work", async ({ page }) => {
  const ctx = await v2Server();
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await type(page, "slow first");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "working on the first turn" })).toHaveCount(1);
    await composer(page).fill("held send now");
    await page.locator("[data-role='composer-send-now']").click();
    await expect(composer(page)).toHaveValue("");
    const held = queueItems(page).filter({ hasText: "held send now" });
    await expect(held).toHaveCount(1, { timeout: 5_000 });
    await expect(held).toHaveAttribute("data-state", "sent");
    await expect(held.locator(".queue-item-state")).toHaveText("Sent, waiting for the agent");
    const cancel = held.locator(".queue-remove");
    await expect(cancel).toHaveCount(1);
    await expect(cancel).toHaveAttribute("aria-label", /^Cancel sent message/);
    await cancel.click();
    await expect(queueItems(page).filter({ hasText: "held send now" })).toHaveCount(0, { timeout: 5_000 });
    const failed = page.locator("#failed-work .failed-work-row").first();
    await expect(page.locator("#failed-work")).toBeVisible({ timeout: 10_000 });
    await expect(failed.locator(".failed-work-preview")).toHaveText("held send now");
    await expect(failed.locator(".failed-work-outcome")).toHaveText("Not delivered");
    await failed.locator(".failed-work-detail").click();
    await expect(failed.locator(".failed-work-reason")).toHaveText("Reason: not sent: cancelled");
    await expect(userRows(page).filter({ hasText: "held send now" })).toHaveCount(0, { timeout: 2_000 });
  } finally {
    await ctx.dispose();
  }
});

test("Stop while a send-now is held cancels it into failed work", async ({ page }) => {
  const ctx = await v2Server();
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await type(page, "please stop");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Working until stopped..." })).toHaveCount(1);
    await composer(page).fill("held under stop");
    await page.locator("[data-role='composer-send-now']").click();
    await expect(composer(page)).toHaveValue("");
    const held = queueItems(page).filter({ hasText: "held under stop" });
    await expect(held).toHaveCount(1, { timeout: 5_000 });
    await expect(held).toHaveAttribute("data-state", "sent");
    await expect(held.locator(".queue-item-state")).toHaveText("Sent, waiting for the agent");
    await composerButton(page).click();
    await expect(composerButton(page)).toHaveText(/Send/, { timeout: 10_000 });
    await expect(queueItems(page).filter({ hasText: "held under stop" })).toHaveCount(0, { timeout: 5_000 });
    const failed = page.locator("#failed-work .failed-work-row").first();
    await expect(page.locator("#failed-work")).toBeVisible({ timeout: 10_000 });
    await expect(failed.locator(".failed-work-preview")).toHaveText("held under stop");
    await expect(failed.locator(".failed-work-outcome")).toHaveText("Not delivered");
  } finally {
    await ctx.dispose();
  }
});

test("an uncertain v2 row offers Retry, which resends with the stored key and releases it (V9)", async ({ page }) => {
  const ctx = await v2Server();
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    // The fake inserts, then answers with an unusable result: insertion is
    // unknown to the client and the connection stays v2/established.
    await type(page, "bad-response");
    const failed = page.locator("#failed-work .failed-work-row").first();
    await expect(page.locator("#failed-work")).toBeVisible({ timeout: 10_000 });
    await expect(failed.locator(".failed-work-outcome")).toHaveText("Delivery uncertain");
    await failed.locator(".failed-work-detail").click();
    await expect(failed.locator(".failed-work-reason")).toHaveText("Reason: May already have run");
    await expect(userRows(page)).toHaveCount(0, { timeout: 2_000 });
    const retry = failed.locator(".failed-work-retry");
    await expect(retry).toHaveCount(1);
    await expect(retry).toHaveText("Retry");
    await retry.click();
    // The agent recognizes the key, returns the original messageId and inserts
    // nothing; the row leaves only after that acceptance.
    await expect(page.locator("#failed-work .failed-work-row")).toHaveCount(0, { timeout: 10_000 });
    await expect(userRows(page)).toHaveCount(1);
    await expect(userRows(page).first()).toHaveText("bad-response");
    await expect(page.locator("#failed-work-status")).toHaveText("Sent the failed message again.");
    await expect(composerButton(page)).toHaveText(/Send/, { timeout: 10_000 });
  } finally {
    await ctx.dispose();
  }
});
