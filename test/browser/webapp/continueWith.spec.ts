// "Continue with another agent" in the web app against the real server:
// View menu, warning, consent, draft in the new chat, nothing sent, source
// chat and draft unchanged; declining returns to the source; phone layout.

import { expect } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { composer, send } from "./support/composer";
import { openChat, presentRoot, cards } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SHORT } from "./support/timeouts";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

test.describe.configure({ timeout: SHORT });

const ECHO = join(process.cwd(), "test/support/echoAgent.ts");

const continueServer = () => agentServer({
  configPrefix: "acp-continue-",
  projectPrefix: "acp-continue-project-",
  cleanup: true,
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [
    { key: "echo", displayName: "Echo", args: ["--no-warnings", ECHO], protocol: "v2", env: { ECHO_AGENT_DELAY_MS: "1" } },
    { key: "smoke", displayName: "Smoke", args: [SMOKE_AGENT] },
  ],
});

type Ctx = Awaited<ReturnType<typeof continueServer>>;

const panel = (page: import("@playwright/test").Page) => page.locator("[data-role='continue-with-panel']");

async function openContinue(page: import("@playwright/test").Page, phone = false): Promise<void> {
  if (phone) {
    await page.locator("#chat-head-more").click();
    await page.locator("#chat-head-menu").getByRole("menuitem", { name: "View options", exact: true }).click();
  } else {
    await page.locator("[aria-controls='chat-view-menu']").first().click();
  }
  const menu = page.locator("#chat-view-menu");
  await expect(menu).toBeVisible();
  await menu.locator("[data-role='continue-with']").click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).locator("[data-role='continue-agent'] option")).toHaveCount(1);
}

test("Continue with puts the conversation in the new chat's message box and sends nothing", async ({ page }) => {
  const ctx: Ctx = await continueServer();
  try {
    await openChat(page, ctx.server.url, ctx.project, "echo");
    await expect(page.locator("#chat-region-title")).toHaveText("Chat 1");
    const timeline = page.locator("#app [data-role=timeline]");
    await send(page, "hello source");
    await expect(timeline.locator("[data-role='row-md']", { hasText: "hello source" }).last()).toBeVisible();
    await composer(page).fill("source draft stays");

    await openContinue(page);
    const p = panel(page);
    await p.locator("[data-role='continue-agent']").selectOption("smoke");
    await expect(p.locator("[data-role='continue-warning']")).toHaveText("Sending this text gives this conversation to Smoke and its provider.");
    await p.locator("[data-role='continue-with-submit']").click();

    const consent = page.locator("#app .consent .btn-primary");
    await expect(consent).toBeVisible({ timeout: 20_000 });
    await consent.click();

    await expect(page.locator("#chat-region-title")).toHaveText("Chat 2", { timeout: 20_000 });
    await expect(composer(page)).toHaveValue(/# Chat 1\n\n## You\n\nhello source/);
    await expect(page.locator("#app [data-role='row-user']"), "nothing was sent in the new chat").toHaveCount(0);
    expect((await ctx.markerLines()).filter(line => line.startsWith("prompt-start:"))).toEqual([]);

    await presentRoot(page, 0);
    await expect(page.locator("#chat-region-title")).toHaveText("Chat 1");
    await expect(composer(page)).toHaveValue("source draft stays");
    await expect(page.locator("#app [data-role='row-user']")).toHaveCount(1);
    await expect(page.locator("#app [data-role='row-user']")).toContainText("hello source");
    expect((await ctx.markerLines()).filter(line => line.startsWith("prompt-start:"))).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("declining consent returns to the source chat with its draft and no new chat", async ({ page }) => {
  const ctx: Ctx = await continueServer();
  try {
    await openChat(page, ctx.server.url, ctx.project, "echo");
    await expect(page.locator("#chat-region-title")).toHaveText("Chat 1");
    const timeline = page.locator("#app [data-role=timeline]");
    await send(page, "hello decline");
    await expect(timeline.locator("[data-role='row-md']", { hasText: "hello decline" }).last()).toBeVisible();
    await composer(page).fill("kept source draft");

    await openContinue(page);
    await panel(page).locator("[data-role='continue-agent']").selectOption("smoke");
    await panel(page).locator("[data-role='continue-with-submit']").click();
    const decline = page.locator("#app .consent .btn-secondary");
    await expect(decline).toBeVisible({ timeout: 20_000 });
    await decline.click();

    await expect(page.locator("#chat-region-title")).toHaveText("Chat 1");
    await expect(cards(page)).toHaveCount(1);
    await expect(composer(page)).toHaveValue("kept source draft");
    expect((await ctx.markerLines()).filter(line => line.startsWith("prompt-start:"))).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("at phone width the Continue with panel fits and its buttons can be reached", async ({ page }) => {
  const ctx: Ctx = await continueServer();
  try {
    await page.setViewportSize({ width: 390, height: 800 });
    await openChat(page, ctx.server.url, ctx.project, "echo");
    const timeline = page.locator("#app [data-role=timeline]");
    await send(page, "phone source");
    await expect(timeline.locator("[data-role='row-md']", { hasText: "phone source" }).last()).toBeVisible();

    await openContinue(page, true);
    const p = panel(page);
    const panelBox = await p.boundingBox();
    expect(panelBox).not.toBeNull();
    expect(panelBox!.x).toBeGreaterThanOrEqual(-0.5);
    expect(panelBox!.width).toBeLessThanOrEqual(390.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

    const submit = p.locator("[data-role='continue-with-submit']");
    const cancel = p.locator("[data-role='continue-with-cancel']");
    await submit.scrollIntoViewIfNeeded();
    const submitBox = await submit.boundingBox();
    expect(submitBox).not.toBeNull();
    expect(submitBox!.x).toBeGreaterThanOrEqual(-0.5);
    expect(submitBox!.x + submitBox!.width).toBeLessThanOrEqual(390.5);
    expect(submitBox!.y).toBeGreaterThanOrEqual(-0.5);
    expect(submitBox!.y + submitBox!.height).toBeLessThanOrEqual(800.5);
    await cancel.scrollIntoViewIfNeeded();
    const cancelBox = await cancel.boundingBox();
    expect(cancelBox).not.toBeNull();
    expect(cancelBox!.x + cancelBox!.width).toBeLessThanOrEqual(390.5);
    expect(cancelBox!.y + cancelBox!.height).toBeLessThanOrEqual(800.5);
    await cancel.click();
    await expect(p).toBeHidden();
  } finally { await ctx.dispose(); }
});
