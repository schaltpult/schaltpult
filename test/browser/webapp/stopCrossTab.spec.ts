// 48-17 (TAB-06, UI-SPEC §11.2-§11.3): real Chromium, one project, two tabs.
// A stops the shared root while B views it with its own draft. B shows the
// inherited stopped/ended state, recovers only its own text, receives exactly
// one quiet "Stopped in another tab" notice that is never announced (the
// successor status speaks) and never sees A's draft. A repeated stop after
// retirement renders no new state at all.
import { expect, type Page } from "@playwright/test";
import { openChat, openProject } from "./support/openChat";
import { join } from "node:path";
import { test } from "./support/serverHarness";
import { announcer, recentEntries, statusLine, statusText, tabNotices } from "../support/messageBar";
import { agentServer } from "./support/agentServer";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

const DRAFT_A = "tab-a-private-5b21 stop me";
const DRAFT_B = "tab-b-private-9f3a stays here";

const stopServer = () => agentServer({
  configPrefix: "acp-stop-cross-",
  projectPrefix: "acp-stop-cross-project-",
  cleanup: false,
  agents: [{ key: "smoke", displayName: "Smoke Agent", args: [SMOKE_AGENT], env: { SMOKE_DELAY_CANCEL_MS: "600" } }],
});

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const cards = (page: Page) => page.locator("#running-region .card");

/** Join the project's existing root in a second tab. */
async function joinExisting(page: Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await page.goto(new URL(ctx.server.url).origin);
  await openProject(page, page.url(), ctx.project);
  // openProject leaves its drawer open; the scrim would swallow the stop
  // surface's controls.
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
  await expect(page.locator("#stop-chat")).toBeVisible();
}

/** Record every roots-card state this tab renders, so a brief `Stopping`
 * presentation is provable without racing Playwright's poll interval. */
async function observeCardStates(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen: Array<{ state: string; count: number }> = [];
    (window as unknown as { __stopStates: typeof seen }).__stopStates = seen;
    const region = document.getElementById("running-region");
    if (region === null) return;
    const sample = (): void => {
      const card = region.querySelector(".card");
      const state = (region.querySelector(".card .card-state")?.textContent ?? "").trim();
      const count = region.querySelectorAll(".card").length;
      const next = { state: card === null ? "" : state, count };
      const last = seen[seen.length - 1];
      if (last === undefined || last.state !== next.state || last.count !== next.count) seen.push(next);
    };
    sample();
    new MutationObserver(sample).observe(region, { subtree: true, childList: true, characterData: true, attributes: true });
  });
}

const seenCardStates = (page: Page): Promise<Array<{ state: string; count: number }>> =>
  page.evaluate(() => (window as unknown as { __stopStates?: Array<{ state: string; count: number }> }).__stopStates ?? []);

test("another tab's stop is attributed once, quiet, private and stale-proof", async ({ page, context }) => {
  test.setTimeout(90_000);
  const ctx = await stopServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));

  // This tab's own socket is also the stale-command injector: every outbound
  // command is recorded and forwarded, and a server-side route lets the test
  // replay the browser's exact stop frame after retirement.
  const sent: Array<Record<string, unknown>> = [];
  let upstream: import("@playwright/test").WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    const server = ws.connectToServer();
    upstream = server;
    ws.onMessage(message => {
      try { sent.push(JSON.parse(message.toString()) as Record<string, unknown>); } catch { /* forwarded regardless */ }
      server.send(message);
    });
    server.onMessage(message => ws.send(message));
  });

  try {
    await openChat(page, ctx.server.url, ctx.project);
    const other = await context.newPage();
    other.on("pageerror", error => errors.push(error.message));
    await joinExisting(other, ctx);

    // A live turn makes the in-flight `Stopping` state observable.
    await composer(page).fill("hold");
    await composer(page).press("Enter");
    await expect(page.locator("#app [data-role='timeline']")).toContainText("Smoke stream 2.");

    await composer(page).fill(DRAFT_A);
    await composer(other).fill(DRAFT_B);

    await observeCardStates(other);
    await page.locator("#stop-chat").click();
    await expect(page.locator("#stop-decision")).toBeVisible();
    // Consequence presence only — never either tab's text.
    const decisionText = await page.locator("#stop-decision").textContent();
    expect(decisionText).toContain("unsent text");
    expect(decisionText).not.toContain(DRAFT_A);
    expect(decisionText).not.toContain(DRAFT_B);

    await page.locator("#stop-decision [data-role='stop-confirm']").click();

    // In the viewing tab the card keeps the inherited Stopping state until
    // the host removes it — never an optimistic removal.
    const states = await (async () => {
      await expect(other.locator("#stop-ended")).toBeVisible();
      return seenCardStates(other);
    })();
    expect(states.some(entry => entry.count === 1 && entry.state === "Stopping")).toBe(true);

    // The inherited ended surface plus this tab's own recoverable draft.
    await expect(other.locator("#stop-ended")).toHaveText("This conversation was stopped.");
    const stopped = other.locator("#stopped-work");
    await expect(stopped).toBeVisible();
    await expect(stopped.locator("[data-role='stopped-summary']")).toContainText("retained privately");
    await stopped.locator("[data-role='stopped-recover']").click();
    await expect(stopped.locator("textarea[data-role='stopped-text']")).toHaveValue(DRAFT_B);

    // Exactly one quiet notice; the status line is the only audible voice.
    await expect(statusLine(other)).toContainText("No other conversation is open; showing the new-conversation launcher.");
    // The stop notice is transient and silent; the successor sentence is newer, so the notice is
    // not on the line, and a transient only reaches Recent once its 8 s are up (one entry, ever).
    const stoppedNotice = async () => (await recentEntries(other)).filter({ hasText: /Stopped in another tab: .+\./ });
    await expect(await stoppedNotice()).toHaveCount(1, { timeout: 15_000 });
    await expect(announcer(other)).not.toContainText("Stopped in another tab");
    // The notice and the sentence share the bar; the sentence is the audible one.
    await expect(announcer(other)).toContainText("No other conversation is open; showing the new-conversation launcher.");

    // No path leaks the other tab's unsent text.
    expect(await other.locator("body").textContent()).not.toContain(DRAFT_A);
    expect(await page.locator("body").textContent()).not.toContain(DRAFT_B);

    // The stopping tab is never told about its own stop.
    await expect(tabNotices(page)).toHaveCount(0);

    // A repeated stop after retirement renders no new state: no confirmation,
    // no Stopping flash, no second notice.
    const projectId = sent.find(frame => frame.command === "chat/stop")?.projectId;
    const chatId = sent.find(frame => frame.command === "chat/stop")?.chatId;
    expect(typeof projectId).toBe("string");
    expect(typeof chatId).toBe("string");
    expect(upstream).toBeDefined();
    const statusBefore = await statusText(page);
    upstream!.send(JSON.stringify({ command: "chat/stop", projectId, chatId }));
    await page.waitForTimeout(400);
    await expect(page.locator("#stop-decision")).toBeHidden();
    await expect(page.locator("#stopped-work")).toBeVisible();
    await expect(cards(page)).toHaveCount(0);
    await expect(tabNotices(page)).toHaveCount(0);
    expect(await statusText(page)).toBe(statusBefore);
    await expect(await stoppedNotice()).toHaveCount(1);

    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
