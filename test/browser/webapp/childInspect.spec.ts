// 56-02 (SUB-02/SUB-04/SUB-05): real-Chromium tracer for inspecting a nested
// child announced by a real agent. Covers host-projected rows, the restricted
// child shell, breadcrumb return with the root draft intact, the zero-ACP
// navigation oracle and the narrow-rail keyboard path. No DOM stubs, no route
// interception.
import { designationFor, READY } from "../support/copy.js";
import { expect, type Page } from "@playwright/test";
import { sentFrames, type WireFrame } from "./support/frames";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { tokenColor } from "./support/styles";
import { startSubagentServer } from "./support/subagentServer";
import { composer, typePrompt } from "./support/composer";
import { LONG } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: LONG });

function childServer() {
  return startSubagentServer({ prefix: "acp-child-inspect" });
}

type Ctx = Awaited<ReturnType<typeof childServer>>;

const card = (page: Page) => page.locator("#running-region [data-role='running-card']").first();
const childRows = (page: Page) => page.locator("#running-region [data-role='running-card'] [data-role='child-row'][data-child-id]");

const navigationLines = (lines: readonly string[]): string[] =>
  lines.filter(line => line.startsWith("session-new")
    || line.startsWith("session-load")
    || line.startsWith("session-resume")
    || line.startsWith("prompt-start"));

async function openNestedChild(page: Page, ctx: Ctx): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project);
  await expect(card(page).locator("[data-role='card-state']")).toHaveText(READY, { timeout: 30_000 });
}

test("nested child rows select the restricted child frame and the root draft survives the return", async ({ page }) => {
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const consoleErrors: string[] = [];
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openNestedChild(page, ctx);
    await typePrompt(page, "child:nested");
    await expect(childRows(page)).toHaveCount(2, { timeout: 30_000 });
    const researcher = childRows(page).nth(0);
    const reader = childRows(page).nth(1);
    await expect(researcher.locator("[data-role='child-title']")).toHaveText("Researcher");
    await expect(reader.locator("[data-role='child-title']")).toHaveText("Reader");
    await expect(reader).toHaveAttribute("data-depth", "2");

    // 56-19 (UI-SPEC §3/§4/§5): the rows render the declared body/label tiers
    // with a 24px target, and the input dot carries the warning token.
    await expect(reader.locator("[data-role='child-row-main']")).toHaveCSS("font-size", "14px");
    await expect(reader.locator("[data-role='child-state']")).toHaveCSS("font-size", "12px");
    const rowBox = await reader.locator("[data-role='child-row-main']").boundingBox();
    expect(rowBox).not.toBeNull();
    expect(rowBox!.height).toBeGreaterThanOrEqual(24);
    const warningColor = await tokenColor(page, "--vscode-editorWarning-foreground");
    await expect(reader.locator("[data-role='child-input-dot']")).toHaveCSS("background-color", warningColor);

    // A root draft typed before navigation must survive the round trip.
    await composer(page).fill("root draft kept");
    // The fill's own chat/draft frame must be observed before the navigation
    // window opens, or a late framesent delivery is mistaken for a nav frame.
    await expect.poll(() => sent.some(frame => frame.command === "chat/draft" && frame.text === "root draft kept")).toBe(true);

    const markersBefore = navigationLines(await ctx.markerLines()).length;
    const sentFrom = sent.length;
    await reader.locator("[data-role='child-row-main']").click();

    const designation = page.locator("[data-role='child-designation']");
    await expect(designation).toHaveText(designationFor("Reader"), { timeout: 15_000 });
    const breadcrumb = page.locator("[data-role='child-breadcrumb']");
    await expect(breadcrumb).toHaveJSProperty("tagName", "NAV");
    await expect(breadcrumb).toHaveAttribute("aria-label", "Ancestors");
    await expect(breadcrumb.locator("[data-role='crumb']")).toHaveCount(3);
    await expect(breadcrumb.locator("[data-role='crumb']").nth(2)).toHaveText("Reader");
    await expect(page.locator("[data-role='child-notice']")).toHaveText("This subagent's work is assigned by Researcher.");
    // 56-19 (UI-SPEC §4): the designation is the 15px/600 heading role and the
    // notice is wrapping body copy, not a one-line metadata label.
    await expect(designation).toHaveCSS("font-size", "15px");
    await expect(designation).toHaveCSS("font-weight", "600");
    const notice = page.locator("[data-role='child-notice']");
    await expect(notice).toHaveCSS("font-size", "14px");
    await expect(notice).toHaveCSS("line-height", "21px");
    await expect(notice).toHaveCSS("white-space", "normal");
    const childTimeline = page.locator("[data-role='timeline'][aria-label='Subagent conversation']");
    await expect(childTimeline).toContainText("child stream one", { timeout: 15_000 });

    // 56-18 (UI-SPEC §5/§6.3): while the child is displayed its rail row is
    // selected and current; the sibling row is neither.
    await expect(reader).toHaveAttribute("data-selected", "true");
    await expect(reader.locator("[data-role='child-row-main']")).toHaveAttribute("aria-current", "true");
    await expect(researcher).toHaveAttribute("data-selected", "false");
    await expect(researcher.locator("[data-role='child-row-main']")).not.toHaveAttribute("aria-current", "true");
    // The current breadcrumb crumb is the last one.
    await expect(breadcrumb.locator("[data-role='crumb']").last()).toHaveAttribute("aria-current", "true");
    await expect(breadcrumb.locator("[data-role='crumb']").first()).not.toHaveAttribute("aria-current", "true");
    // 56-18 (UI-SPEC §6.2/§14.1): the children container is a list and the
    // disclosure's aria-controls resolves to a real element.
    await expect(page.locator("#running-region [data-role='running-card'] [data-role='card-children']").first()).toHaveAttribute("role", "list");
    const controls = await page.locator("#running-region [data-role='running-card'] [data-role='card-disclosure']").first().getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    expect(await page.evaluate((id) => document.getElementById(id!) !== null, controls)).toBe(true);

    // 56-19 (UI-SPEC §5): the selected row and the current crumb use the
    // selection token, and both keep a visible outline under forced colors.
    const selectionColor = await tokenColor(page, "--vscode-list-activeSelectionBackground");
    await expect(reader).toHaveCSS("background-color", selectionColor);
    await expect(breadcrumb.locator("[data-role='crumb']").last()).toHaveCSS("background-color", selectionColor);
    await page.emulateMedia({ forcedColors: "active" });
    expect(await reader.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
    expect(await breadcrumb.locator("[data-role='crumb']").last().evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
    await page.emulateMedia({ forcedColors: "none" });

    // 56-17 still holds after the DOM change: no row-level cancel in the browser.
    await expect(page.locator("#running-region [data-role='child-row'] [data-role='child-cancel']")).toHaveCount(0);

    // §7.2 forbidden surfaces are physically absent.
    for (const selector of [
      "[data-role='composer-input']",
      "[data-role='composer-btn']",
      "[data-role='composer-attach']",
      "[data-role='queue-preview']",
    ]) {
      await expect(page.locator(selector)).toHaveCount(0);
    }

    // Root return through the first crumb restores the untouched draft.
    await breadcrumb.locator("[data-role='crumb']").nth(0).click();
    await expect(designation).toHaveCount(0, { timeout: 15_000 });
    await expect(composer(page)).toHaveValue("root draft kept");
    // 56-18: the host cleared the displayed child, so no rail row is selected
    // and no child row is current; the conversation card is the selection.
    await expect(page.locator("#running-region [data-role='child-row'].selected")).toHaveCount(0);
    await expect(page.locator("#running-region [data-role='child-row-main'][aria-current='true']")).toHaveCount(0);
    await expect(card(page)).toHaveAttribute("data-selected", "true");

    // Navigation purity: no ACP session call and only local selection frames.
    expect(navigationLines(await ctx.markerLines()).length).toBe(markersBefore);
    const commands = sent.slice(sentFrom).map(frame => frame.command).filter((command): command is string => typeof command === "string");
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      expect(["overview/select-child", "child/select", "child/viewport", "roots/ack"]).toContain(command);
    }
    expect(consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a child row is reachable by keyboard at a 320px rail without horizontal overflow", async ({ page }) => {
  const ctx = await childServer();
  try {
    await openNestedChild(page, ctx);
    await typePrompt(page, "child:nested");
    await expect(childRows(page)).toHaveCount(2, { timeout: 30_000 });
    await page.setViewportSize({ width: 320, height: 900 });
    // At <=600px the rail starts collapsed; the strip button expands it.
    await page.locator("#strip-running").click();
    await expect(card(page)).toBeVisible();

    // The shipped overview keyboard model is a roving chain: card main →
    // disclosure → first child row.
    await card(page).locator("[data-role='card-main']").focus();
    const rowMain = childRows(page).nth(0).locator("[data-role='child-row-main']");
    for (let step = 0; step < 8; step += 1) {
      await page.keyboard.press("ArrowDown");
      const reached = await rowMain.evaluate(el => el === document.activeElement).catch(() => false);
      if (reached) break;
    }
    await expect(rowMain).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-role='child-designation']")).toHaveText(designationFor("Researcher"), { timeout: 15_000 });

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  } finally {
    await ctx.dispose();
  }
});
