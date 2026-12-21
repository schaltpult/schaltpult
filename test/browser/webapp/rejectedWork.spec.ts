// 49-15 / 51 (UI-SPEC §5/§11/§14): real-Chromium evidence for the resumed-ended
// surface and the failed-work surface's geometry, motion and forced colors. The
// tab-private rejected-work slot and its Restore specs were retired when 51 made
// the shared Failed to send rows the single record (failedWork.spec.ts owns
// Recover). Real server + real stdio agent; no DOM stubs.
import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { statusLine } from "../support/messageBar";

const SMOKE_AGENT = join(process.cwd(), "test/browser/webapp/support/receiptSmokeAgent.ts");

/** One project, one receipt agent definition and a controllable refusal gate. */
const rejectedServer = (env: Record<string, string> = {}) => agentServer({
  configPrefix: "acp-rejected-",
  projectPrefix: "acp-project-",
  cleanup: false,
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  gate: { fileName: "release", envName: "SMOKE_RELEASE", hold: true },
  agents: [{ key: "smoke", displayName: "Receipt Agent", args: [SMOKE_AGENT], env }],
});

type Ctx = Awaited<ReturnType<typeof rejectedServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const resumeEnded = (page: Page) => page.locator("#resume-ended");

/** The conversation's title as the shell presents it — the label's source. */
const presentedTitle = (page: Page) => page.locator("#chat-region-title").textContent();

async function sendText(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}


/** Open the same project in a second tab and present its live root. */
async function joinExisting(page: Page, ctx: Ctx): Promise<void> {
  await page.goto(new URL(ctx.server.url).origin);
  await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
  if (await page.locator("#shell-drawer").isHidden()) await page.locator("#projects-toggle").click();
  await page.locator("#directory").fill(ctx.project);
  await page.locator("#select-project").click();
  // R2-7 (F7): the successful open closes the drawer itself, so nothing
  // intercepts the stop control this helper exists to reach.
  await expect(page.locator("#shell-drawer")).toBeHidden();
  await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
  await expect(page.locator("#stop-chat")).toBeVisible();
}

test("a root that ended while away is named once and never replaced by a successor", async ({ page, context }) => {
  test.setTimeout(180_000);
  const ctx = await rejectedServer();
  const errors: string[] = [];
  context.on("page", tab => tab.on("pageerror", error => errors.push(error.message)));
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    const sink = window as unknown as { __statusWrites: string[] };
    sink.__statusWrites = [];
    let last: string | undefined;
    new MutationObserver(() => {
      const bar = document.querySelector("[data-role='message-bar']");
      if (bar === null) return;
      const text = bar.querySelector(".mbar-line .mbar-text:not(.mbar-quiet)")?.textContent ?? "";
      if (text === last) return;
      last = text;
      sink.__statusWrites.push(text);
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  const streams: WebSocketRoute[] = [];
  const upstreams: (WebSocketRoute | undefined)[] = [];
  let held: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) upstreams.push(ws.connectToServer());
    else held = ws;
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    const title = await presentedTitle(page);

    // The tab goes away; the root retires underneath it.
    await streams[0]!.close({ code: 1011, reason: "transient test close" });
    await upstreams[0]?.close();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });
    await expect.poll(() => held !== undefined, { timeout: 10_000 }).toBe(true);
    const other = await context.newPage();
    other.on("pageerror", error => errors.push(error.message));
    await joinExisting(other, ctx);
    await other.locator("#stop-chat").click();
    // The initiating tab owns the stopped surface; other tabs get the notice.
    await expect(other.locator("#stopped-work")).toBeVisible({ timeout: 30_000 });

    held!.connectToServer();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });

    // §11/§13 #25: the one sentence names the root.
    await expect(resumeEnded(page)).toBeVisible({ timeout: 30_000 });
    await expect(resumeEnded(page)).toHaveText(`The conversation ended while this tab was away: ${title}.`);
    // §13 #26: announced once through the one shell live region.
    await expect(statusLine(page)).toHaveText("The selected conversation ended while this tab was away.");
    await expect.poll(() => page.evaluate(() => (window as unknown as { __statusWrites: string[] }).__statusWrites
      .filter(text => text === "The selected conversation ended while this tab was away.").length)).toBe(1);
    // No successor, no mount, no stop control: the ended root is never replaced.
    await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "stopped");
    await expect(page.locator("#chat-region-title")).toHaveText(title);
    await expect(page.locator("#stop-chat")).toBeHidden();
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(0);
    await expect(page.locator("#new-conversation")).toBeEnabled();
    // The inherited stopped surface stays reachable and gains no new control.
    await expect(page.locator("#stopped-work")).toBeVisible();
    await expect(page.locator("#stopped-work [data-role='stopped-recover']")).toHaveCount(0);
    // The surface is a static sentence: not focusable and not a live region.
    expect(await resumeEnded(page).evaluate(el => el.getAttribute("aria-live"))).toBeNull();
    expect(await resumeEnded(page).evaluate(el => el.tabIndex)).toBe(-1);

    // §14.2/§16 Geometry: no horizontal overflow and the title wraps.
    for (const width of [240, 320, 375, 480, 600, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const box = await resumeEnded(page).boundingBox();
      expect(box?.width ?? 0).toBeGreaterThan(0);
    }
    await expect.poll(() => resumeEnded(page).evaluate(el => getComputedStyle(el).overflowWrap)).toBe("anywhere");
    await other.close();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the failed-work surface fits every narrow width and honours motion and forced colors", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await rejectedServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await sendText(page, "refuse motion");
    await ctx.release();
    const row = page.locator("#failed-work .failed-work-row");
    await expect(row).toHaveCount(1, { timeout: 30_000 });

    for (const width of [240, 320, 375, 480, 600, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const button = await page.locator("#failed-work .failed-work-recover").first().boundingBox();
      expect(button?.width ?? 0).toBeGreaterThanOrEqual(32);
      expect(button?.height ?? 0).toBeGreaterThanOrEqual(32);
    }

    // No animation or transition exists in either motion mode.
    const motion = async (): Promise<string[][]> => page.evaluate(() => {
      const selectors = ["#failed-work", ".failed-work-row", ".failed-work-recover", "#resume-ended"];
      return selectors.map(selector => {
        const el = document.querySelector(selector);
        if (el === null) return [selector, "missing"];
        const style = getComputedStyle(el);
        return [selector, style.animationName, style.transitionDuration];
      });
    });
    for (const [selector, animation, duration] of await motion()) {
      expect(animation, selector).toBe("none");
      expect(duration, selector).toBe("0s");
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const [selector, animation, duration] of await motion()) {
      expect(animation, selector).toBe("none");
      expect(duration, selector).toBe("0s");
    }
    await page.emulateMedia({ reducedMotion: "no-preference" });

    // Forced colors: borders are system colours, the action is a button border.
    await page.emulateMedia({ forcedColors: "active" });
    const colors = await page.evaluate(() => {
      const probe = document.createElement("span");
      document.body.append(probe);
      probe.style.color = "CanvasText";
      const canvasText = getComputedStyle(probe).color;
      probe.style.color = "ButtonBorder";
      const buttonBorder = getComputedStyle(probe).color;
      probe.remove();
      return {
        active: matchMedia("(forced-colors: active)").matches,
        canvasText,
        buttonBorder,
        section: getComputedStyle(document.querySelector("#failed-work")!).borderTopColor,
        row: getComputedStyle(document.querySelector("#failed-work .failed-work-row")!).borderTopColor,
        recover: getComputedStyle(document.querySelector(".failed-work-recover")!).borderTopColor,
      };
    });
    expect(colors.active).toBe(true);
    expect(colors.section).toBe(colors.canvasText);
    expect(colors.row).toBe(colors.canvasText);
    expect(colors.recover).toBe(colors.buttonBorder);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the resumed-ended surface appears only while the selected root is not live", async ({ page, context }) => {
  test.setTimeout(180_000);
  const ctx = await rejectedServer();
  const errors: string[] = [];
  context.on("page", tab => tab.on("pageerror", error => errors.push(error.message)));
  page.on("pageerror", error => errors.push(error.message));
  const streams: WebSocketRoute[] = [];
  const upstreams: (WebSocketRoute | undefined)[] = [];
  let held: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) upstreams.push(ws.connectToServer());
    else held = ws;
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    const title = await presentedTitle(page);
    await expect(resumeEnded(page)).toBeHidden();

    await streams[0]!.close({ code: 1011, reason: "transient test close" });
    await upstreams[0]?.close();
    await expect.poll(() => held !== undefined, { timeout: 10_000 }).toBe(true);
    const other = await context.newPage();
    other.on("pageerror", error => errors.push(error.message));
    await joinExisting(other, ctx);
    await other.locator("#stop-chat").click();
    // The initiating tab owns the stopped surface; other tabs get the notice.
    await expect(other.locator("#stopped-work")).toBeVisible({ timeout: 30_000 });
    held!.connectToServer();
    await expect(resumeEnded(page)).toHaveText(`The conversation ended while this tab was away: ${title}.`, { timeout: 30_000 });

    // Selecting a live root hides the ended surface and installs normally.
    await page.locator("#new-conversation").click();
    await page.locator("#launcher-agent").selectOption("smoke");
    await page.locator("#launcher-start").click();
    const consent = page.locator("#app .consent .btn-primary");
    if (await consent.count() > 0) await consent.click().catch(() => {});
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1, { timeout: 30_000 });
    await expect(resumeEnded(page)).toBeHidden();
    await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live");
    await other.close();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
