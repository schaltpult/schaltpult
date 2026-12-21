// R2-3 (F1/F13/D3/D8): the refreshed chat head — one band at desktop, two at
// 390px, the state chip fed by the same projected word as the banner, the
// shared visibility pair re-parented into the View menu, and the neutral "End".
import { expect, type Page } from "@playwright/test";
import { basename, join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { expectNoStatus, expectStatusNot, statusLine } from "../support/messageBar";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


const smokeServer = () => agentServer({
  configPrefix: "acp-r2-head-",
  projectPrefix: "acp-r2-head-project-",
  cleanup: false,
  agents: [{ key: "smoke", displayName: "Smoke Agent", args: [SMOKE_AGENT] }],
});

type Ctx = Awaited<ReturnType<typeof smokeServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const railState = (page: Page) => page.locator("#running-region .card .card-state");
const stateChip = (page: Page) => page.locator("#chat-state-chip");
const viewToggle = (page: Page) => page.locator("#chat-view-toggle");
const viewMenu = (page: Page) => page.locator("#chat-view-menu");
const cards = (page: Page) => page.locator("#running-region .card");
const LOADING_CONVERSATION = "Loading conversation…";

async function prompt(page: Page, text: string): Promise<void> {
  await expect(composer(page)).toBeEnabled({ timeout: 30_000 });
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Start one more root of the same agent definition from the live shell. */
async function launchRoot(page: Page, expectedCards: number): Promise<void> {
  await page.locator("#new-conversation").click();
  await expect(page.locator("#launcher-agent")).toBeVisible();
  await page.locator("#launcher-agent").selectOption("smoke");
  await page.locator("#launcher-start").click();
  await expect(async () => {
    const consent = page.locator("#app .consent .btn-primary");
    if (await consent.count() > 0) await consent.click({ timeout: 2_000 }).catch(() => {});
    await expect(cards(page)).toHaveCount(expectedCards, { timeout: 1_000 });
  }).toPass({ timeout: 25_000 });
}

test("at 1440 the chat head is one band, the banner has no visible row, and the subtitle names only the current project's agent", async ({ page }) => {
  const ctx: Ctx = await smokeServer();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.server.url, ctx.project);
    await expect(railState(page)).toHaveText("Ready", { timeout: 30_000 });
    await expect(stateChip(page)).toHaveText("Ready");

    const geometry = await page.evaluate(() => {
      const head = document.getElementById("chat-region-head") as HTMLElement;
      const banner = document.querySelector("#chat-mount .banner") as HTMLElement | null;
      const title = document.querySelector("[data-role='banner-title']") as HTMLElement | null;
      const sub = document.querySelector("[data-role='banner-sub']") as HTMLElement | null;
      return {
        headHeight: head.getBoundingClientRect().height,
        bannerHeight: banner?.getBoundingClientRect().height ?? 0,
        titleDisplay: title === null ? "missing" : getComputedStyle(title).display,
        subDisplay: sub === null ? "missing" : getComputedStyle(sub).display,
      };
    });
    expect(geometry.headHeight, "one 44px band at 1440").toBeLessThanOrEqual(44);
    expect(geometry.bannerHeight, "the hidden banner contributes no row").toBeLessThanOrEqual(1);
    expect(geometry.titleDisplay).toBe("none");
    expect(geometry.subDisplay).toBe("none");
    // The renderer's state span stays in the DOM for the existing assertions.
    await expect(page.locator("[data-role='banner-state']")).toHaveCount(1);
    await expect(page.locator("[data-role='banner-state']")).toHaveText("Ready");

    await expect(page.locator("#chat-subtitle")).toBeVisible();
    await expect(page.locator("#chat-subtitle")).toContainText("Smoke Agent");
    // The conversation's project is the current project (already in the top bar): omit it.
    await expect(page.locator("#chat-subtitle")).not.toContainText(basename(ctx.project));
    await expect(page.locator("#chat-subtitle .chat-subtitle-project")).toBeHidden();
  } finally { await ctx.dispose(); }
});

test("at 390 the chat head stays one row behind the chat-actions menu", async ({ page }) => {
  const ctx: Ctx = await smokeServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(stateChip(page)).toHaveText("Ready", { timeout: 30_000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("#chat-region-head")).toBeVisible();
    const head = await page.locator("#chat-region-head").boundingBox();
    expect(head, "the head is laid out").not.toBeNull();
    expect(head!.height, "one row at ≤600px").toBeLessThanOrEqual(56);
    // Title + chip + the one overflow button share the row.
    const titleBox = await page.locator("#chat-region-title").boundingBox();
    const chipBox = await stateChip(page).boundingBox();
    const moreBox = await page.locator("#chat-head-more").boundingBox();
    expect(titleBox).not.toBeNull();
    expect(chipBox).not.toBeNull();
    expect(moreBox).not.toBeNull();
    expect(Math.abs((titleBox!.y + titleBox!.height / 2) - (chipBox!.y + chipBox!.height / 2))).toBeLessThanOrEqual(8);
    expect(Math.abs((chipBox!.y + chipBox!.height / 2) - (moreBox!.y + moreBox!.height / 2))).toBeLessThanOrEqual(8);
    expect(moreBox!.x).toBeGreaterThan(chipBox!.x);
    await expect(page.locator("#chat-actions")).toBeHidden();
    await expect(page.locator("#chat-subtitle")).toBeHidden();
  } finally { await ctx.dispose(); }
});

test("the View menu holds the shared toggles, changes both preferences and Escape restores focus", async ({ page }) => {
  const ctx: Ctx = await smokeServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await prompt(page, "corpus: view menu");
    await expect(page.locator("#app .row.thought")).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator("#app .row.tool")).toHaveCount(1);

    // The pair left the banner; the banner rows are hidden but the state
    // element is still the renderer's projection.
    await expect(page.locator("#chat-mount .banner [data-role='banner-controls']")).toHaveCount(0);
    await expect(page.locator("[data-role='banner-title']")).toBeHidden();
    await expect(page.locator("[data-role='banner-sub']")).toBeHidden();
    await expect(page.locator("[data-role='banner-state']")).toHaveCount(1);

    await expect(viewToggle(page)).toHaveAttribute("aria-label", "View options");
    await viewToggle(page).click();
    await expect(viewMenu(page)).toBeVisible();
    const option = (kind: string, mode: string) =>
      viewMenu(page).locator(`[data-role='visibility-option'][data-kind='${kind}'][data-mode='${mode}']`);
    const groups = viewMenu(page).locator("[data-role='visibility-group']");
    await expect(groups).toHaveCount(2);
    await expect(groups.nth(0)).toHaveAttribute("aria-label", "Reasoning");
    await expect(groups.nth(1)).toHaveAttribute("aria-label", "Tool calls");
    await expect(option("reasoning", "auto")).toHaveAttribute("aria-checked", "true");
    await expect(option("tool", "auto")).toHaveAttribute("aria-checked", "true");
    await expect(option("reasoning", "auto")).toBeFocused();

    // Reasoning: Collapsed folds every row; Show expands.
    await option("reasoning", "collapsed").click();
    await expect(option("reasoning", "collapsed")).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("#app .row.thought .thought-body")).toBeHidden();
    await option("reasoning", "show").click();
    await expect(option("reasoning", "show")).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("#app .row.thought .thought-body")).toBeVisible();

    // Tool calls: Collapsed folds, Show expands, Hide unmounts the tool row.
    await option("tool", "collapsed").click();
    await expect(page.locator("#app .row.tool .tool-body")).toBeHidden();
    await option("tool", "show").click();
    await expect(page.locator("#app .row.tool .tool-body")).toBeVisible();
    await option("tool", "hide").click();
    await expect(page.locator("#app .row.tool")).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(viewMenu(page)).toBeHidden();
    await expect(viewToggle(page)).toBeFocused();

    // Reopening shows the same checked modes.
    await viewToggle(page).click();
    await expect(viewMenu(page)).toBeVisible();
    await expect(option("reasoning", "show")).toHaveAttribute("aria-checked", "true");
    await expect(option("tool", "hide")).toHaveAttribute("aria-checked", "true");

    // BH-8: Tab out closes the menu and moves focus to the next control;
    // Shift+Tab closes it back onto the toggle.
    await page.keyboard.press("Tab");
    await expect(viewMenu(page)).toBeHidden();
    await expect(page.locator("#stop-chat")).toBeFocused();
    await viewToggle(page).click();
    await expect(viewMenu(page)).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(viewMenu(page)).toBeHidden();
    await expect(viewToggle(page)).toBeFocused();

    // R2-3 (F13): the transcript has a real top edge and the fade follows the
    // scroll position without colour carrying the cue.
    const middle = page.locator("#chat-mount .middle");
    const timeline = page.locator("#chat-mount [data-role='timeline']");
    await expect(timeline).toHaveCSS("border-top-width", "1px");
    await page.setViewportSize({ width: 1280, height: 420 });
    await middle.evaluate(el => {
      const scroller = el.querySelector("[data-role='timeline']") as HTMLElement;
      scroller.scrollTop = 64;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await expect(middle).toHaveAttribute("data-scrolled", "true");
    await expect.poll(() => middle.evaluate(el => getComputedStyle(el, "::before").opacity)).toBe("1");
    await middle.evaluate(el => {
      const scroller = el.querySelector("[data-role='timeline']") as HTMLElement;
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await expect(middle).toHaveAttribute("data-scrolled", "false");
  } finally { await ctx.dispose(); }
});

test("the View menu closes from its own toggle and survives a press on an inert label", async ({ page }) => {
  const ctx: Ctx = await smokeServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(viewToggle(page)).toBeVisible();

    // Open with the mouse (the first item takes focus), then press the toggle
    // again: the press must not move focus out and reopen the menu.
    await viewToggle(page).click();
    await expect(viewMenu(page)).toBeVisible();
    const firstOption = viewMenu(page).locator("[data-role='visibility-option']").first();
    await expect(firstOption).toBeFocused();
    await viewToggle(page).click();
    await expect(viewMenu(page)).toBeHidden();
    await expect(viewToggle(page)).toBeFocused();
    await page.waitForTimeout(200);
    await expect(viewMenu(page)).toBeHidden();

    // Pressing a group label (not focusable) must not close the menu, and an
    // item click still works afterwards.
    await viewToggle(page).click();
    await expect(viewMenu(page)).toBeVisible();
    await viewMenu(page).locator(".view-menu-group-label").first().click();
    await expect(viewMenu(page)).toBeVisible();
    const collapsed = viewMenu(page).locator("[data-role='visibility-option'][data-kind='reasoning'][data-mode='collapsed']");
    await collapsed.click();
    await expect(collapsed).toHaveAttribute("aria-checked", "true");

    // Tab and Shift+Tab still close it with natural focus movement.
    await page.keyboard.press("Tab");
    await expect(viewMenu(page)).toBeHidden();
    await expect(page.locator("#stop-chat")).toBeFocused();
    await viewToggle(page).click();
    await expect(viewMenu(page)).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(viewMenu(page)).toBeHidden();
    await expect(viewToggle(page)).toBeFocused();
  } finally { await ctx.dispose(); }
});

test("the state chip follows the rail card and Sending… clears when the turn is visibly underway", async ({ page }) => {
  const ctx: Ctx = await smokeServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(railState(page)).toHaveText("Ready", { timeout: 30_000 });
    await expect(stateChip(page)).toHaveText("Ready");

    // The permission prompt streams a row, then keeps the turn running while
    // the card waits — the one moment F1 called out.
    await prompt(page, "please permission");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 1." })).toBeVisible({ timeout: 30_000 });
    await expect(railState(page)).toHaveText("Needs input");
    await expect(stateChip(page)).toHaveText("Needs input");
    // The accepted receipt line yields to the visible turn.
    await expectStatusNot(page, "Sending…");

    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(railState(page)).toHaveText("Ready", { timeout: 30_000 });
    await expect(stateChip(page)).toHaveText("Ready");

    // A completed turn keeps the two surfaces equal too.
    await prompt(page, "please stream again");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 1." })).toHaveCount(2, { timeout: 30_000 });
    await expect(railState(page)).toHaveText("Ready", { timeout: 30_000 });
    await expect(stateChip(page)).toHaveText("Ready");
  } finally { await ctx.dispose(); }
});

// R2-4: the switch line is a pending fact, never a leftover. It must clear
// when the host confirms the presentation it was waiting for, and when another
// surface replaces the chat it was waiting on.
test("switching back to a Working conversation clears the pending-switch line", async ({ page }) => {
  const ctx: Ctx = await smokeServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(railState(page)).toHaveText("Ready", { timeout: 30_000 });
    // A holds its turn open, so the target chat is genuinely Working.
    await prompt(page, "hold this turn");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toBeVisible({ timeout: 30_000 });
    await expect(railState(page)).toHaveText("Working", { timeout: 30_000 });
    await expect(stateChip(page)).toHaveText("Working");

    // A second root starts and is presented; then the user switches back.
    await launchRoot(page, 2);
    await expect(page.locator("#stop-chat")).toBeVisible({ timeout: 30_000 });
    await expect(cards(page).nth(0).locator(".card-main")).toBeVisible();
    await cards(page).nth(0).locator(".card-main").click();

    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 1");
    await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live");
    await expect(stateChip(page)).toHaveText("Working");
    await expectStatusNot(page, LOADING_CONVERSATION);
    await expectNoStatus(page);
  } finally { await ctx.dispose(); }
});

test("the launcher and a fresh conversation never keep the pending-switch line", async ({ page }) => {
  const ctx: Ctx = await smokeServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(railState(page)).toHaveText("Ready", { timeout: 30_000 });
    await prompt(page, "hold this turn");
    await expect(railState(page)).toHaveText("Working", { timeout: 30_000 });

    // The launcher replaces the chat surface: no switch is pending there.
    await page.locator("#new-conversation").click();
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "launcher");
    await expectStatusNot(page, LOADING_CONVERSATION);
    await expectNoStatus(page);

    // A brand-new conversation is presented live from the launcher; its own
    // pending-switch line must clear on the confirmed presentation.
    await page.locator("#launcher-agent").selectOption("smoke");
    await page.locator("#launcher-start").click();
    await expect(async () => {
      const consent = page.locator("#app .consent .btn-primary");
      if (await consent.count() > 0) await consent.click({ timeout: 2_000 }).catch(() => {});
      await expect(cards(page)).toHaveCount(2, { timeout: 1_000 });
    }).toPass({ timeout: 25_000 });
    await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live", { timeout: 30_000 });
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 2");
    await expectStatusNot(page, LOADING_CONVERSATION);
    await expectNoStatus(page);
  } finally { await ctx.dispose(); }
});
