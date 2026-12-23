// 40-14-01 RED→GREEN tracer: browser stop → truthful retirement → explicit
// private retained-work recovery. Real HTTP/WS/Chromium against the real
// server and the installed smoke agent. The stop decision is conversation
// scoped, shows consequences (never draft contents), and the surviving tab
// never receives another tab's retained text. Recovery/discard never sends,
// restarts or transfers work.
import { expect } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat as openChatShared, openProject, launchSmokeRoot } from "./support/openChat";
import { sentFrames } from "./support/frames";
import { test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


const smokeServer = () => agentServer({
  configPrefix: "acp-stop-",
  projectPrefix: "acp-project-",
  cleanup: false,
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [{ key: "smoke", displayName: "Smoke Agent", args: [SMOKE_AGENT] }],
});

const composer = (page: import("@playwright/test").Page) => page.locator("textarea[data-role='composer-input']");

async function openChat(page: import("@playwright/test").Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project);
}

async function joinExisting(page: import("@playwright/test").Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await page.goto(new URL(ctx.server.url).origin);
  await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
  await openProject(page, page.url(), ctx.project);
  // Selecting an existing project re-presents the live chat — the shared
  // renderer replaces the welcome surface.
  await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
  await expect(page.locator("#stop-chat")).toBeVisible();
}

test("stop preserves each tab's own unsent text behind an explicit stopped-work surface", async ({ page, context }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  context.on("page", tab => tab.on("pageerror", error => errors.push(error.message)));
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    const other = await context.newPage();
    await joinExisting(other, ctx);

    await composer(page).fill("private draft A ✓");
    await composer(other).fill("draft B only");

    // A scoped decision — consequence presence, never draft contents.
    await page.locator("#stop-chat").click();
    const decision = page.locator("#stop-decision");
    await expect(decision).toBeVisible();
    const decisionText = await decision.textContent();
    expect(decisionText).toContain("unsent text");
    expect(decisionText).not.toContain("private draft A");
    expect(decisionText).not.toContain("draft B only");

    await decision.locator("[data-role='stop-confirm']").click();

    // Explicit recoverable surface, private to the originating tab.
    const stopped = page.locator("#stopped-work");
    await expect(stopped).toBeVisible();
    await expect(stopped).toContainText("retained");
    // 40-WR-06: stop is not terminal — the launcher is available again
    // without a reload, while the retained-work section stays visible.
    await expect(page.locator("#app .welcome-content")).toBeVisible();
    await expect(other.locator("#stop-ended")).toBeVisible();
    // 40-WR-01: the non-initiating tab also lands on the launcher instead of
    // a dead chat shell it can no longer act on.
    await expect(other.locator("#app .welcome-content")).toBeVisible();
    expect(await other.locator("body").textContent()).not.toContain("private draft A");

    // Recovery opens an editable retained-work view with the exact text.
    await stopped.locator("[data-role='stopped-recover']").click();
    const retained = stopped.locator("textarea[data-role='stopped-text']");
    await expect(retained).toHaveValue("private draft A ✓");
    // editable retained-work view: no readonly attribute
    await expect(retained).not.toHaveAttribute("readonly", "");

    // No automatic send/restart/transfer: the agent never saw a prompt.
    const lines = await ctx.markerLines();
    expect(lines.filter(l => l.startsWith("prompt-start:"))).toHaveLength(0);
    expect(lines.filter(l => l === "session-new")).toHaveLength(0);
    expect(lines.filter(l => l === "agent-started")).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("retained work stays recoverable after starting a new conversation", async ({ page }) => {
  // 40-CR-01: the post-stop path offers a fresh launcher; starting from it
  // must not strand the retained text that only this tab can recover.
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await composer(page).fill("retained across new chat ✓");
    await page.locator("#stop-chat").click();
    await page.locator("#stop-decision [data-role='stop-confirm']").click();
    const stopped = page.locator("#stopped-work");
    await expect(stopped).toBeVisible();
    await expect(stopped.locator("[data-role='stopped-recover']")).toBeVisible();

    // Start the second conversation from the launcher the stop offered:
    // pick the smoke agent definition whose consent was granted earlier.
    await page.locator("#app [data-role='welcome-agent']").selectOption("smoke");
    await page.locator("#app .welcome-launcher .btn-primary").click();
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    await expect(page.locator("#app .welcome-content")).toHaveCount(0);
    await expect(stopped).toBeVisible();

    await stopped.locator("[data-role='stopped-recover']").click();
    await expect(stopped.locator("textarea[data-role='stopped-text']")).toHaveValue("retained across new chat ✓");

    // Nothing was sent by the retained work: exactly the two agent processes
    // we started, at most one session each, and zero prompts.
    await expect.poll(async () => (await ctx.markerLines()).filter(l => l === "agent-started").length).toBe(2);
    const lines = await ctx.markerLines();
    expect(lines.filter(l => l.startsWith("prompt-start:"))).toHaveLength(0);
    expect(lines.filter(l => l === "session-new").length).toBeLessThanOrEqual(2);
    // The retired chat is gone: no viewport report for it may reach the
    // authority gate as an "unknown chat".
    expect(ctx.server.stderr().filter(line => line.includes("refused command"))).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("switching chats withdraws the stop card with one keep for its chat", async ({ page }) => {
  test.setTimeout(90_000);
  const ctx = await smokeServer();
  const frames = sentFrames<{ command?: string; chatId?: string }>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    const cards = page.locator("#running-region .card");
    await expect(cards.first().locator(".card-state")).toHaveText("Ready", { timeout: 20_000 });
    await launchSmokeRoot(page, 2);
    await expect(cards).toHaveCount(2);
    const chatIds = await cards.evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.chatId ?? ""));
    const firstChat = chatIds[0]!;
    const secondChat = chatIds[1]!;
    await cards.nth(1).locator(".card-main").click();
    await expect(page.locator("#app .selected[data-chat-id]")).toHaveAttribute("data-chat-id", secondChat);

    await composer(page).fill("draft in chat two");
    await page.locator("#stop-chat").click();
    await expect(page.locator("#stop-decision")).toBeVisible();

    // Presenting the same chat again keeps the card and sends no keep.
    await cards.nth(1).locator(".card-main").click();
    await page.waitForTimeout(300);
    await expect(page.locator("#stop-decision")).toBeVisible();
    expect(frames.filter(frame => frame.command === "chat/close-keep")).toHaveLength(0);

    // Presenting another chat withdraws the card with one keep for chat two.
    await cards.nth(0).locator(".card-main").click();
    await expect(page.locator("#app .selected[data-chat-id]")).toHaveAttribute("data-chat-id", firstChat);
    await expect(page.locator("#stop-decision")).toBeHidden();
    await expect.poll(() => frames.filter(frame => frame.command === "chat/close-keep").length).toBe(1);
    expect(frames.filter(frame => frame.command === "chat/close-keep")[0]!.chatId).toBe(secondChat);
    await cards.nth(0).locator(".card-main").click();
    await page.waitForTimeout(300);
    expect(frames.filter(frame => frame.command === "chat/close-keep")).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a refreshed tab can still stop its conversation", async ({ page }) => {
  // 40-CR-01: chat/stop is refused unless the restored tab carries the
  // project authority.
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    // The reload lands on either restore path: the launcher (D-02: the reload
    // interrupted the launch) or the conversation presented directly (the
    // launch completed first). Both must still be able to stop.
    const launcher = page.locator("[data-role='chat-empty']");
    const stop = page.locator("#stop-chat");
    await expect.poll(() => launcher.isVisible().then((shown) => shown || stop.isVisible()), { timeout: 20_000 }).toBe(true);
    if (await launcher.isVisible()) {
      // Re-present the completed root from the Running rail before stopping.
      const card = page.locator("#running-region .card").first();
      await expect(card.locator(".card-state")).toHaveText("Ready", { timeout: 20_000 });
      await card.locator(".card-main").click();
    }
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    // A draft is real work, so the stop asks for a decision (and proves the
    // restored tab's chat/draft authority too).
    await composer(page).fill("stop me after reload");
    await page.locator("#stop-chat").click();
    await expect(page.locator("#stop-decision")).toBeVisible();
    await page.locator("#stop-decision [data-role='stop-confirm']").click();
    await expect(page.locator("#stopped-work")).toBeVisible();
    await expect(page.locator("#app .welcome-content")).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("discard wins explicitly and leaves no retained text anywhere", async ({ page }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await composer(page).fill("discard me\nsecond line 𝄞");
    await page.locator("#stop-chat").click();
    await page.locator("#stop-decision [data-role='stop-confirm']").click();
    const stopped = page.locator("#stopped-work");
    await expect(stopped).toBeVisible();
    await stopped.locator("[data-role='stopped-discard']").click();
    await expect(stopped.locator("[data-role='stopped-empty']")).toBeVisible();
    expect(await page.locator("body").textContent()).not.toContain("discard me");
    const lines = await ctx.markerLines();
    expect(lines.filter(l => l.startsWith("prompt-start:"))).toHaveLength(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
