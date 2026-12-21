// R2-5 (F15/F11/F9/F10): the refreshed transcript rows. Real server + real
// Chromium; the reasoning card is measured against a collapsed tool row, the
// start-up stderr is one quiet row above the first prompt, the inline diff is
// the only review surface, and a settled permission is a one-line receipt.
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat, openProject, startAgent } from "./support/openChat";
import { decodePng, inkRows } from "./support/inkPixels";
import { test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

const ROWS_AGENT = join(process.cwd(), "test/browser/webapp/support/round2RowsAgent.ts");

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");

async function expandFinishedRun(page: Page): Promise<void> {
  const summary = page.locator("#app .tool-run-summary").first();
  await expect(summary).toBeVisible({ timeout: 20_000 });
  await summary.click();
}

const rowsServer = () => agentServer({
  configPrefix: "acp-rows-config-",
  projectPrefix: "acp-rows-project-",
  cleanup: false,
  agents: [{ key: "rows", displayName: "Rows Agent", args: [ROWS_AGENT], env: { NODE_NO_WARNINGS: "1" } }],
});

const permissionServer = () => agentServer({
  configPrefix: "acp-rows-perm-",
  projectPrefix: "acp-rows-perm-project-",
  cleanup: false,
  agents: [{ key: "smoke", displayName: "Smoke Agent", args: [SMOKE_AGENT] }],
});

test("reasoning matches a tool row, start-up stderr is one quiet row and the inline diff is the review surface", async ({ page }) => {
  const ctx = await rowsServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.server.url, ctx.project, "rows");
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("show the rows");
    await composer(page).press("Enter");
    await expect(page.locator("#app .tool-run-summary").first()).toBeVisible({ timeout: 20_000 });
    const editRow = page.locator("#app .row.tool").filter({ hasText: "Edit src/http/client.ts" });
    await expect(page.locator("#app .row.thought")).toHaveCount(1);

    // F15: the collapsed reasoning card is a tool-row peer.
    const heights = await page.evaluate(() => {
      const thought = document.querySelector("#app .row.thought") as HTMLElement;
      const tool = document.querySelector("#app .row.tool-run") as HTMLElement;
      return { thought: thought.getBoundingClientRect().height, tool: tool.getBoundingClientRect().height };
    });
    expect(Math.abs(heights.thought - heights.tool), `thought ${heights.thought}px vs tool ${heights.tool}px`).toBeLessThanOrEqual(1);

    // F11: one start-up row above the first prompt, with a tight gap.
    const startUp = page.locator("#app .row.stderr[data-stderr-startup='1']").first();
    await expect(startUp).toBeVisible();
    await expect(startUp.locator(".stderr-label")).toHaveText(/^Agent started · \d+ log lines?$/);
    const gap = await page.evaluate(() => {
      const head = document.querySelector("#app .row.stderr[data-stderr-startup='1']") as HTMLElement;
      const user = document.querySelector("#app .row.user") as HTMLElement;
      return {
        top: head.getBoundingClientRect().top - user.getBoundingClientRect().top,
        gap: user.getBoundingClientRect().top - head.getBoundingClientRect().bottom,
      };
    });
    expect(gap.top, "the start-up row precedes the first user message").toBeLessThan(0);
    expect(gap.gap, `gap ${gap.gap}px`).toBeLessThanOrEqual(16);
    expect(gap.gap).toBeGreaterThanOrEqual(0);

    // F9/D11: no Review diff button; the inline diff toggles in place.
    await expandFinishedRun(page);
    await expect(editRow).toBeVisible();
    await expect(editRow.locator(".review-diff")).toHaveCount(0);
    await editRow.locator(".tool-toggle").click();
    await expect(editRow).toHaveClass(/open/);
    const viewer = editRow.locator("[data-role='diff-viewer']");
    await expect(viewer).toHaveAttribute("data-state", "ready");
    await expect(viewer.locator(".diff-unified")).toBeVisible();
    const toggle = editRow.locator(".diff-view-mode");
    await expect(toggle).toHaveText("Side by side");
    await toggle.click();
    await expect(toggle).toHaveText("Unified");
    await expect(viewer.locator(".diff-unified")).toBeHidden();
    await expect(viewer.locator("[data-role='diff-side-new']")).toBeVisible();
    await expect(viewer.locator("[data-role='diff-side-new'] .diff-side-body"))
      .toContainText("Math.min(30_000, 2 ** attempt * 250)");
    // Side by side means side by side: both panes start on the same line.
    const oldBox = (await viewer.locator("[data-role='diff-side-old']").boundingBox())!;
    const newBox = (await viewer.locator("[data-role='diff-side-new']").boundingBox())!;
    expect(Math.abs(oldBox.y - newBox.y)).toBeLessThanOrEqual(1);
    expect(newBox.x).toBeGreaterThan(oldBox.x + oldBox.width - 1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the permission card leads with the kind icon and settles into a one-line receipt", async ({ page }) => {
  const ctx = await permissionServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await startAgent(page, "smoke");
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("please permission");
    await composer(page).press("Enter");
    const pending = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(pending).toBeVisible();
    await expect(pending.locator(".permission-head .acp-icon")).toHaveCount(1);
    await expect(pending).not.toContainText("(other)");
    await pending.getByRole("button", { name: "Allow", exact: true }).click();

    const settled = page.locator("#app .permission-card.frozen").filter({ hasText: "Smoke permission" }).first();
    await expect(settled).toBeVisible();
    await expect(settled.locator(".permission-receipt")).toContainText("Allowed");
    const height = await settled.evaluate(el => el.getBoundingClientRect().height);
    expect(height, `settled card is ${height}px`).toBeLessThanOrEqual(48);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

type ColumnEdge = { label: string; left: number; right: number };

async function columnEdges(page: Page): Promise<ColumnEdge[]> {
  return page.evaluate(() => {
    const shown = (el: Element) => {
      const style = getComputedStyle(el);
      return style.display !== "none" && style.visibility !== "hidden" && el.getClientRects().length > 0;
    };
    const edges = (selector: string, label: string) =>
      Array.from(document.querySelectorAll(selector)).filter(shown).map(el => {
        const rect = el.getBoundingClientRect();
        return { label, left: rect.left, right: rect.right };
      });
    return [
      ...edges(".composer[data-presentation='refreshed']", "composer"),
      ...edges("#app .row.tool", "tool"),
      ...edges("#app .row.thought", "thought"),
      ...edges("#app .row.md:not(.thought)", "markdown"),
    ];
  });
}

async function expectComposerColumn(page: Page, viewport: string): Promise<void> {
  await expect(page.locator("#app .row.tool").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#app .row.thought").first()).toBeVisible();
  await expect(page.locator("#app .row.md:not(.thought)").first()).toBeVisible();
  const edges = await columnEdges(page);
  const composer = edges.find(edge => edge.label === "composer");
  expect(composer, `composer card at ${viewport}`).toBeDefined();
  for (const label of ["tool", "thought", "markdown"]) {
    expect(edges.some(edge => edge.label === label), `${label} present at ${viewport}`).toBe(true);
  }
  for (const edge of edges) {
    expect(Math.abs(edge.left - composer!.left),
      `${edge.label} left ${edge.left} vs composer ${composer!.left} at ${viewport}`).toBeLessThanOrEqual(1);
    expect(Math.abs(edge.right - composer!.right),
      `${edge.label} right ${edge.right} vs composer ${composer!.right} at ${viewport}`).toBeLessThanOrEqual(1);
  }
}

test("the transcript rows share the composer's column at desktop and narrow widths", async ({ page }) => {
  const ctx = await rowsServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.server.url, ctx.project, "rows");
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("show the rows");
    await composer(page).press("Enter");
    await expandFinishedRun(page);
    await expectComposerColumn(page, "1440x900");

    await page.setViewportSize({ width: 390, height: 844 });
    await expectComposerColumn(page, "390x844");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the composer focus ring is inset so the bottom scroller cannot clip it", async ({ page }) => {
  const ctx = await rowsServer();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.server.url, ctx.project, "rows");
    await expect(composer(page)).toBeEnabled();
    await composer(page).focus();
    const ring = await page.evaluate(() => {
      const composer = document.querySelector(".composer[data-presentation='refreshed']") as HTMLElement;
      const bottom = composer.closest("[data-role='bottom']") as HTMLElement;
      const style = getComputedStyle(composer);
      const composerBox = composer.getBoundingClientRect();
      const bottomBox = bottom.getBoundingClientRect();
      return {
        focusWithin: composer.matches(":focus-within"),
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
        outlineOffset: Number.parseFloat(style.outlineOffset),
        composerLeft: composerBox.left,
        composerRight: composerBox.right,
        bottomLeft: bottomBox.left,
        bottomRight: bottomBox.right,
      };
    });
    expect(ring.focusWithin).toBe(true);
    expect(ring.outlineStyle).toBe("solid");
    expect(ring.outlineWidth).toBeGreaterThan(0);
    // The composer fills the bottom scroller; a non-negative offset would put
    // the ring inside the clipped overflow strip. The ring must be fully inset.
    expect(ring.composerLeft).toBeGreaterThanOrEqual(ring.bottomLeft - 0.5);
    expect(ring.composerRight).toBeLessThanOrEqual(ring.bottomRight + 0.5);
    expect(ring.outlineOffset).toBeLessThan(0);
    expect(ring.outlineOffset + ring.outlineWidth).toBeLessThanOrEqual(0);
  } finally { await ctx.dispose(); }
});

type ChipGeometry = {
  toggles: number[];
  chips: number[];
  elapsed: number[];
  diffStats: number;
};

async function chipGeometry(page: Page): Promise<ChipGeometry> {
  return page.evaluate(() => {
    const shown = (el: Element | null): el is Element => {
      if (el === null) return false;
      const style = getComputedStyle(el);
      return style.display !== "none" && style.visibility !== "hidden" && el.getClientRects().length > 0;
    };
    const right = (el: Element) => el.getBoundingClientRect().right;
    const rows = Array.from(document.querySelectorAll("#app .row.tool"));
    const diffStats = rows.flatMap(row => Array.from(row.querySelectorAll(".tool-diffstat"))).filter(shown);
    return {
      toggles: rows.map(row => right(row.querySelector(".tool-toggle")!)),
      chips: rows.flatMap(row => Array.from(row.querySelectorAll(".acp-chip")).filter(shown).map(right)),
      elapsed: Array.from(document.querySelectorAll("#app .row.thought .thought-elapsed")).filter(shown).map(right),
      diffStats: diffStats.length,
    };
  });
}

async function expectChipRightEdge(page: Page, viewport: string): Promise<void> {
  const geometry = await chipGeometry(page);
  // The rows agent emits two completed calls and one failed call.
  expect(geometry.toggles.length, `tool rows at ${viewport}`).toBeGreaterThanOrEqual(3);
  expect(geometry.diffStats, `diff-stat rows at ${viewport}`).toBeGreaterThanOrEqual(1);
  expect(geometry.toggles.length - geometry.diffStats, `diff-less rows at ${viewport}`).toBeGreaterThanOrEqual(1);
  // Only the failed row keeps a visible pill; finished rows hide their word.
  expect(geometry.chips.length, `visible attention chips at ${viewport}`).toBe(1);
  for (const toggle of geometry.toggles) {
    expect(Math.abs(geometry.chips[0]! - toggle),
      `chip right ${geometry.chips[0]} vs toggle right ${toggle} at ${viewport}`).toBeLessThanOrEqual(1);
  }
}

test("attention chips sit on the row's right edge; finished calls show none", async ({ page }) => {
  const ctx = await rowsServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.server.url, ctx.project, "rows");
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("show the rows");
    await composer(page).press("Enter");
    await expandFinishedRun(page);
    await expect(page.locator("#app .row.tool").filter({ hasText: "Edit src/http/client.ts" })).toBeVisible();
    await expectChipRightEdge(page, "1440x900");

    await page.setViewportSize({ width: 390, height: 844 });
    await expectChipRightEdge(page, "390x844");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("tool row titles paint descenders below the trimmed baseline and still ellipsize", async ({ page }) => {
  const ctx = await rowsServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.server.url, ctx.project, "rows");
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("show the rows");
    await composer(page).press("Enter");
    await expandFinishedRun(page);
    const editRow = page.locator("#app .row.tool").filter({ hasText: "Edit src/http/client.ts" });
    await expect(editRow).toBeVisible();
    const title = editRow.locator(".tool-target");
    await page.evaluate(() => document.fonts.ready);
    // p, g and y all descend below the alphabetic baseline.
    await title.evaluate(el => { el.textContent = "Edit src/http/client.ts — typing gyp"; });

    for (const density of ["compact", "comfortable"] as const) {
      await page.evaluate(value => { (document.getElementById("app") as HTMLElement).dataset.density = value; }, density);
      const rowBox = (await editRow.boundingBox())!;
      const titleBox = (await title.boundingBox())!;
      const raster = decodePng(await editRow.screenshot());
      const scaleY = raster.height / rowBox.height;
      // Skip the row's 1px top/bottom border so only the title column's ink is measured.
      const ink = inkRows(raster, rowBox, {
        x: titleBox.x,
        y: rowBox.y + 2,
        width: titleBox.width,
        height: rowBox.height - 4,
      });
      const baseline = (titleBox.y + titleBox.height - rowBox.y) * scaleY;
      expect(ink.max, `${density} density: descender ink must extend below the trimmed baseline`).toBeGreaterThan(baseline);
    }

    // A long title still drives the ellipsis from the same inline clip.
    await title.evaluate(el => {
      el.textContent = `Edit src/http/client.ts — typing gyp ${"and more path segments ".repeat(12)}`;
    });
    const ellipsis = await title.evaluate(el => {
      const style = getComputedStyle(el);
      return {
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        textOverflow: style.textOverflow,
        whiteSpace: style.whiteSpace,
      };
    });
    expect(ellipsis.scrollWidth).toBeGreaterThan(ellipsis.clientWidth);
    expect(ellipsis.textOverflow).toBe("ellipsis");
    expect(ellipsis.whiteSpace).toBe("nowrap");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
