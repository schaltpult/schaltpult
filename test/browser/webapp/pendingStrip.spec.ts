// 48-11 (TAB-02, UI-SPEC §7/§17): real server + real Chromium evidence for the
// pending-request strip. It lists requests held by live roots this tab is NOT
// viewing, requests selection with zero ACP calls, never answers, hides while
// empty/unauthorized/consent-covered, caps at two rows and stays within every
// width. Linux/Chromium evidence only.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sentFrames } from "./support/frames";
import { openChat, openProject, launchSmokeRoot } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

const ELICIT_AGENT = join(process.cwd(), "test/support/elicitationSmokeAgent.ts");
const STALE_COPY = "That conversation is no longer open.";
const TRANSIENT_STATE = /^(Connecting|Opening session|Restoring session|Creating session|Signing in)$/;

type WireFrame = { command?: string; [key: string]: unknown };

async function stripServer(): Promise<{ url: string; project: string; dispose(): Promise<void> }> {
  const configDir = await mkdtemp(join(tmpdir(), "acp-strip-"));
  const configPath = join(configDir, "agents.json");
  const agentDefinition = (file: string, displayName: string) => ({ command: process.execPath, args: [file], displayName });
  await writeFile(configPath, JSON.stringify({
    smoke: agentDefinition(SMOKE_AGENT, "Smoke Agent"),
    other: agentDefinition(ELICIT_AGENT, "Other Agent"),
  }));
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-strip-project-")));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { url: server.url, project, dispose: () => server.dispose() };
}

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const cards = (page: Page) => page.locator("#running-region .card");
const strip = (page: Page) => page.locator("#pending-requests");
const stripRows = (page: Page) => page.locator("#pending-request-list .pending-request-row");
const openButtons = (page: Page) => page.locator("#pending-request-list .pending-request-open");
const stripStatus = (page: Page) => page.locator("#pending-requests-status");
const permissionCard = (page: Page) =>
  page.locator("#app .permission-card").filter({ hasText: "Smoke permission" });

const commandsSince = (frames: WireFrame[], from: number): string[] =>
  frames.slice(from).map(frame => frame.command ?? "").filter(command => command.length > 0);

async function launchRoot(page: Page, expectedCards: number): Promise<void> {
  // The host refuses a second launch of an agent that is still establishing
  // (Phase 47 guard). Wait for the previous root to settle first; a blocked
  // permission is already settled (Needs input).
  if (expectedCards > 1) {
    await expect.poll(
      async () => ((await cards(page).nth(expectedCards - 2).locator(".card-state").textContent()) ?? "").trim(),
      { timeout: 20_000 },
    ).not.toMatch(TRANSIENT_STATE);
  }
  await launchSmokeRoot(page, expectedCards);
}

/** Hold a real root permission on the presented root: the turn stays blocked. */
async function requestPermission(page: Page): Promise<void> {
  await composer(page).fill("please permission");
  await composer(page).press("Enter");
  await expect(permissionCard(page)).toBeVisible();
}

async function selectCard(page: Page, index: number, title: string): Promise<void> {
  await cards(page).nth(index).locator(".card-main").click();
  await expect(page.locator("#chat-region-title")).toHaveText(title);
}

async function cardAction(page: Page, index: number, label: string): Promise<void> {
  await cards(page).nth(index).locator(".card-menu").click();
  await page.locator(".card-menu-popup .card-menu-item", { hasText: label }).click();
}

/** Stop one root; a blocked turn asks for confirmation, inline or shell-owned. */
async function stopRoot(page: Page, index: number, remaining: number): Promise<void> {
  await cardAction(page, index, "Stop and close conversation");
  const inline = cards(page).nth(index).locator(".card-confirm-stop");
  const decision = page.locator("#stop-decision [data-role='stop-confirm']");
  await expect.poll(async () => (await inline.isVisible()) || (await decision.isVisible()), { timeout: 5_000 }).toBe(true);
  if (await inline.isVisible()) await inline.click();
  else await decision.click();
  await expect(cards(page)).toHaveCount(remaining);
}

/** Root 1 presented, root 2 holding a real unanswered permission. */
async function twoRootsOnePending(page: Page, ctx: { url: string; project: string }): Promise<void> {
  await openChat(page, ctx.url, ctx.project);
  await launchRoot(page, 2);
  await requestPermission(page);
  await selectCard(page, 0, "Conversation 1");
  await expect(strip(page)).toHaveAttribute("data-count", "1");
}

test("the strip lists another root's request and Open selects with zero ACP calls", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await stripServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await twoRootsOnePending(page, ctx);

    // Presence: exactly one row for the root this tab is not viewing.
    await expect(strip(page)).toBeVisible();
    await expect(stripRows(page)).toHaveCount(1);
    const row = stripRows(page).first();
    await expect(row).toHaveAttribute("data-chat-id", (await cards(page).nth(1).getAttribute("data-chat-id")) ?? "");
    await expect(row.locator(".pending-request-title")).toHaveText("Conversation 2");
    await expect(row.locator(".pending-request-title")).toHaveAttribute("title", "Conversation 2");
    await expect(row.locator(".pending-request-meta")).toHaveText("Smoke Agent · Permission request");
    await expect(row.locator(".pending-request-meta")).toHaveAttribute("title", "Smoke Agent · Permission request");
    await expect(row.locator(".pending-request-open")).toHaveText("Open");
    await expect(row.locator(".pending-request-open")).toHaveAttribute("aria-label", "Open Conversation 2, Smoke Agent");

    // Non-answer: Open is the only control; no answer/decline/submit/cancel.
    await expect(strip(page).locator("button")).toHaveCount(1);
    await expect(strip(page).locator(
      "[data-role*='answer'], [data-role*='decline'], [data-role*='cancel'], [data-role*='submit'],"
      + " .permission-card, .consent, .btn-primary, .btn-secondary, form",
    )).toHaveCount(0);

    // Privacy: the draft and the request payload never enter the strip.
    await composer(page).fill("private draft that must never leak ✓");
    const stripText = await strip(page).textContent();
    expect(stripText).not.toContain("private draft that must never leak");
    expect(stripText).not.toContain("Smoke permission");
    expect(stripText).not.toContain("please permission");

    // Zero-ACP: exactly one overview/activate, nothing else.
    const fromOpen = frames.length;
    await openButtons(page).first().click();
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 2");
    await expect(permissionCard(page)).toBeVisible();
    await expect(strip(page)).toBeHidden();
    await expect(strip(page)).toHaveAttribute("data-count", "0");
    expect(commandsSince(frames, fromOpen)).toEqual(["overview/activate"]);
    // The plan's focus contract: the revealed slot control, else the composer.
    // A permission with a transcript anchor renders inline (inherited), so the
    // slot is empty here and the composer is the truthful target.
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-role") ?? ""))
      .toBe("composer-input");

    // Selecting back removes the row (the presented root's own requests are not rows).
    await selectCard(page, 0, "Conversation 1");
    await expect(strip(page)).toHaveAttribute("data-count", "1");

    // Launcher-open activation closes locally first and still sends only the activation.
    await page.locator("#new-conversation").click();
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    const fromLauncher = frames.length;
    await openButtons(page).first().click();
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 2");
    await expect(page.locator("[data-role='launcher']")).toBeHidden();
    expect(commandsSince(frames, fromLauncher)).toEqual(["overview/activate"]);

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a row removed between snapshot and click changes only the status line", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await stripServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await twoRootsOnePending(page, ctx);
    await page.evaluate(() => {
      (window as unknown as { __staleStrip: HTMLButtonElement | null }).__staleStrip =
        document.querySelector<HTMLButtonElement>("#pending-request-list .pending-request-open");
    });
    await stopRoot(page, 1, 1);
    await expect(strip(page)).toBeHidden();
    const fromStale = frames.length;
    await page.evaluate(() => (window as unknown as { __staleStrip: HTMLButtonElement }).__staleStrip.click());
    await expect(stripStatus(page)).toHaveText(STALE_COPY);
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 1");
    // The stale click must send no command of its own. Receipt and roots acks
    // are background housekeeping the page sends whenever an earlier receipt
    // lands, so a late one inside this window is not the click's doing.
    expect(commandsSince(frames, fromStale).filter(command => command !== "receipt/ack" && command !== "roots/ack")).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an unanswered consent card hides the strip until it is resolved", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await stripServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await twoRootsOnePending(page, ctx);
    await expect(strip(page)).toBeVisible();

    await page.locator("#new-conversation").click();
    await expect(page.locator("#launcher-agent")).toBeVisible();
    await page.locator("#launcher-agent").selectOption("other");
    await page.locator("#launcher-start").click();
    await expect(page.locator("#app .consent")).toBeVisible();
    await expect(strip(page)).toBeHidden();

    await page.locator("#app .consent .btn-secondary").click();
    await expect(page.locator("#app .consent")).toHaveCount(0);
    await expect(strip(page)).toBeVisible();
    await expect(strip(page)).toHaveAttribute("data-count", "1");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("three rows keep card order, scroll at the 84px cap and never overflow any width", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await stripServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.url, ctx.project);
    for (const expected of [2, 3, 4]) {
      await launchRoot(page, expected);
      await requestPermission(page);
    }
    await selectCard(page, 0, "Conversation 1");

    await expect(strip(page)).toHaveAttribute("data-count", "3");
    await expect(strip(page)).toHaveAttribute("data-overflow", "true");
    await expect(stripRows(page).locator(".pending-request-title")).toHaveText([
      "Conversation 2", "Conversation 3", "Conversation 4",
    ]);
    const overflow = page.locator("#pending-requests-overflow");
    await expect(overflow).toBeVisible();
    await expect(overflow).toHaveText("More requests are listed below. Scroll the request list.");
    const metrics = await page.evaluate(() => {
      const list = document.querySelector("#pending-request-list") as HTMLElement;
      return { scrollHeight: list.scrollHeight, clientHeight: list.clientHeight, offsetHeight: list.offsetHeight };
    });
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
    expect(metrics.offsetHeight).toBeLessThanOrEqual(84);

    for (const width of [320, 375, 480, 600, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const rowBox = await stripRows(page).first().boundingBox();
      const openBox = await openButtons(page).first().boundingBox();
      expect(rowBox?.height ?? 0).toBeGreaterThanOrEqual(40);
      expect(openBox?.width ?? 0).toBeGreaterThanOrEqual(32);
      expect(openBox?.height ?? 0).toBeGreaterThanOrEqual(32);
      await expect(stripRows(page).first().locator(".pending-request-title")).toHaveAttribute("title", "Conversation 2");
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Escape closes nothing and sends nothing.
    const fromEscape = frames.length;
    await page.locator("body").press("Escape");
    await page.waitForTimeout(150);
    expect(commandsSince(frames, fromEscape)).toEqual([]);
    await expect(strip(page)).toBeVisible();
    await expect(page.locator("[data-role='launcher']")).toBeHidden();

    // No motion in either mode, and forced colors keeps the borders readable.
    const motion = await page.evaluate(() => ["#pending-requests", ".pending-request-row", ".pending-request-open"]
      .map(selector => {
        const node = document.querySelector(selector) as HTMLElement;
        const style = getComputedStyle(node);
        return [style.animationName, style.transitionDuration];
      }));
    expect(motion).toEqual([["none", "0s"], ["none", "0s"], ["none", "0s"]]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const reduced = await page.evaluate(() => ["#pending-requests", ".pending-request-row", ".pending-request-open"]
      .map(selector => {
        const style = getComputedStyle(document.querySelector(selector) as HTMLElement);
        return [style.animationName, style.transitionDuration];
      }));
    expect(reduced).toEqual([["none", "0s"], ["none", "0s"], ["none", "0s"]]);
    await page.emulateMedia({ reducedMotion: "no-preference", forcedColors: "active" });
    expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
    const forced = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.borderStyle = "solid";
      probe.style.borderWidth = "1px";
      probe.style.color = "CanvasText";
      probe.style.borderColor = "ButtonBorder";
      document.body.appendChild(probe);
      const style = getComputedStyle(probe);
      const expectedText = style.color;
      const expectedButton = style.borderTopColor;
      probe.remove();
      const stripStyle = getComputedStyle(document.querySelector("#pending-requests") as HTMLElement);
      const rowStyle = getComputedStyle(document.querySelector(".pending-request-row") as HTMLElement);
      const openStyle = getComputedStyle(document.querySelector(".pending-request-open") as HTMLElement);
      return {
        expectedText,
        expectedButton,
        strip: stripStyle.borderBottomColor,
        row: rowStyle.borderTopColor,
        open: openStyle.borderTopColor,
        text: (document.querySelector("#pending-requests") as HTMLElement).textContent ?? "",
      };
    });
    expect(forced.strip).toBe(forced.expectedText);
    expect(forced.row).toBe(forced.expectedText);
    expect(forced.open).toBe(forced.expectedButton);
    expect(forced.text).toContain("Pending requests");
    expect(forced.text).toContain("Conversation 2");
    await page.emulateMedia({ forcedColors: "none" });

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a snapshot removal of the focused row moves focus to the next Open, then New conversation", async ({ page, context }) => {
  test.setTimeout(180_000);
  const ctx = await stripServer();
  const errors: string[] = [];
  context.on("page", tab => tab.on("pageerror", error => errors.push(error.message)));
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.url, ctx.project);
    for (const expected of [2, 3]) {
      await launchRoot(page, expected);
      await requestPermission(page);
    }
    await selectCard(page, 0, "Conversation 1");
    await expect(strip(page)).toHaveAttribute("data-count", "2");

    await openButtons(page).first().focus();
    expect(await page.evaluate(() => document.activeElement?.className)).toBe("pending-request-open");

    // A second connection retires the row this tab has focused.
    const other = await context.newPage();
    other.on("pageerror", error => errors.push(error.message));
    other.setDefaultTimeout(15_000);
    await other.bringToFront();
    await other.goto(new URL(ctx.url).origin);
    await expect(other.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(other, other.url(), ctx.project);
    if (await other.locator("#shell-drawer").isVisible()) await other.locator("#shell-drawer-close").click();
    await expect(cards(other)).toHaveCount(3);
    await stopRoot(other, 1, 2);

    await expect(stripRows(page)).toHaveCount(1);
    await expect(stripRows(page).locator(".pending-request-title")).toHaveText("Conversation 3");
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""))
      .toBe("Open Conversation 3, Smoke Agent");
    expect(await stripStatus(page).textContent()).toBe("");

    // Emptying the list falls back to the New conversation control.
    await stopRoot(other, 1, 1);
    await expect(strip(page)).toBeHidden();
    await expect.poll(() => page.evaluate(() => document.activeElement?.id ?? ""))
      .toBe("new-conversation");

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the strip stays hidden before the first roots snapshot and while unauthorized", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await stripServer();
  try {
    await page.goto(ctx.url);
    // Pre-authorization: built hidden, no skeleton, no placeholder copy.
    await expect(strip(page)).toBeHidden();
    await expect(strip(page)).toHaveAttribute("data-count", "0");
    await expect(stripRows(page)).toHaveCount(0);
    await expect(page.locator("#pending-requests-overflow")).toBeHidden();
    await openProject(page, ctx.url, ctx.project);
    await expect(strip(page)).toBeHidden();
  } finally { await ctx.dispose(); }
});
