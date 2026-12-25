// Round 3 item 18: the ≤600px phone layout — a fixed bottom tab bar instead
// of the left strip, one-row chat head behind an overflow menu, one-row
// composer actions, a legible bell badge and no horizontal page overflow.
import { expect, type Page } from "@playwright/test";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

const mobileServer = () => agentServer({
  configPrefix: "acp-mobile-layout-",
  projectPrefix: "acp-mobile-layout-project-",
  cleanup: false,
  agents: [{
    key: "smoke",
    displayName: "Smoke Agent",
    args: [SMOKE_AGENT],
    env: { SMOKE_OPTIONS: "1" },
  }],
});

type Ctx = Awaited<ReturnType<typeof mobileServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");

async function openMobileChat(page: Page, ctx: Ctx): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await openChat(page, ctx.server.url, ctx.project);
  await expect(composer(page)).toBeEnabled({ timeout: 30_000 });
  await composer(page).fill("hello phone layout");
  await composer(page).press("Enter");
  await expect(page.locator("#app .row.md", { hasText: "Smoke stream" }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-role='options-opener']")).toBeVisible({ timeout: 20_000 });
}

test("at 390 the bottom tab bar replaces the rail and the chat owns the viewport width", async ({ page }) => {
  const ctx = await mobileServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openMobileChat(page, ctx);
    const geometry = await page.evaluate(() => {
      const rect = (selector: string) => {
        const node = document.querySelector(selector);
        if (node === null) return null;
        const box = node.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, top: box.top, bottom: box.bottom, right: box.right };
      };
      const nav = document.querySelector("#shell-strip-nav") as HTMLElement;
      const shown = Array.from(nav.querySelectorAll<HTMLButtonElement>("button")).filter(button => {
        const box = button.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && getComputedStyle(button).display !== "none";
      });
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        nav: rect("#shell-strip-nav"),
        navPosition: getComputedStyle(nav).position,
        visibleIds: shown.map(button => button.id),
        rail: rect("#shell-rail"),
        chat: rect("#chat-region"),
        bar: rect("#app > [data-role='message-bar']"),
        composer: rect("#app .composer"),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(geometry.nav).not.toBeNull();
    expect(geometry.navPosition).toBe("fixed");
    expect(Math.round(geometry.nav!.bottom)).toBe(geometry.viewport.height);
    expect(Math.round(geometry.nav!.x)).toBe(0);
    expect(Math.round(geometry.nav!.width)).toBe(390);
    expect(Math.round(geometry.nav!.height)).toBeGreaterThanOrEqual(44);
    expect(geometry.visibleIds).toEqual(["strip-agents", "strip-running", "strip-files", "strip-projects", "strip-more"]);
    // The short labels are visible under the icons.
    await expect(page.locator("#shell-strip-nav")).toContainText("Running");
    await expect(page.locator("#shell-strip-nav")).toContainText("More");
    // No left strip: the rail has no box and the chat spans the viewport.
    expect(geometry.rail?.width ?? 0).toBe(0);
    expect(Math.round(geometry.chat!.x)).toBe(0);
    expect(Math.round(geometry.chat!.width)).toBe(390);
    // The message bar and the composer sit above the tab bar.
    expect(geometry.bar).not.toBeNull();
    expect(geometry.bar!.bottom).toBeLessThanOrEqual(geometry.nav!.top + 1);
    expect(geometry.composer!.bottom).toBeLessThanOrEqual(geometry.nav!.top + 1);
    expect(geometry.overflow).toBeLessThanOrEqual(0);

    // The header's More would repeat the tab bar's Projects and More: hidden.
    await expect(page.locator("#header-more")).toBeHidden();

    // The fifth tab opens the shared drawer menu.
    await page.locator("#strip-more").click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveText(["Settings", "Agent management", "Diagnostics", "Keyboard shortcuts"]);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await page.locator("#strip-more").click();
    await menu.getByRole("menuitem", { name: "Settings", exact: true }).click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await expect(page.locator("#shell-drawer")).toHaveAttribute("aria-label", "Settings");
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#shell-drawer")).toBeHidden();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("at 390 the chat head is one row behind one chat-actions menu", async ({ page }) => {
  const ctx = await mobileServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openMobileChat(page, ctx);
    const head = await page.locator("#chat-region-head").boundingBox();
    expect(head).not.toBeNull();
    expect(head!.height).toBeLessThanOrEqual(56);
    const titleBox = await page.locator("#chat-region-title").boundingBox();
    const chipBox = await page.locator("#chat-state-chip").boundingBox();
    const moreBox = await page.locator("#chat-head-more").boundingBox();
    expect(titleBox).not.toBeNull();
    expect(chipBox).not.toBeNull();
    expect(moreBox).not.toBeNull();
    expect(Math.abs((titleBox!.y + titleBox!.height / 2) - (chipBox!.y + chipBox!.height / 2))).toBeLessThanOrEqual(8);
    expect(Math.abs((chipBox!.y + chipBox!.height / 2) - (moreBox!.y + moreBox!.height / 2))).toBeLessThanOrEqual(8);
    expect(titleBox!.x).toBeLessThan(chipBox!.x);
    expect(chipBox!.x).toBeLessThan(moreBox!.x);
    await expect(page.locator("#chat-region-title")).toHaveCSS("text-overflow", "ellipsis");
    // No individual action buttons are visible in the mobile head.
    const visible = await page.locator("#chat-region-head button").evaluateAll(nodes =>
      nodes.filter(node => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && getComputedStyle(node).display !== "none";
      }).map(node => node.id),
    );
    expect(visible).toEqual(["chat-head-more"]);

    const more = page.locator("#chat-head-more");
    await more.click();
    const menu = page.locator("#chat-head-menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveText(["View options", "This chat", "Files", "End", "New", "Duplicate"]);

    // View options opens the shared View menu; Escape returns focus to the
    // visible overflow button, not the hidden eye toggle.
    await menu.getByRole("menuitem", { name: "View options", exact: true }).click();
    await expect(page.locator("#chat-view-menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#chat-view-menu")).toBeHidden();
    await expect(more).toBeFocused();

    // Files routes through the same handler and opens the Files drawer.
    await more.click();
    await menu.getByRole("menuitem", { name: "Files", exact: true }).click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await expect(page.locator("#shell-drawer")).toHaveAttribute("aria-label", "Files");
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#shell-drawer")).toBeHidden();

    // New routes through the same handler and shows the launcher.
    await more.click();
    await menu.getByRole("menuitem", { name: "New", exact: true }).click();
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("at 390 attach, options and send share one row; the bell badge stays legible", async ({ page }) => {
  const ctx = await mobileServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openMobileChat(page, ctx);
    const layout = await page.evaluate(() => {
      const box = (selector: string) => {
        const node = document.querySelector(selector);
        if (node === null) return null;
        const rect = node.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
      };
      return {
        card: box("#app .composer"),
        attach: box("[data-role='composer-attach']"),
        options: box("[data-role='options-opener']"),
        send: box("[data-role='composer-btn']"),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(layout.attach).not.toBeNull();
    expect(layout.options).not.toBeNull();
    expect(layout.send).not.toBeNull();
    expect(layout.card).not.toBeNull();
    const center = (b: { y: number; height: number }) => b.y + b.height / 2;
    expect(Math.abs(center(layout.attach!) - center(layout.options!))).toBeLessThanOrEqual(4);
    expect(Math.abs(center(layout.options!) - center(layout.send!))).toBeLessThanOrEqual(4);
    expect(layout.attach!.x).toBeLessThan(layout.options!.x);
    expect(layout.options!.right).toBeLessThanOrEqual(layout.send!.x);
    expect(layout.send!.right).toBeGreaterThan(layout.card!.x + layout.card!.width / 2);
    expect(layout.attach!.y + layout.attach!.height).toBeLessThanOrEqual(layout.card!.bottom + 1);
    expect(layout.send!.y + layout.send!.height).toBeLessThanOrEqual(layout.card!.bottom + 1);
    expect(layout.overflow).toBeLessThanOrEqual(0);

    // A pending permission raises the bell badge: 16px high, 11px text, and
    // fully inside the header band.
    await composer(page).fill("please permission");
    await composer(page).press("Enter");
    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    const badge = page.locator("#attention .acp-chip");
    await expect(badge).toHaveText("1");
    const measured = await page.evaluate(() => {
      const badgeEl = document.querySelector("#attention .acp-chip") as HTMLElement;
      const badgeBox = badgeEl.getBoundingClientRect();
      const headerBox = document.querySelector("#shell-header")!.getBoundingClientRect();
      return {
        width: badgeBox.width,
        height: badgeBox.height,
        fontSize: Number.parseFloat(getComputedStyle(badgeEl).fontSize),
        insideHeader: badgeBox.top >= headerBox.top - 0.5
          && badgeBox.bottom <= headerBox.bottom + 0.5
          && badgeBox.left >= 0
          && badgeBox.right <= window.innerWidth + 0.5,
      };
    });
    expect(measured.height).toBeGreaterThanOrEqual(16);
    expect(measured.width).toBeGreaterThanOrEqual(16);
    expect(measured.fontSize).toBeGreaterThanOrEqual(11);
    expect(measured.insideHeader).toBe(true);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
