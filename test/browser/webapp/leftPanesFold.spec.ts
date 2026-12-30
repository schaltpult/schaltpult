// Quiet fold toggles (Proposal B) in "This chat" and the Stage 2 folds of the
// left rail, in real Chromium: computed styles, keyboard, persistence, the
// four fold layouts, search/New beside a folded Chats pane, the narrow
// drawer, and two tabs merging their folds.
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { send } from "./support/composer";
import { joinRunningRoot, openChat, openProject } from "./support/openChat";
import { test } from "./support/serverHarness";
import { tokenColor } from "./support/styles";
import { SHORT } from "./support/timeouts";

test.describe.configure({ timeout: SHORT });

const scripted = (env: Record<string, string> = {}) => agentServer({
  configPrefix: "acp-left-fold-config-",
  projectPrefix: "acp-left-fold-project-",
  cleanup: true,
  agents: [{
    key: "v2", displayName: "V2 Agent", protocol: "v2",
    args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")], env: { ACP_V2_AGENT_CHILD: "1", ...env },
  }],
});

const agentsToggle = (page: Page) => page.locator("#agents-heading .fold-toggle");
const runningToggle = (page: Page) => page.locator("#running-heading .fold-toggle");
const rail = (page: Page) => page.locator("#shell-rail");

type RegionBox = { y: number; height: number; bottom: number };

async function regionBox(page: Page, selector: string): Promise<RegionBox> {
  return page.locator(selector).evaluate(el => {
    const rect = el.getBoundingClientRect();
    return { y: rect.y, height: rect.height, bottom: rect.bottom };
  });
}

async function railBox(page: Page): Promise<RegionBox> {
  return regionBox(page, "#shell-rail");
}

async function openWideChat(page: Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openChat(page, ctx.server.url, ctx.project, "v2");
}

test("a This chat toggle is one quiet full-width disclosure row, with keyboard, hover and focus-visible evidence", async ({ page }) => {
  const ctx = await scripted();
  try {
    await openWideChat(page, ctx);
    await send(page, "please background-list");
    const section = page.locator("#chat-sidebar [data-section='running']");
    const toggle = section.locator(".fold-toggle");
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-label", "Running");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(section.locator(".chat-sidebar-body")).toBeVisible();

    const rest = await toggle.evaluate(el => {
      const style = getComputedStyle(el);
      const label = el.querySelector<HTMLElement>(".fold-toggle-label")!;
      const chevron = el.querySelector<SVGElement>("svg")!;
      const fact = el.querySelector<HTMLElement>(".chat-sidebar-fact")!;
      const button = el.getBoundingClientRect();
      const labelRect = label.getBoundingClientRect();
      const chevronRect = chevron.getBoundingClientRect();
      const factRect = fact.getBoundingClientRect();
      const sectionRect = el.closest(".chat-sidebar-section")!.getBoundingClientRect();
      const labelStyle = getComputedStyle(label);
      return {
        appearance: style.appearance,
        borderWidths: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
        borderStyle: style.borderTopStyle,
        borderRadius: style.borderRadius,
        background: style.backgroundColor,
        boxShadow: style.boxShadow,
        paddingTop: style.paddingTop,
        paddingBottom: style.paddingBottom,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
        color: style.color,
        height: button.height,
        width: button.width,
        right: button.right,
        sectionWidth: sectionRect.width,
        labelWeight: labelStyle.fontWeight,
        labelSize: labelStyle.fontSize,
        labelLeft: labelRect.left,
        chevronLeft: chevronRect.left,
        chevronColor: getComputedStyle(chevron).color,
        chevronCenter: chevronRect.top + chevronRect.height / 2,
        labelCenter: labelRect.top + labelRect.height / 2,
        factLeft: factRect.left,
        factRight: factRect.right,
        factText: fact.textContent,
      };
    });
    expect(rest.appearance).toBe("none");
    expect(rest.borderWidths).toEqual(["0px", "0px", "0px", "0px"]);
    expect(rest.borderStyle).toBe("none");
    expect(rest.borderRadius).toBe("0px");
    expect(rest.background).toBe("rgba(0, 0, 0, 0)");
    expect(rest.boxShadow).toBe("none");
    expect(parseFloat(rest.paddingTop)).toBe(0);
    expect(parseFloat(rest.paddingBottom)).toBe(0);
    expect(parseFloat(rest.paddingLeft)).toBeGreaterThan(0);
    expect(rest.paddingLeft).toBe(rest.paddingRight);
    expect(rest.height).toBeGreaterThanOrEqual(27);
    expect(rest.height).toBeLessThanOrEqual(29);
    expect(rest.width).toBeGreaterThanOrEqual(rest.sectionWidth);
    expect(rest.labelWeight).toBe("600");
    expect(rest.labelSize).toBe("14px");
    expect(rest.chevronLeft).toBeLessThan(rest.labelLeft);
    expect(Math.abs(rest.chevronCenter - rest.labelCenter)).toBeLessThan(2);
    expect(rest.chevronColor).toBe(await tokenColor(page, "--acp-text-2"));
    expect(rest.factText).toBe("2");
    expect(rest.factLeft).toBeGreaterThan(rest.labelLeft);
    expect(rest.factLeft).toBeGreaterThan(rest.width / 2);
    expect(rest.right - rest.factRight).toBeCloseTo(parseFloat(rest.paddingRight), 0);

    const hoverBackground = await tokenColor(page, "--acp-surface-2");
    const focusColor = await tokenColor(page, "--acp-focus");
    await toggle.hover();
    await expect.poll(async () => toggle.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(hoverBackground);
    const hover = await toggle.evaluate(el => ({
      background: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color,
    }));
    expect(hover.background).not.toBe(rest.background);
    expect(hover.color).toBe(rest.color);
    expect(hover.color).not.toBe(focusColor);
    await page.mouse.move(1000, 650);

    // Keyboard focus draws the inset ring; Enter/Space toggle and retain focus.
    await toggle.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(toggle).toBeFocused();
    const focus = await toggle.evaluate(el => {
      const style = getComputedStyle(el);
      return {
        visible: el.matches(":focus-visible"),
        width: style.outlineWidth,
        style: style.outlineStyle,
        offset: style.outlineOffset,
        color: style.outlineColor,
      };
    });
    expect(focus.visible).toBe(true);
    expect(focus.width).toBe("2px");
    expect(focus.style).toBe("solid");
    expect(focus.offset).toBe("-2px");
    expect(focus.color).toBe(focusColor);
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(section.locator(".chat-sidebar-body")).toBeHidden();
    await expect(toggle).toBeFocused();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(section.locator(".chat-sidebar-body")).toBeVisible();
    await expect(toggle).toBeFocused();

    // The whole row is the hit area: a click on the fact at the right edge toggles.
    await section.locator(".chat-sidebar-fact").click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(section.locator(".chat-sidebar-body")).toBeHidden();
    await toggle.click({ position: { x: 4, y: 14 } });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  } finally {
    await ctx.dispose();
  }
});

test("folds the Agents and Chats headings by mouse and keyboard, keeps focus, and persists both across reload", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "split");
    await expect(agentsToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(runningToggle(page)).toHaveAttribute("aria-expanded", "true");

    await agentsToggle(page).click();
    await expect(agentsToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(agentsToggle(page)).toBeFocused();
    await expect(page.locator("#agents-body")).toBeHidden();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "agents-folded");

    await runningToggle(page).focus();
    await page.keyboard.press("Enter");
    await expect(runningToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(runningToggle(page)).toBeFocused();
    await expect(page.locator("#running-body")).toBeHidden();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "both-folded");
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.folds"))).toBe(JSON.stringify(["agents", "chats"]));

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "both-folded");
    await expect(agentsToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(runningToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#agents-body")).toBeHidden();
    await expect(page.locator("#running-body")).toBeHidden();

    await runningToggle(page).focus();
    await page.keyboard.press("Space");
    await expect(runningToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(runningToggle(page)).toBeFocused();
    await expect(page.locator("#running-body")).toBeVisible();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "agents-folded");
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.folds"))).toBe(JSON.stringify(["agents"]));
  } finally {
    await ctx.dispose();
  }
});

test("ignores absent, unknown and corrupt stored fold ids", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, ctx.server.url, ctx.project);
    await page.evaluate(() => localStorage.setItem("schaltpult.folds", JSON.stringify(["agents", "not-a-region"])));
    await page.reload();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "agents-folded");
    await expect(agentsToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(runningToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#agents-body")).toBeHidden();
    await expect(page.locator("#running-body")).toBeVisible();

    await page.evaluate(() => localStorage.setItem("schaltpult.folds", JSON.stringify(["unknown-only"])));
    await page.reload();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "split");
    await expect(agentsToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(runningToggle(page)).toHaveAttribute("aria-expanded", "true");

    await page.evaluate(() => localStorage.removeItem("schaltpult.folds"));
    await page.reload();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "split");
  } finally {
    await ctx.dispose();
  }
});

test("gives every fold state its own geometry, hides the split, and lets the expanded pane take the freed height", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const railRect = await railBox(page);
    const split = page.locator("#rail-split");
    await expect(split).toBeVisible();

    const expandedAgents = await regionBox(page, "#agents-region");
    const expandedRunning = await regionBox(page, "#running-region");
    expect(expandedAgents.y).toBeCloseTo(railRect.y, 0);
    expect(expandedRunning.y).toBeGreaterThan(expandedAgents.bottom - 1);
    expect(expandedRunning.bottom).toBeCloseTo(railRect.bottom, 0);

    // Agents folded: Agents shrinks to its heading; Running takes the freed height.
    await agentsToggle(page).click();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "agents-folded");
    await expect(split).toBeHidden();
    await expect(page.locator("#agents-body")).toBeHidden();
    await expect(page.locator("#running-body")).toBeVisible();
    const agentsFolded = await regionBox(page, "#agents-region");
    const runningWithAgentsFolded = await regionBox(page, "#running-region");
    expect(agentsFolded.height).toBeLessThan(expandedAgents.height);
    expect(agentsFolded.height).toBeLessThan(60);
    expect(runningWithAgentsFolded.height).toBeGreaterThan(expandedRunning.height);
    expect(runningWithAgentsFolded.y).toBeLessThan(expandedRunning.y);
    expect(runningWithAgentsFolded.bottom).toBeCloseTo(railRect.bottom, 0);

    // Restore, then fold Running (the stored "chats" id).
    await agentsToggle(page).click();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "split");
    await expect(split).toBeVisible();
    await runningToggle(page).click();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "chats-folded");
    await expect(split).toBeHidden();
    await expect(page.locator("#running-body")).toBeHidden();
    await expect(page.locator("#agents-body")).toBeVisible();
    const agentsWithRunningFolded = await regionBox(page, "#agents-region");
    const runningFolded = await regionBox(page, "#running-region");
    expect(runningFolded.height).toBeLessThan(60);
    expect(runningFolded.bottom).toBeCloseTo(railRect.bottom, 0);
    expect(agentsWithRunningFolded.height).toBeGreaterThan(expandedAgents.height);
    expect(agentsWithRunningFolded.bottom).toBeCloseTo(runningFolded.y, 0);

    // Both folded: two headings at the top, the split hidden, the rest empty.
    await agentsToggle(page).click();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "both-folded");
    await expect(split).toBeHidden();
    await expect(page.locator("#agents-body")).toBeHidden();
    await expect(page.locator("#running-body")).toBeHidden();
    const bothAgents = await regionBox(page, "#agents-region");
    const bothRunning = await regionBox(page, "#running-region");
    expect(bothAgents.y).toBeCloseTo(railRect.y, 0);
    expect(bothAgents.height).toBeLessThan(60);
    expect(bothRunning.y).toBeCloseTo(bothAgents.bottom, 0);
    expect(bothRunning.height).toBeLessThan(60);
    expect(railRect.bottom - bothRunning.bottom).toBeGreaterThan(100);
    await expect(page.locator("#agents-heading")).toBeVisible();
    await expect(page.locator("#running-heading")).toBeVisible();
  } finally {
    await ctx.dispose();
  }
});

test("keeps the stored agentsHeight and restores the same split after folding and unfolding", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.addInitScript(() => sessionStorage.setItem("schaltpult.shell.agentsHeight", "360"));
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const split = page.locator("#rail-split");
    await expect(split).toHaveAttribute("aria-valuenow", "360");
    const baselineAgents = await regionBox(page, "#agents-region");
    const baselineRunning = await regionBox(page, "#running-region");
    expect(Math.round(baselineAgents.height)).toBe(360);

    await agentsToggle(page).click();
    await expect(split).toBeHidden();
    expect(await page.evaluate(() => sessionStorage.getItem("schaltpult.shell.agentsHeight"))).toBe("360");
    await runningToggle(page).click();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "both-folded");
    expect(await page.evaluate(() => sessionStorage.getItem("schaltpult.shell.agentsHeight"))).toBe("360");

    await agentsToggle(page).click();
    await runningToggle(page).focus();
    await page.keyboard.press("Space");
    await expect(runningToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "split");
    await expect(split).toBeVisible();
    await expect(split).toHaveAttribute("aria-valuenow", "360");
    expect(await page.evaluate(() => sessionStorage.getItem("schaltpult.shell.agentsHeight"))).toBe("360");
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#app")!).getPropertyValue("--agents-height").trim())).toBe("360px");
    const restoredAgents = await regionBox(page, "#agents-region");
    const restoredRunning = await regionBox(page, "#running-region");
    expect(restoredAgents.height).toBeCloseTo(baselineAgents.height, 0);
    expect(restoredRunning.height).toBeCloseTo(baselineRunning.height, 0);
  } finally {
    await ctx.dispose();
  }
});

test("search and New work while Chats is folded, the saved fold stays chats, and closing search restores the fold", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await runningToggle(page).click();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "chats-folded");
    await expect(page.locator("#running-body")).toBeHidden();
    const foldedHeight = (await regionBox(page, "#running-region")).height;
    const foldedY = (await regionBox(page, "#running-region")).y;
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.folds"))).toBe(JSON.stringify(["chats"]));

    // Search lives outside the hidden body; the Running region expands for it.
    const searchButton = page.locator("#running-search");
    await searchButton.click();
    const searchRow = page.locator("#running-search-row");
    const searchInput = page.locator("#running-search-input");
    await expect(searchRow).toBeVisible();
    await expect(searchInput).toBeVisible();
    await expect(page.locator("#running-body")).toBeHidden();
    const openHeight = (await regionBox(page, "#running-region")).height;
    const openY = (await regionBox(page, "#running-region")).y;
    expect(openHeight).toBeGreaterThan(foldedHeight);
    expect(openY).toBeLessThanOrEqual(foldedY);
    await searchInput.fill("V2");
    const results = page.locator("#running-search-results");
    await expect(results).toBeVisible();
    await expect(results.locator(".search-result").first()).toBeVisible();
    await expect(results).toBeInViewport();
    await expect(page.locator("#running-search-status")).not.toHaveText("");
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.folds"))).toBe(JSON.stringify(["chats"]));
    await expect(runningToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#running-body")).toBeHidden();

    // Closing search puts the folded layout back without changing storage.
    await page.locator("#running-search-close").click();
    await expect(searchRow).toBeHidden();
    await expect(results).toBeHidden();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "chats-folded");
    await expect(page.locator("#running-body")).toBeHidden();
    const restoredHeight = (await regionBox(page, "#running-region")).height;
    expect(restoredHeight).toBeLessThan(openHeight - 100);
    expect(restoredHeight).toBeLessThan(foldedHeight + 40);
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.folds"))).toBe(JSON.stringify(["chats"]));

    // New still opens the launcher beside a folded Running pane.
    await page.locator("#running-new").click();
    await expect(page.locator('[data-role="launcher"]')).toBeVisible();
    await expect(page.locator("#launcher-agent")).toBeVisible();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "chats-folded");
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.folds"))).toBe(JSON.stringify(["chats"]));
  } finally {
    await ctx.dispose();
  }
});

test("at narrow width the drawer ignores stored folds and shows the real body with no toggle", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 480, height: 900 });
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.evaluate(() => localStorage.setItem("schaltpult.folds", JSON.stringify(["agents", "chats"])));
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await expect(rail(page)).toHaveAttribute("data-collapsed", "true");
    await expect(agentsToggle(page)).toBeHidden();
    await expect(runningToggle(page)).toBeHidden();

    await page.locator("#strip-running").click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    const drawerRunning = page.locator("#shell-drawer #running-region");
    await expect(drawerRunning).toBeVisible();
    await expect(page.locator("#shell-drawer #running-heading .fold-toggle")).toBeHidden();
    await expect(page.locator("#shell-drawer #running-body")).toBeVisible();
    await expect(page.locator("#shell-drawer #running-body [data-role='running-card']")).toBeVisible();
    expect(await drawerRunning.getAttribute("data-folded")).not.toBe("true");
    const runningBox = await regionBox(page, "#shell-drawer #running-region");
    const headBox = await regionBox(page, "#shell-drawer #running-heading");
    expect(runningBox.height).toBeGreaterThan(headBox.height + 40);
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#shell-drawer")).toBeHidden();

    await page.locator("#strip-agents").click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await expect(page.locator("#shell-drawer #agents-heading .fold-toggle")).toBeHidden();
    await expect(page.locator("#shell-drawer #agents-body")).toBeVisible();
    await expect(page.locator("#shell-drawer #agents-body")).not.toBeEmpty();
    await expect(page.locator("#shell-drawer #agents-region")).not.toHaveAttribute("data-folded", "true");
  } finally {
    await ctx.dispose();
  }
});

test("two tabs folding different left panes merge into one stored set", async ({ page, context }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const other = await context.newPage();
    await other.setViewportSize({ width: 1280, height: 720 });
    await joinRunningRoot(other, ctx, { closeDrawer: true });
    await expect(rail(other)).toHaveAttribute("data-pane-layout", "split");

    await agentsToggle(page).click();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "agents-folded");
    await runningToggle(other).click();
    // The second tab reads the merged stored set before toggling, so it shows both.
    await expect(rail(other)).toHaveAttribute("data-pane-layout", "both-folded");
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "agents-folded");
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.folds"))).toBe(JSON.stringify(["agents", "chats"]));

    await other.close();
    await page.reload();
    await expect(rail(page)).toHaveAttribute("data-pane-layout", "both-folded");
    await expect(agentsToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(runningToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#agents-body")).toBeHidden();
    await expect(page.locator("#running-body")).toBeHidden();
  } finally {
    await ctx.dispose();
  }
});
