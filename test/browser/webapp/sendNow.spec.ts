// queue-steer stage 2/3 (§4.1/§4.2/§6.2/§11.2): the Send now send-action
// button on a real Chromium page with the real server and v2 fake agent.
// While the turn is running, Send now sends the draft ahead of the queue as a
// handoff row; busySendMode: "sendNow" makes Enter send immediately and the
// button offer Queue.

import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";

const V2_AGENT = join(process.cwd(), "test/support/v2Agent.ts");

const v2Server = (settings?: Record<string, unknown>) => agentServer({
  configPrefix: "acp-send-now-config-",
  projectPrefix: "acp-send-now-project-",
  cleanup: true,
  ...(settings === undefined ? {} : { settings }),
  agents: [{
    key: "v2",
    displayName: "V2 Agent",
    args: ["--no-warnings", V2_AGENT],
    protocol: "v2",
    env: { ACP_V2_AGENT_CHILD: "1" },
  }],
});

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const sendNow = (page: Page) => page.locator("[data-role='composer-send-now']");
const queueItems = (page: Page) => page.locator("[data-role='queue-preview'] .queue-item");
const chip = (page: Page) => page.locator(".composer-pending-chip");

async function type(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

test("Send now while a turn runs sends the draft at once as a handoff row and leaves the chip unchanged", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await expect(sendNow(page)).toHaveCount(0, { timeout: 2_000 });
    await type(page, "slow first");
    await expect(page.locator("#app .row.md", { hasText: "working on the first turn" })).toHaveCount(1);

    await type(page, "queued one");
    await expect(queueItems(page).filter({ hasText: "queued one" })).toHaveCount(1, { timeout: 5_000 });
    await expect(chip(page)).toHaveText("1 queued");

    // Default queue: the send action offers Send now and sends the current draft.
    await expect(sendNow(page)).toBeVisible();
    await expect(sendNow(page)).toHaveText("Send now");
    await expect(sendNow(page)).toHaveAttribute("aria-label", "Send now");
    expect(await sendNow(page).getAttribute("aria-pressed")).toBeNull();
    await expect(sendNow(page)).not.toHaveAttribute("aria-disabled", "true");

    await composer(page).fill("send now one");
    await sendNow(page).click();
    await expect(composer(page)).toHaveValue("", { timeout: 5_000 });

    const handoff = queueItems(page).filter({ hasText: "send now one" });
    await expect(handoff).toHaveCount(1, { timeout: 5_000 });
    await expect(handoff).toHaveAttribute("data-state", "sent");
    await expect(handoff.locator(".queue-item-state")).toHaveText("Sent, waiting for the agent");
    await expect(chip(page)).toHaveText("1 queued", { timeout: 2_000 });
    await expect(queueItems(page)).toHaveCount(2);
    await expect(queueItems(page).nth(0)).toContainText("send now one");
    await expect(queueItems(page).nth(1)).toContainText("queued one");
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("with busySendMode sendNow, Enter sends immediately and the Queue action queues", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server({ busySendMode: "sendNow" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await type(page, "slow first");
    await expect(page.locator("#app .row.md", { hasText: "working on the first turn" })).toHaveCount(1);
    await expect(sendNow(page)).toBeVisible();
    await expect(sendNow(page)).toHaveText("Queue");
    await expect(sendNow(page)).toHaveAttribute("aria-label", "Add to queue");

    // Enter uses the sendNow default.
    await type(page, "enter send now");
    await expect(composer(page)).toHaveValue("", { timeout: 5_000 });
    const handoff = queueItems(page).filter({ hasText: "enter send now" });
    await expect(handoff).toHaveCount(1, { timeout: 5_000 });
    await expect(handoff).toHaveAttribute("data-state", "sent");
    await expect(handoff.locator(".queue-item-state")).toHaveText("Sent, waiting for the agent");
    await expect(chip(page)).toBeHidden({ timeout: 2_000 });

    // The Queue action sends the draft with the other mode.
    await expect(sendNow(page)).toHaveText("Queue");
    await composer(page).fill("queued by button");
    await sendNow(page).click();
    await expect(composer(page)).toHaveValue("", { timeout: 5_000 });
    const queuedRow = queueItems(page).filter({ hasText: "queued by button" });
    await expect(queuedRow).toHaveCount(1, { timeout: 5_000 });
    await expect(queuedRow).not.toHaveAttribute("data-state", "sent");
    await expect(chip(page)).toHaveText("1 queued", { timeout: 2_000 });
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
