// 56-05 (SUB-04, SUB-14, AC-05/AC-06/AC-09): the nested overview, Find and
// Next in real Chromium against the real built server and bundle. Branches and
// idle groups toggle from host snapshots, Find reaches a child behind a
// collapsed branch, the exact rollups ride the parent card, Next presents a
// child owner, and every navigation path is zero-ACP at 240/320/480px.
// No DOM stubs, no route interception.
import { designationFor } from "../support/copy.js";
import { expect, type Page } from "@playwright/test";
import { sentFrames, type WireFrame } from "./support/frames";
import { test } from "./support/serverHarness";
import { openRoot } from "./support/childPage";
import { startSubagentServer } from "./support/subagentServer";
import { typePrompt } from "./support/composer";
import { SLOW } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SLOW });

function childServer() {
  return startSubagentServer({ prefix: "acp-child-nested", release: true });
}


/** Navigation plus the per-tab host-state commands a child display emits
 *  (UI-SPEC §6.3, 56-12 read ack and 56-13 viewport): nothing else may be sent. */
const NAVIGATION_COMMANDS = new Set([
  "overview/toggle-expand",
  "overview/toggle-idle-group",
  "overview/select-child",
  "overview/activate",
  "overview/next-input",
  "child/select",
  "child/viewport",
  "roots/ack",
]);

const card = (page: Page) => page.locator("#running-region [data-role='running-card']").first();
const childRow = (page: Page, title: string) =>
  card(page).locator("[data-role='card-children'] [data-role='child-row']").filter({
    has: page.locator("[data-role='child-title']", { hasText: new RegExp(`^${title.replace(/[()]/g, "\\$&")}$`) }),
  });
const allChildRows = (page: Page) => card(page).locator("[data-role='card-children'] [data-role='child-row'][data-child-id]");

const navigationLines = (lines: readonly string[]): string[] =>
  lines.filter(line => line.startsWith("session-new")
    || line.startsWith("session-load")
    || line.startsWith("session-resume")
    || line.startsWith("prompt-start"));


/** Walk the shipped roving chain from the card main to one visible row. */
async function focusRow(page: Page, title: string): Promise<void> {
  await card(page).locator("[data-role='card-main']").focus();
  const target = childRow(page, title).locator("[data-role='child-row-main']");
  for (let step = 0; step < 20; step += 1) {
    await page.keyboard.press("ArrowDown");
    if (await target.evaluate(el => el === document.activeElement).catch(() => false)) return;
  }
  throw new Error(`the roving chain never reached the ${title} row`);
}

test("branch and idle-group disclosure, rollup-free nesting and keyboard navigation stay host-owned", async ({ page }) => {
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const consoleErrors: string[] = [];
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await typePrompt(page, "child:many:6");
    await expect(allChildRows(page)).toHaveCount(8, { timeout: 30_000 });
    for (const title of ["Planner", "Reader", "Editor"]) {
      await expect(childRow(page, title)).toBeVisible();
    }
    for (const title of ["Scribe", "Archivist", "Wanderer"]) {
      await expect(childRow(page, title)).toBeHidden();
    }
    // Groups start collapsed: one row per immediate parent, exact host label.
    const planGroup = childRow(page, "Inactive subagents (2)");
    await expect(planGroup).toBeVisible();
    await expect(childRow(page, "Scribe")).toBeHidden();
    await expect(childRow(page, "Wanderer")).toBeHidden();

    const markersBefore = navigationLines(await ctx.markerLines()).length;
    // A user collapse hides the branch; the row DOM identity is retained.
    await childRow(page, "Reader").evaluate(el => { el.setAttribute("data-probe", "kept"); });
    await focusRow(page, "Planner");
    const navigationFrom = sent.length;
    await page.keyboard.press("ArrowLeft");
    await expect(childRow(page, "Reader")).toBeHidden({ timeout: 15_000 });
    await expect(childRow(page, "Planner")).toBeHidden();
    await expect(childRow(page, "Editor")).toBeHidden();
    await expect(childRow(page, "Reader")).toHaveAttribute("data-probe", "kept");
    // The card disclosure targets real branches only: with the only branch
    // collapsed it re-expands it (a group row is never a branch target).
    await expect(card(page).locator("[data-role='card-disclosure']")).toHaveAttribute("aria-expanded", "false");
    await card(page).locator("[data-role='card-disclosure']").click();
    await expect(childRow(page, "Reader")).toBeVisible({ timeout: 15_000 });
    await expect(card(page).locator("[data-role='card-disclosure']")).toHaveAttribute("aria-expanded", "true");

    // The idle group's own disclosure shows exactly its grouped rows.
    const groupDisclosure = planGroup.locator("[data-role='child-row-disclosure']");
    // The disclosure uses the Agents pane's 16x16 chevron box; the row's own
    // main button remains the larger toggle target.
    const groupTarget = planGroup.locator("[data-role='child-row-disclosure']");
    await expect(groupTarget).toHaveCSS("width", "16px");
    await expect(groupTarget).toHaveCSS("height", "16px");
    const groupBox = await groupTarget.boundingBox();
    expect(groupBox).not.toBeNull();
    expect(groupBox!.width).toBe(16);
    expect(groupBox!.height).toBe(16);
    await expect(groupDisclosure).toHaveAttribute("aria-expanded", "false");
    await groupDisclosure.click();
    await expect(groupDisclosure).toHaveAttribute("aria-expanded", "true", { timeout: 15_000 });
    await expect(childRow(page, "Scribe")).toBeVisible();
    await expect(childRow(page, "Archivist")).toBeVisible();
    await expect(childRow(page, "Wanderer")).toBeHidden();
    await groupDisclosure.click();
    await expect(childRow(page, "Scribe")).toBeHidden({ timeout: 15_000 });

    // The same group toggles from the roving keyboard chain.
    await focusRow(page, "Inactive subagents (2)");
    await page.keyboard.press("ArrowRight");
    await expect(groupDisclosure).toHaveAttribute("aria-expanded", "true", { timeout: 15_000 });
    // A snapshot patch repositions rows, so the roving focus is re-acquired
    // before the collapsing key press (the same arrow chain the user walks).
    await focusRow(page, "Inactive subagents (2)");
    await page.keyboard.press("ArrowLeft");
    await expect(childRow(page, "Scribe")).toBeHidden({ timeout: 15_000 });

    // Narrow rails: no horizontal page scroll at any of the three widths with
    // the depth-3 branch still expanded, and the rows stay reachable.
    for (const width of [240, 320, 480]) {
      await page.setViewportSize({ width, height: 900 });
      // <=600px hosts the running region in the strip drawer; open it only
      // when it is closed, so a second click can never toggle it shut.
      if (await page.locator("#shell-drawer").isHidden()) await page.locator("#strip-running").click();
      await expect(page.locator("#shell-drawer")).toBeVisible({ timeout: 10_000 });
      await expect(card(page)).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
      await expect(card(page).locator("[data-role='card-disclosure']")).toBeVisible();
      const disclosureBox = await card(page).locator("[data-role='card-disclosure']").boundingBox();
      expect(disclosureBox).not.toBeNull();
      expect(disclosureBox!.x).toBeGreaterThanOrEqual(0);
      expect(disclosureBox!.x + disclosureBox!.width).toBeLessThanOrEqual(width);
      // Every disclosed action stays reachable through the shipped roving chain.
      await focusRow(page, "Editor");
      await expect(childRow(page, "Editor").locator("[data-role='child-row-main']")).toBeFocused();
    }
    // Return the section to the rail before the wide keyboard case.
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#shell-drawer")).toBeHidden();
    await page.setViewportSize({ width: 900, height: 800 });

    // Keyboard: ArrowDown/ArrowUp move among visible rows, Enter activates.
    await focusRow(page, "Reader");
    // The chain is announcement order: Reader → the idle-group row → Editor.
    await page.keyboard.press("ArrowDown");
    await expect(childRow(page, "Inactive subagents (2)").locator("[data-role='child-row-main']")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(childRow(page, "Editor").locator("[data-role='child-row-main']")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(childRow(page, "Reader").locator("[data-role='child-row-main']")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-role='child-designation']")).toHaveText(designationFor("Reader"), { timeout: 15_000 });

    // Purity: no new ACP session navigation, and only navigation commands.
    expect(navigationLines(await ctx.markerLines()).length).toBe(markersBefore);
    const commands = sent.slice(navigationFrom)
      .map(frame => frame.command)
      .filter((command): command is string => typeof command === "string");
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) expect(NAVIGATION_COMMANDS).toContain(command);
    expect(consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("Find reaches a child behind a collapsed branch and the host reveals the path", async ({ page }) => {
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  try {
    await openRoot(page, ctx);
    await typePrompt(page, "child:many:6");
    await expect(allChildRows(page)).toHaveCount(8, { timeout: 30_000 });

    const markersBefore = navigationLines(await ctx.markerLines()).length;
    // Collapse the containing branch from the roving keyboard chain.
    await focusRow(page, "Planner");
    const navigationFrom = sent.length;
    await page.keyboard.press("ArrowLeft");
    await expect(childRow(page, "Editor")).toBeHidden({ timeout: 15_000 });

    // Find is a snapshot projection: the hidden child is still a hit.
    await page.locator("#running-search").click();
    await expect(page.locator("#running-search-row")).toBeVisible();
    await page.locator("#running-search-input").fill("Editor");
    const childHit = page.locator("#running-search-results .search-result[data-kind='child']");
    await expect(childHit).toHaveCount(1);
    await expect(childHit.locator(".search-result-title")).toHaveText("Editor");
    await expect(childHit.locator(".search-result-meta")).toHaveText("Planner › Reader › Editor");
    await expect(page.locator("#running-search-status")).toHaveText("1 conversation matches");

    await childHit.click();
    await expect(page.locator("[data-role='child-designation']")).toHaveText(designationFor("Editor"), { timeout: 15_000 });
    // The host revealed the whole path: every ancestor row and the child row.
    await expect(childRow(page, "Planner")).toBeVisible();
    await expect(childRow(page, "Reader")).toBeVisible();
    await expect(childRow(page, "Editor")).toBeVisible();

    // Returning to the root re-hides the branch: the reveal wrote no collapse.
    await page.locator("[data-role='child-breadcrumb'] [data-role='crumb']").first().click();
    await expect(page.locator("[data-role='child-designation']")).toHaveCount(0, { timeout: 15_000 });
    await expect(childRow(page, "Editor")).toBeHidden({ timeout: 15_000 });

    // Find and the activation sent local navigation intents only.
    const commands = sent.slice(navigationFrom)
      .map(frame => frame.command)
      .filter((command): command is string => typeof command === "string");
    for (const command of commands) expect(NAVIGATION_COMMANDS).toContain(command);
    expect(commands).toContain("overview/select-child");
    expect(navigationLines(await ctx.markerLines()).length).toBe(markersBefore);
  } finally {
    await ctx.dispose();
  }
});

test("two pending children roll up exactly and Next presents each child owner", async ({ page }) => {
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const consoleErrors: string[] = [];
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await typePrompt(page, "child:permission");
    // Two unanswered child requests ride the parent card; the root's own card
    // state is untouched (a child request never claims the root issued it).
    await expect(card(page).locator("[data-role='card-descendant']")).toHaveText("2 subagents need input", { timeout: 30_000 });
    await expect(card(page).locator("[data-role='card-state']")).not.toHaveText("Needs input");

    const markersBefore = navigationLines(await ctx.markerLines()).length;
    // The counts line is effective needs-input, so the shared Next is offered.
    const next = page.locator("#running-region [data-role='overview-next-input']");
    await expect(next).toBeVisible();
    const navigationFrom = sent.length;
    const designation = page.locator("[data-role='child-designation']");
    await expect(designation).toBeHidden();
    const visited: string[] = [];
    let previous = "";
    for (let i = 0; i < 3; i += 1) {
      await next.click();
      // Wait for the host's next presentation to CHANGE the frame, so a stale
      // designation can never be mistaken for the newly presented owner.
      await expect.poll(async () => (await designation.textContent()) ?? "", { timeout: 15_000 })
        .not.toBe(previous);
      previous = (await designation.textContent()) ?? "";
      visited.push(previous);
    }
    expect(visited.every(text => text.startsWith("Subagent · "))).toBe(true);
    expect(new Set(visited).size).toBe(2);
    expect(visited[0]).toBe(visited[2]);

    // Two genuinely unanswered requests: only navigation commands were sent.
    const commands = sent.slice(navigationFrom)
      .map(frame => frame.command)
      .filter((command): command is string => typeof command === "string");
    expect(commands.length).toBeGreaterThanOrEqual(3);
    for (const command of commands) expect(NAVIGATION_COMMANDS).toContain(command);
    expect(navigationLines(await ctx.markerLines()).length).toBe(markersBefore);
    expect(consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
