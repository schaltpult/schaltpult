// 48-19 (TAB-03): real-Chromium evidence for the deterministic Duplicate tab
// action and the clone tab's bootstrap. One real server, one real Chromium
// context: the pop-up handle, the one-use ticket, the copied selection/anchor/
// draft/partial values and every refusal cross every layer. Linux/Chromium
// evidence only; native browser duplication is never the subject.
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { statusGlyph, statusLine } from "../support/messageBar";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

const FORM_AGENT = join(process.cwd(), "test/browser/webapp/support/elicitationSmokeAgent.ts");
const SHORT_TICKET_SERVER = join(process.cwd(), "test/browser/webapp/support/shortTicketServer.ts");

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const timeline = (page: Page) => page.locator("[data-role='timeline']");
const duplicate = (page: Page) => page.locator("#duplicate-tab");
const status = (page: Page) => statusLine(page);
const formCard = (page: Page) => page.locator("#app .elicitation-card").filter({ hasText: "Agent asks" }).first();
const spawned = (server: { stderr(): string[] }): string[] =>
  server.stderr().filter(line => /standalone ports: spawned agent/.test(line));
const originOf = (url: string): string => new URL(url).origin;

type Gate = { holdDuplicate?: boolean; holdCloneResult?: boolean; blockClone?: boolean };
type RecordedFrame = { socket: number; frame: Record<string, unknown> };

/** Context-wide socket seam: records both directions, identifies the source
 * socket (first one created) and lets a test hold or block specific frames. */
async function recordSockets(context: BrowserContext, gate: Gate = {}) {
  const sent: RecordedFrame[] = [];
  const received: RecordedFrame[] = [];
  const heldDuplicate: Array<() => void> = [];
  const heldResult: Array<() => void> = [];
  let nextSocket = 0;
  let sourceSocket = -1;
  let ticket: string | undefined;

  const parse = (message: string | Buffer): Record<string, unknown> | undefined => {
    try {
      const value = JSON.parse(message.toString()) as unknown;
      return value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined;
    } catch { return undefined; }
  };

  await context.routeWebSocket(/\/api\/stream$/, ws => {
    const socket = nextSocket++;
    if (sourceSocket < 0) sourceSocket = socket;
    const upstream = ws.connectToServer();
    ws.onMessage(message => {
      const frame = parse(message);
      if (frame !== undefined) sent.push({ socket, frame });
      if (frame?.command === "tab/duplicate" && gate.holdDuplicate === true) {
        heldDuplicate.push(() => upstream.send(message));
        return;
      }
      if (frame?.command === "tab/clone" && gate.blockClone === true) return;
      upstream.send(message);
    });
    upstream.onMessage(message => {
      const frame = parse(message);
      if (frame !== undefined) {
        received.push({ socket, frame });
        if (frame.t === "tab/clone-ticket" && typeof frame.ticket === "string") ticket = frame.ticket;
      }
      if (frame?.t === "tab/clone-result" && gate.holdCloneResult === true) {
        heldResult.push(() => ws.send(message));
        return;
      }
      ws.send(message);
    });
  });

  return {
    sent, received,
    sourceSocket: () => sourceSocket,
    ticket: () => ticket,
    releaseDuplicate: () => { for (const release of heldDuplicate.splice(0)) release(); },
    releaseCloneResult: () => { for (const release of heldResult.splice(0)) release(); },
  };
}

/** A real standalone server with a configurable clone-ticket TTL. */
async function duplicateServer(ttlMs = 60_000) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-duplicate-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-duplicate-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke Agent" },
    form: {
      command: process.execPath,
      args: [FORM_AGENT],
      displayName: "Form Agent",
      env: { SMOKE_MARKER: join(configDir, "form.log") },
    },
  }));
  const server = await startServerWith({
    script: SHORT_TICKET_SERVER,
    scriptArgs: ["--port", "0", "--elicit", "form"],
    env: { SCHALTPULT_CONFIG: configPath, ACP_CLONE_TTL_MS: String(ttlMs) },
  });
  return { server, project, dispose: async () => { await server.dispose(); } };
}

/** The row id at the top of the viewport, computed the way the renderer's
 * anchorFromViewport does: first child whose bottom is below the scroll top. */
const firstVisibleRowId = (page: Page): Promise<string | null> => page.evaluate(() => {
  const el = document.querySelector<HTMLElement>("[data-role='timeline']");
  if (el === null) return null;
  for (const row of Array.from(el.children) as HTMLElement[]) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom > el.getBoundingClientRect().top + 1) {
      const id = row.dataset.id;
      return id !== undefined && id !== "" ? id : null;
    }
  }
  return null;
});

test("activation keeps focus, reports busy and sends exactly one request", async ({ page, context }) => {
  test.setTimeout(60_000);
  const ctx = await duplicateServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const gate: Gate = { holdDuplicate: true };
  const sockets = await recordSockets(context, gate);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    // The pop-up is created inside the activation, so arm the page event first.
    const opened = context.waitForEvent("page");
    await duplicate(page).click({ force: true });

    await expect(duplicate(page)).toHaveAttribute("data-state", "busy");
    await expect(duplicate(page)).toHaveAttribute("aria-busy", "true");
    await expect(duplicate(page)).toHaveAttribute("aria-disabled", "true");
    expect(await duplicate(page).getAttribute("disabled")).toBeNull();
    await expect(status(page)).toHaveText("Opening a duplicate tab…");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("duplicate-tab");

    // A second activation is inert: no second pop-up, no second request.
    await duplicate(page).click({ force: true });
    expect(sockets.sent.filter(record => record.frame.command === "tab/duplicate")).toHaveLength(1);

    sockets.releaseDuplicate();
    const clone = await opened;
    await expect(status(page)).toHaveText("Opened a duplicate tab.");
    await expect(duplicate(page)).toHaveAttribute("data-state", "idle");
    await clone.close();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the clone restores selection, anchor, draft and pending form values and submits nothing", async ({ browser }) => {
  test.setTimeout(120_000);
  const ctx = await duplicateServer();
  const context = await browser.newContext({ viewport: { width: 900, height: 360 } });
  const errors: string[] = [];
  const gate: Gate = { holdCloneResult: true };
  const sockets = await recordSockets(context, gate);
  try {
    const source = await context.newPage();
    source.on("pageerror", error => errors.push(error.message));
    await openChat(source, ctx.server.url, ctx.project, "form");
    const spawnedBefore = spawned(ctx.server);

    // Enough turns to scroll, then a pending form and a distinctive draft.
    for (let index = 0; index < 8; index++) {
      await composer(source).fill(`row ${index}`);
      await composer(source).press("Enter");
    }
    await expect.poll(() => timeline(source).locator("[data-id]").count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(8);
    await composer(source).fill("please elicit form");
    await composer(source).press("Enter");
    await expect(formCard(source)).toBeVisible();

    const NOTE = "release notes for the copy";
    await formCard(source).locator("input[data-field-name='note']").fill(NOTE);
    await formCard(source).locator("input[data-field-name='count']").fill("7");
    await formCard(source).locator("input[data-field-name='priority'][value='high']").check();

    const DRAFT = "unsent draft that belongs to this source tab";
    await composer(source).fill(DRAFT);
    await expect.poll(() => sockets.sent.some(r => r.frame.command === "chat/draft" && r.frame.text === DRAFT)).toBe(true);
    await expect.poll(() => sockets.sent.filter(r => r.frame.command === "chat/partial-form").length).toBeGreaterThan(0);

    // Scroll to a named row so the anchor is not simply the top of the list.
    await timeline(source).evaluate(el => {
      const rows = (Array.from(el.children) as HTMLElement[]).filter(row => row.dataset.id !== undefined);
      const target = rows[3] ?? rows[rows.length - 1];
      if (target !== undefined) el.scrollTop = target.offsetTop;
    });
    const anchor = await firstVisibleRowId(source);
    expect(anchor).not.toBeNull();
    const selectionTitle = await source.locator("#chat-region-title").textContent();

    const opened = context.waitForEvent("page");
    await duplicate(source).click({ force: true });
    const clone = await opened;
    const sessionPosts: string[] = [];
    clone.on("pageerror", error => errors.push(error.message));
    clone.on("request", request => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/session") sessionPosts.push(request.url());
    });

    // The ticket never survives in the URL or the history entry.
    await expect.poll(() => clone.url()).toContain(originOf(ctx.server.url));
    await expect.poll(() => clone.url()).not.toContain("#clone=");
    expect(await clone.evaluate(() => location.hash)).toBe("");
    expect(await clone.evaluate(() => window.opener)).toBeNull();
    expect(sessionPosts).toEqual([]);

    // The copied facts, all of them.
    await expect(clone.locator("[data-role='timeline']")).toBeVisible({ timeout: 30_000 });
    await expect(clone.locator("#chat-region-title")).toHaveText(selectionTitle ?? "");
    await expect(clone.locator("#stop-chat")).toBeVisible();
    await expect(composer(clone)).toHaveValue(DRAFT);
    expect(await firstVisibleRowId(clone)).toBe(anchor);
    await expect(formCard(clone)).toBeVisible();
    await expect(formCard(clone).locator("input[data-field-name='note']")).toHaveValue(NOTE);
    await expect(formCard(clone).locator("input[data-field-name='count']")).toHaveValue("7");
    await expect(formCard(clone).locator("input[data-field-name='priority'][value='high']")).toBeChecked();

    // The clone's own wire: tab/clone first, then no prompt/answer/stop/cancel
    // and no session start. Nothing is submitted by copying a tab.
    const cloneSent = sockets.sent.filter(record => record.socket !== sockets.sourceSocket()).map(record => record.frame);
    // The feed of all projects is read-only and belongs to no tab context.
    expect(cloneSent.find(frame => frame.command !== "projects/feed-subscribe")?.command).toBe("tab/clone");
    const forbidden = new Set([
      "chat/send", "chat/permission-answer", "chat/elicitation-answer",
      "chat/stop", "chat/cancel", "welcome/click",
    ]);
    expect(cloneSent.filter(frame => typeof frame.command === "string" && forbidden.has(frame.command))).toEqual([]);
    expect(cloneSent.filter(frame => frame.command === "webview/ready" && frame.restoreChatId !== undefined)).toEqual([]);
    expect(spawned(ctx.server)).toEqual(spawnedBefore);

    // The success copy waits for the host result.
    await expect(status(source)).toHaveText("Opening a duplicate tab…");
    sockets.releaseCloneResult();
    await expect(status(source)).toHaveText("Opened a duplicate tab.");
    // The source keeps its own selection, focus target and draft.
    await expect(composer(source)).toHaveValue(DRAFT);
    await expect(source.locator("#chat-region-title")).toHaveText(selectionTitle ?? "");

    // Divergence: an edit and a switch in one tab leave the other unchanged.
    await composer(clone).fill("clone-only draft");
    await expect(composer(source)).toHaveValue(DRAFT);
    await composer(source).fill("source-only draft");
    await expect(composer(clone)).toHaveValue("clone-only draft");
    await source.locator("#new-conversation").click();
    await expect(source.locator("[data-role='launcher']")).toBeVisible();
    await expect(clone.locator("#chat-region")).toHaveAttribute("data-display", "live");
    await clone.close();
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
    await context.close();
  }
});

test("a reused or forged ticket leaves the new tab at the no-project state", async ({ page, context }) => {
  test.setTimeout(90_000);
  const ctx = await duplicateServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const sockets = await recordSockets(context);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    const title = await page.locator("#chat-region-title").textContent();
    const opened = context.waitForEvent("page");
    await duplicate(page).click({ force: true });
    const clone = await opened;
    await expect(status(page)).toHaveText("Opened a duplicate tab.");
    const ticket = sockets.ticket();
    expect(ticket).toBeDefined();
    await clone.close();

    const reused = await context.newPage();
    reused.on("pageerror", error => errors.push(error.message));
    await reused.goto(`${originOf(ctx.server.url)}/#clone=${ticket!}`);
    await expect(statusLine(reused)).toHaveText("This duplicate request was already used. Nothing was copied.");
    await expect(statusGlyph(reused)).toHaveAttribute("data-severity", "error");
    await expect(reused.locator("#app")).toHaveAttribute("data-project", "");
    await expect(reused.locator("#stop-chat")).toBeHidden();
    expect(await reused.evaluate(() => location.hash)).toBe("");

    const forged = await context.newPage();
    forged.on("pageerror", error => errors.push(error.message));
    await forged.goto(`${originOf(ctx.server.url)}/#clone=${"A".repeat(43)}`);
    await expect(statusLine(forged)).toHaveText("This duplicate request was already used. Nothing was copied.");
    await expect(forged.locator("#app")).toHaveAttribute("data-project", "");

    // The source was never disturbed by either refusal.
    await expect(page.locator("#chat-region-title")).toHaveText(title ?? "");
    await expect(duplicate(page)).toHaveAttribute("data-state", "idle");
    await reused.close();
    await forged.close();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an unconsumed ticket expires: the source settles and a late tab says so", async ({ page, context }) => {
  test.setTimeout(90_000);
  const ctx = await duplicateServer(1_500);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const gate: Gate = { blockClone: true };
  const sockets = await recordSockets(context, gate);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await duplicate(page).click({ force: true });
    await expect.poll(() => sockets.ticket(), { timeout: 5_000 }).toBeDefined();
    await expect(status(page)).toHaveText("The duplicate request expired. Try again.", { timeout: 10_000 });
    await expect(statusGlyph(page)).toHaveAttribute("data-severity", "error");
    await expect(duplicate(page)).toHaveAttribute("data-state", "idle");
    await expect(duplicate(page)).toHaveAttribute("aria-disabled", "false");

    // A late page presenting the same ticket gets the new-tab expired copy.
    gate.blockClone = false;
    const late = await context.newPage();
    late.on("pageerror", error => errors.push(error.message));
    await late.goto(`${originOf(ctx.server.url)}/#clone=${sockets.ticket()!}`);
    await expect(statusLine(late)).toHaveText("The duplicate request expired. Duplicate the tab again from the original tab.");
    await expect(late.locator("#app")).toHaveAttribute("data-project", "");
    await late.close();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a blocked pop-up reports it and sends no duplicate request", async ({ page, context }) => {
  test.setTimeout(60_000);
  const ctx = await duplicateServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const sockets = await recordSockets(context);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await page.evaluate(() => { window.open = () => null; });
    await duplicate(page).click({ force: true });
    await expect(status(page)).toHaveText("Could not open a new tab. Allow pop-ups for this site, then try again.");
    await expect(statusGlyph(page)).toHaveAttribute("data-severity", "error");
    await expect(duplicate(page)).toHaveAttribute("data-state", "idle");
    await expect(duplicate(page)).toHaveAttribute("aria-disabled", "false");
    expect(sockets.sent.filter(record => record.frame.command === "tab/duplicate")).toEqual([]);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("duplicate-tab");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the action row stays in bounds at 320/375/480/600 (mobile chat menu) and keeps the forced-colors border", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await duplicateServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.server.url, ctx.project);
    for (const width of [320, 375, 480, 600]) {
      await page.setViewportSize({ width, height: 600 });
      await expect(duplicate(page)).toBeHidden();
      await expect(page.locator("#chat-head-more")).toBeVisible();
      await page.locator("#chat-head-more").click();
      await expect(page.locator("#chat-head-menu").getByRole("menuitem", { name: "Duplicate", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    // The desktop control keeps its forced-colors border and Escape contract.
    await page.setViewportSize({ width: 1440, height: 600 });
    await expect(duplicate(page)).toBeVisible();

    const normal = await duplicate(page).evaluate(el => getComputedStyle(el).borderTopColor);
    await page.emulateMedia({ forcedColors: "active" });
    expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
    const forced = await duplicate(page).evaluate(el => getComputedStyle(el).borderTopColor);
    expect(forced).not.toBe("rgba(0, 0, 0, 0)");
    expect(forced).not.toBe(normal);
    await page.emulateMedia({ forcedColors: "none" });

    // Escape is not part of this control's contract.
    await duplicate(page).focus();
    await page.keyboard.press("Escape");
    await expect(duplicate(page)).toBeFocused();
    await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live");

    // No UI file claims anything about native browser duplication.
    const claims = await page.evaluate(() => {
      const titles = Array.from(document.querySelectorAll("[title]")).map(node => node.getAttribute("title") ?? "");
      const labels = Array.from(document.querySelectorAll("[aria-label]")).map(node => node.getAttribute("aria-label") ?? "");
      return [document.body.innerText, ...titles, ...labels].join("\n");
    });
    expect(claims).not.toMatch(/native\s+(browser\s+)?(tab\s+)?duplicat/i);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
