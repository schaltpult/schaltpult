// 56-07 (SUB-08/SUB-09, AC-11, UI-SPEC §10, §13.2, §14.2): observed-work
// cancellation in real Chromium against the real built server and bundle. The
// child strip's shipped Cancel current work / Cancelling… pair is host-fact
// driven, one activation sends one host-validated child/cancel-work, pending is
// distinct from outcome, a non-plain grant shows no control, cancelling an
// ancestor never touches its descendant, a fresh episode re-authorizes, and
// closing the root retires the tree while other roots stay usable.
// No DOM stubs, no route interception.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sentFrames } from "./support/frames";
import { startServerWith, test } from "./support/serverHarness";
import { tokenColor } from "./support/styles";
import { card, designation, openRoot } from "./support/childPage";
import { createMarkerReader } from "../../support/serverWaits.js";

const SUBAGENT_AGENT = join(process.cwd(), "test/browser/webapp/support/subagentSmokeAgent.ts");
const RESEARCHER_SESSION = "smoke-child-researcher";
const READER_SESSION = "smoke-child-reader";

type WireFrame = { command?: string; chatId?: string; childId?: string; [key: string]: unknown };

async function childServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-child-cancel-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "subagent-marker.log");
  const project = await mkdtemp(join(tmpdir(), "acp-child-cancel-project-"));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SUBAGENT_AGENT],
      displayName: "Subagent Agent",
      // No release token: a hold/cancel lifecycle is driven by session/cancel,
      // and child:request parks until the host settles it.
      env: { SUB_MARKER: markerPath, UPLOAD_MARKER: markerPath },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = createMarkerReader(markerPath);
  return {
    server,
    project,
    markerLines,
    cancels: async (sessionId: string): Promise<string[]> =>
      (await markerLines()).filter(line => line === `session-cancel:${sessionId}`),
    dispose: () => server.dispose(),
  };
}

type Ctx = Awaited<ReturnType<typeof childServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const childRow = (page: Page, title: string) =>
  card(page).locator(".card-children .child-row").filter({
    has: page.locator(".child-title", { hasText: new RegExp(`^${title.replace(/[()]/g, "\\$&")}$`) }),
  });
const rowState = (page: Page, title: string) => childRow(page, title).locator(".child-state");
const cancelControl = (page: Page) => page.locator("[data-role='child-cancel']");
const cancelling = (page: Page) => page.locator("[data-role='child-cancelling']");
const timeline = (page: Page) => page.locator("[data-role='timeline']");
const confirmBox = (page: Page) => page.locator(".child-cancel-confirm");
const confirmStop = (page: Page) => page.locator(".child-cancel-confirm-stop");
const confirmKeep = (page: Page) => page.locator(".child-cancel-confirm-keep");

/** 56-16 (§10/§13.1): the control reveals the host confirmation first. */
async function confirmCancel(page: Page): Promise<void> {
  await cancelControl(page).click();
  await expect(confirmBox(page)).toBeVisible();
  await confirmStop(page).click();
}

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Present a child by its host row (selection only — zero ACP calls). */
async function openChild(page: Page, title: string): Promise<void> {
  await expect(childRow(page, title)).toBeVisible({ timeout: 30_000 });
  await childRow(page, title).locator(".child-row-main").click();
  await expect(designation(page)).toHaveText(`Subagent · ${title}`, { timeout: 20_000 });
}

/** The root breadcrumb returns to the presented conversation. */
async function backToRoot(page: Page): Promise<void> {
  await page.locator("[data-role='child-breadcrumb'] .crumb").first().click();
  await expect(designation(page)).toHaveCount(0, { timeout: 20_000 });
}

/** The known client command set for this surface (zero client-decided authority). */
const KNOWN_COMMANDS = new Set([
  "projects/feed-subscribe",
  "welcome/click",
  "consent/accept",
  "webview/ready",
  "roots/ack",
  "receipt/ack",
  "chat/anchor",
  "chat/draft",
  "chat/send",
  "chat/stop",
  "chat/partial-form",
  "overview/activate",
  "overview/close-request",
  "overview/close-confirm",
  "overview/select-child",
  "overview/toggle-expand",
  "overview/toggle-idle-group",
  "overview/next-input",
  "child/select",
  "child/cancel-work",
  "child/viewport",
]);

test("Cancel current work sends one host-validated cancel and Cancelling… gives way to the reported outcome", async ({ page }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await send(page, "child:hold");
    await expect(rowState(page, "Researcher")).toHaveText("Running", { timeout: 30_000 });
    await openChild(page, "Researcher");

    // The host's cancelPermitted fact is the only reason the control exists.
    await expect(cancelControl(page)).toHaveText("Cancel current work");
    await expect(cancelling(page)).toHaveCount(0);

    // 56-19 (UI-SPEC §3/§5): the strip's destructive control keeps the
    // secondary base presentation instead of UA button defaults.
    const secondary = await tokenColor(page, "--vscode-button-secondaryBackground");
    await expect(cancelControl(page)).toHaveCSS("background-color", secondary);
    await expect(cancelControl(page)).toHaveCSS("border-top-style", "solid");
    await expect(cancelControl(page)).toHaveCSS("border-top-width", "1px");
    expect(await cancelControl(page).evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft))).toBeGreaterThan(0);
    const cancelBox = await cancelControl(page).boundingBox();
    expect(cancelBox).not.toBeNull();
    expect(cancelBox!.height).toBeGreaterThanOrEqual(24);

    // First activation reveals the host-copied inline confirmation and posts
    // nothing; the button and the box are never both present.
    await cancelControl(page).click();
    await expect(confirmBox(page)).toBeVisible();
    // 56-19 (UI-SPEC §3/§5/§13.1): a secondary box with the warning border,
    // its label at the 12px tier and both buttons at 24px or more.
    const warningBorder = await tokenColor(page, "--vscode-inputValidation-warningBorder");
    await expect(confirmBox(page)).toHaveCSS("border-top-style", "solid");
    await expect(confirmBox(page)).toHaveCSS("border-top-width", "1px");
    await expect(confirmBox(page)).toHaveCSS("border-top-color", warningBorder);
    const confirmText = confirmBox(page).locator(".child-cancel-confirm-text");
    await expect(confirmText).toHaveCSS("font-size", "12px");
    expect(await confirmText.evaluate((el) => getComputedStyle(el).color)).not.toBe("rgba(0, 0, 0, 0)");
    for (const button of [confirmStop(page), confirmKeep(page)]) {
      await expect(button).toHaveCSS("background-color", secondary);
      await expect(button).toHaveCSS("border-top-style", "solid");
      const box = await button.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(24);
    }
    await expect(confirmBox(page).locator(".child-cancel-confirm-text")).toHaveText("Stop this subagent's current work?");
    await expect(confirmStop(page)).toHaveText("Cancel work");
    await expect(confirmKeep(page)).toHaveText("Keep waiting");
    await expect(cancelControl(page)).toHaveCount(0);
    expect(await ctx.cancels(RESEARCHER_SESSION)).toEqual([]);

    // Keep waiting dismisses without a frame and restores the button.
    await confirmKeep(page).click();
    await expect(confirmBox(page)).toHaveCount(0);
    await expect(cancelControl(page)).toHaveText("Cancel current work");
    expect(await ctx.cancels(RESEARCHER_SESSION)).toEqual([]);

    // Escape dismisses the same way.
    await cancelControl(page).click();
    await expect(confirmBox(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirmBox(page)).toHaveCount(0);
    await expect(cancelControl(page)).toBeVisible();
    expect(await ctx.cancels(RESEARCHER_SESSION)).toEqual([]);

    // Cancel work is the single send site: exactly one host-validated frame.
    await confirmCancel(page);
    await expect(cancelling(page)).toHaveText("Cancelling…");
    // 56-19 (UI-SPEC §4): pending is label copy, never italic.
    await expect(cancelling(page)).toHaveCSS("font-style", "normal");
    await expect(cancelling(page)).toHaveCSS("font-size", "12px");
    await expect(cancelControl(page)).toHaveCount(0);
    await expect(confirmBox(page)).toHaveCount(0);
    await expect.poll(async () => (await ctx.cancels(RESEARCHER_SESSION)).length).toBe(1);
    // A forced second activation while pending has no control to hit.
    await expect(confirmStop(page)).toHaveCount(0);
    await expect(cancelControl(page)).toHaveCount(0);
    await page.waitForTimeout(400);
    expect((await ctx.cancels(RESEARCHER_SESSION)).length).toBe(1);

    // The child's own cancelled idle removes the control; a focused removal
    // hands focus to the timeline region (UI-SPEC §10).
    await expect(cancelControl(page)).toHaveCount(0, { timeout: 20_000 });
    await expect(cancelling(page)).toHaveCount(0);
    await expect(timeline(page)).toBeFocused();

    await backToRoot(page);
    await expect(rowState(page, "Researcher")).toHaveText("Idle · cancelled", { timeout: 20_000 });

    // Every client frame names a known command; the cancel envelope carries
    // only chat/child identity — no client-decided authority field.
    for (const frame of sent.filter(f => typeof f.command === "string")) {
      expect(KNOWN_COMMANDS.has(frame.command as string)).toBe(true);
    }
    for (const frame of sent.filter(f => f.command === "child/cancel-work")) {
      expect(Object.keys(frame).sort()).toEqual(["chatId", "childId", "command", "projectId"]);
    }
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an ordinary finish clears pending and is never reported as a cancellation", async ({ page }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  try {
    await openRoot(page, ctx);
    await send(page, "child:hold:end");
    await openChild(page, "Researcher");
    await expect(cancelControl(page)).toBeVisible({ timeout: 20_000 });
    await confirmCancel(page);
    await expect.poll(async () => (await ctx.cancels(RESEARCHER_SESSION)).length).toBe(1);
    await expect(cancelControl(page)).toHaveCount(0, { timeout: 20_000 });
    await backToRoot(page);
    await expect(rowState(page, "Researcher")).toHaveText("Idle · finished", { timeout: 20_000 });
    expect(pageErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a non-plain cancel grant never shows the control and posts no cancel", async ({ page }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  try {
    await openRoot(page, ctx);
    await send(page, "child:grant:array");
    await expect(rowState(page, "Researcher")).toHaveText("Running", { timeout: 30_000 });
    await openChild(page, "Researcher");
    await expect(designation(page)).toHaveText("Subagent · Researcher");
    await expect(cancelControl(page)).toHaveCount(0);
    await expect(cancelling(page)).toHaveCount(0);
    expect(sent.filter(frame => frame.command === "child/cancel-work")).toHaveLength(0);
    expect(await ctx.cancels(RESEARCHER_SESSION)).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("cancelling an ancestor leaves the descendant running with its own grant", async ({ page }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  try {
    await openRoot(page, ctx);
    await send(page, "child:nested:hold");
    await expect(rowState(page, "Reader")).toHaveText("Running", { timeout: 30_000 });
    await openChild(page, "Researcher");
    await expect(cancelControl(page)).toBeVisible({ timeout: 20_000 });
    await confirmCancel(page);
    await expect.poll(async () => (await ctx.cancels(RESEARCHER_SESSION)).length).toBe(1);
    await expect(cancelControl(page)).toHaveCount(0, { timeout: 20_000 });

    await backToRoot(page);
    await expect(rowState(page, "Researcher")).toHaveText("Idle · cancelled", { timeout: 20_000 });
    // The descendant is untouched: still running, still granted, never sent a cancel.
    await expect(rowState(page, "Reader")).toHaveText("Running");
    expect(await ctx.cancels(READER_SESSION)).toEqual([]);
    await openChild(page, "Reader");
    await expect(cancelControl(page)).toBeVisible({ timeout: 20_000 });
    expect(pageErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a fresh observed episode re-authorizes one more cancel", async ({ page }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  try {
    await openRoot(page, ctx);
    await send(page, "child:episode");
    await openChild(page, "Researcher");
    await expect(cancelControl(page)).toBeVisible({ timeout: 20_000 });
    await confirmCancel(page);
    await expect.poll(async () => (await ctx.cancels(RESEARCHER_SESSION)).length).toBe(1);
    await expect(cancelControl(page)).toHaveCount(0, { timeout: 20_000 });

    // The new running episode carries a fresh plain-object grant.
    await expect(cancelControl(page)).toBeVisible({ timeout: 20_000 });
    await confirmCancel(page);
    await expect.poll(async () => (await ctx.cancels(RESEARCHER_SESSION)).length).toBe(2);
    await expect(cancelControl(page)).toHaveCount(0, { timeout: 20_000 });
    await backToRoot(page);
    await expect(rowState(page, "Researcher")).toHaveText("Idle · cancelled", { timeout: 20_000 });
    expect(pageErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("closing the root retires the child tree once and leaves the project usable", async ({ page, context }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await send(page, "child:request");
    await expect(card(page).locator(".card-descendant")).toHaveText("1 subagent needs input", { timeout: 30_000 });

    // Close the root from the overview card menu and its inline confirmation.
    await card(page).locator(".card-menu").click();
    await page.locator(".card-menu-popup .card-menu-item", { hasText: "Stop and close conversation" }).click();
    await page.locator(".card-confirm-stop", { hasText: "Stop and close" }).click();
    await expect(page.locator("#running-region .card")).toHaveCount(0, { timeout: 30_000 });

    // Another root in the same project still answers a prompt: a second tab
    // opens its own conversation on the same project through the proven path.
    const beside = await context.newPage();
    beside.on("pageerror", error => pageErrors.push(error.message));
    await openRoot(beside, ctx);
    await composer(beside).fill("hello again");
    await composer(beside).press("Enter");
    await expect(beside.locator("#app .row.md", { hasText: "Smoke stream 1." })).toHaveCount(1, { timeout: 30_000 });
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});
