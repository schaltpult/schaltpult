// 2D: the web app's one full-width message bar. Real server + real Chromium.
// The bar spans the window under every region, is there on the launcher, the
// drawer ends above it, a lost connection speaks on its line, an other-tab
// notice takes the line for 8 s and then waits in Recent, Escape closes the
// list before anything else, "Show messages" opens it from the palette, the
// Running rows carry the severity of their chat's messages, and a non-empty
// form section is listed with "Go to".
import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat, openProject } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { barEntry, expectNoStatus, expireTransient, openMessages, statusLine } from "../support/messageBar";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

const RECEIPT_AGENT = join(process.cwd(), "test/browser/webapp/support/receiptSmokeAgent.ts");

const bar = (page: Page) => page.locator("#app > [data-role='message-bar']");
const list = (page: Page) => page.locator("[data-role='message-list']");
const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");

test("the bar is the last row of the window, full width, on the launcher, and the drawer ends above it", async ({ page }) => {
  const server = await startServerWith();
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(bar(page)).toBeVisible();
    // The launcher is the surface before any chat exists: the bar is already there.
    const rows = await page.evaluate(() => {
      const app = document.getElementById("app")!;
      const bar = app.querySelector<HTMLElement>(":scope > [data-role='message-bar']")!;
      const toggle = bar.querySelector<HTMLElement>(".mbar-toggle")!;
      const box = bar.getBoundingClientRect();
      const toggleBox = toggle.getBoundingClientRect();
      const others = Array.from(app.children).filter(node => node !== bar && (node as HTMLElement).offsetHeight > 0 && getComputedStyle(node).position !== "fixed");
      return {
        last: app.lastElementChild === bar,
        width: Math.round(box.width),
        right: Math.round(box.right),
        toggleRight: Math.round(toggleBox.right),
        toggleVisible: toggleBox.width > 0 && toggleBox.height > 0,
        viewport: window.innerWidth,
        bottom: Math.round(box.bottom),
        innerHeight: window.innerHeight,
        belowBar: others.filter(node => node.getBoundingClientRect().top >= box.top).length,
      };
    });
    expect(rows.last).toBe(true);
    // Quiet + closed: the bar stays a full-width row with its quiet sentence.
    expect(rows.width).toBe(rows.viewport);
    expect(rows.toggleVisible).toBe(true);
    expect(rows.toggleRight).toBeGreaterThan(rows.viewport - 40);
    expect(rows.right).toBe(rows.viewport);
    expect(rows.bottom).toBe(rows.innerHeight);
    expect(rows.belowBar).toBe(0);
    await expect(statusLine(page)).toHaveCount(0);
    await expect(bar(page).locator(".mbar-line .mbar-quiet")).toHaveCount(1);
    await expect(bar(page).locator(".mbar-line")).toHaveText("No current messages");

    // Opened drawers end where the bar begins; they never cover it.
    await page.locator("#projects-toggle").click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    const edges = await page.evaluate(() => ({
      drawerBottom: Math.round(document.getElementById("shell-drawer")!.getBoundingClientRect().bottom),
      barTop: Math.round(document.querySelector("[data-role='message-bar']")!.getBoundingClientRect().top),
    }));
    expect(edges.drawerBottom).toBeLessThanOrEqual(edges.barTop);
  } finally { await server.dispose(); }
});

test("a lost connection speaks on the bar's line and clears when the page is back", async ({ page }) => {
  const server = await startServerWith();
  const streams: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    ws.connectToServer();
  });
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect.poll(() => streams.length).toBe(1);
    await streams[0]!.close({ code: 1011, reason: "transient test close" });
    // With no chat open the lost stream is the truthful "Disconnected" (the catalog's warning).
    await expect(statusLine(page)).toHaveText("Disconnected", { timeout: 5_000 });
    await expect(bar(page).locator(".mbar-line .mbar-scope")).toHaveText("App · ");
    await expect(bar(page).locator(".mbar-line .mbar-glyph")).toHaveAttribute("data-severity", "warning");
    // With a current message the bar renders as the full-width row again.
    const withMessage = await page.evaluate(() => {
      const bar = document.querySelector("[data-role='message-bar']") as HTMLElement;
      const box = bar.getBoundingClientRect();
      const style = getComputedStyle(bar);
      return {
        left: Math.round(box.left),
        width: Math.round(box.width),
        viewport: window.innerWidth,
        radius: style.borderTopLeftRadius,
        borderLeftWidth: style.borderLeftWidth,
      };
    });
    expect(withMessage.left).toBe(0);
    expect(withMessage.width).toBe(withMessage.viewport);
    // The window-wide bar stays a square full-width status strip.
    expect(withMessage.radius).toBe("0px");
    expect(withMessage.borderLeftWidth).toBe("0px");
    // A fresh load is authorized again and the line is quiet.
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expectNoStatus(page, { timeout: 10_000 });
  } finally { await server.dispose(); }
});

test("a tab notice takes the line for 8 s and then waits in Recent", async ({ page, context }) => {
  const ctx = await agentServer({
    configPrefix: "acp-bar-",
    projectPrefix: "acp-bar-project-",
    cleanup: false,
    agents: [{ key: "smoke", displayName: "Smoke Agent", args: [SMOKE_AGENT] }],
  });
  try {
    await page.goto(ctx.server.url);
    await openProject(page, ctx.server.url, ctx.project);
    const beside = await context.newPage();
    await beside.clock.install();
    await beside.goto(new URL(ctx.server.url).origin);
    await openProject(beside, ctx.server.url, ctx.project);

    if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
    await page.locator("#new-conversation").click();
    await page.locator("#launcher-agent").selectOption("smoke");
    await page.locator("#launcher-start").click();
    await expect(async () => {
      const consent = page.locator("#app .consent .btn-primary");
      if (await consent.count() > 0) await consent.click({ timeout: 2_000 }).catch(() => {});
      await expect(page.locator("#running-region .card")).toHaveCount(1, { timeout: 1_000 });
    }).toPass({ timeout: 25_000 });

    await expect(statusLine(beside)).toContainText("Created in another tab:");
    await expect(bar(beside).locator(".mbar-line .mbar-glyph")).toHaveAttribute("data-severity", "info");
    await expectNoStatus(page); // the acting tab hears nothing about its own create

    await expireTransient(beside);
    await expectNoStatus(beside);
    await beside.locator("[data-role='message-bar'] .mbar-toggle").click();
    await beside.getByRole("tab", { name: "Recent" }).click();
    await expect(beside.locator("[data-role='message-list'] .mbar-entry").filter({ hasText: "Created in another tab:" })).toHaveCount(1);
  } finally { await ctx.dispose(); }
});

test("Escape closes the message list before the drawer, then the drawer", async ({ page }) => {
  const server = await startServerWith();
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.locator("#projects-toggle").click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await openMessages(page);

    await page.keyboard.press("Escape");
    await expect(list(page)).toBeHidden();
    await expect(page.locator("#shell-drawer")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(page.locator("#shell-drawer")).toBeHidden();
  } finally { await server.dispose(); }
});

test("the palette's Show messages opens the list", async ({ page }) => {
  const server = await startServerWith();
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.keyboard.press("Control+k");
    await page.locator("#palette-input").fill("show messages");
    await expect(page.locator("#palette-listbox .palette-option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(list(page)).toBeVisible();
    await expect(list(page)).toContainText("No current messages");
    await page.keyboard.press("Escape");
    await expect(list(page)).toBeHidden();
  } finally { await server.dispose(); }
});

test("a failed send lists Failed to send with Go to and marks its Running row", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await agentServer({
    configPrefix: "acp-bar-receipts-",
    projectPrefix: "acp-bar-project-",
    cleanup: false,
    marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
    gate: { fileName: "release", envName: "SMOKE_RELEASE", hold: true },
    agents: [{ key: "smoke", displayName: "Receipt Agent", args: [RECEIPT_AGENT], env: {} }],
  });
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await composer(page).fill("refuse this one");
    await composer(page).press("Enter");
    await ctx.release();
    await expect(page.locator("#failed-work")).toBeVisible({ timeout: 30_000 });

    const entry = await barEntry(page, "Failed to send");
    await expect(entry).toBeVisible();
    await entry.getByRole("button", { name: "Go to" }).click();
    await expect(page.locator("#failed-work button:visible").first()).toBeFocused();
    await expect(list(page)).toBeHidden();

    const row = page.locator("#running-region .card[data-chat-id]").first();
    // 4A: the agent's refusal is a record of its own on this chat, so the pointer marks the row at its severity.
    await expect(row.locator(".msg-pointer")).toHaveAttribute("data-severity", "error");
  } finally { await ctx.dispose(); }
});

test("a stalled turn puts a warning glyph on its Running row and the stall on the line", async ({ page }) => {
  test.setTimeout(120_000);
  const configDir = await mkdtemp(join(tmpdir(), "acp-bar-stall-"));
  const configPath = join(configDir, "agents.json");
  const settingsPath = join(configDir, "settings.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-bar-stall-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Stall Agent", env: { SMOKE_PROGRESS_DELAY_MS: "600000" } },
  }));
  await writeFile(settingsPath, JSON.stringify({ version: 1, settings: { inactivityWarningSeconds: 1 } }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  try {
    await openChat(page, server.url, project);
    await composer(page).fill("stay silent");
    await composer(page).press("Enter");
    await expect(statusLine(page)).toContainText("No agent activity for", { timeout: 20_000 });
    await expect(page.locator("#running-region .card[data-chat-id]").first().locator(".msg-pointer"))
      .toHaveAttribute("data-severity", "warning");
  } finally { await server.dispose(); }
});
