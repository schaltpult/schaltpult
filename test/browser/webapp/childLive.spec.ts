// 56-04 (SUB-03, SUB-07, SUB-13): the live displayed child in real Chromium.
// A real built server, a real bundle and a real agent child — no DOM stubs and
// no route interception. The child streams in place (no re-shell), its own
// footers patch from host facts without a sum, a retitle patches the strip and
// the overview row, and the root turn that finished while the child was
// displayed survives the return without changing the child's state word.
import { expect, type Page } from "@playwright/test";
import { sentFrames, type WireFrame } from "./support/frames";
import { openChat as openChatShared } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { startSubagentServer } from "./support/subagentServer";

type Ctx = {
  server: Awaited<ReturnType<typeof startServerWith>>;
  project: string;
  markerLines: () => Promise<string[]>;
  release: () => Promise<void>;
  waitForMarker: (prefix: string, minCount: number) => Promise<void>;
  dispose: () => Promise<void>;
};

async function childServer(): Promise<Ctx> {
  return startSubagentServer({ prefix: "acp-child-live", release: true });
}

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const card = (page: Page) => page.locator("#running-region .card").first();
const childRows = (page: Page) => page.locator("#running-region .card .child-row[data-child-id]");
const rowByTitle = (page: Page, title: string) =>
  childRows(page).filter({ has: page.locator(".child-title", { hasText: title }) }).first();
const childTimeline = (page: Page) => page.locator("[data-role='timeline'][aria-label='Subagent conversation']");
const childStrip = (page: Page) => page.locator(".child-strip");
const designation = (page: Page) => page.locator("[data-role='child-designation']");
const breadcrumb = (page: Page) => page.locator("[data-role='child-breadcrumb']");

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Write a marker property so a surviving DOM node proves no re-shell. */
async function markIdentity(page: Page, selector: string): Promise<void> {
  await page.locator(selector).evaluate((el: HTMLElement) => {
    (el as HTMLElement & { __probe?: string }).__probe = "kept";
  });
}

async function identityOf(page: Page, selector: string): Promise<string> {
  return await page.locator(selector).evaluate((el: HTMLElement) => (el as HTMLElement & { __probe?: string }).__probe ?? "");
}

async function selectChild(page: Page, title: string): Promise<void> {
  await rowByTitle(page, title).locator(".child-row-main").click();
  await expect(designation(page)).toContainText(title, { timeout: 20_000 });
}

test("live child streaming, footers, retitle and truthful state in a real browser", async ({ page }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(card(page).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });
    // Everything from here on is local navigation plus the one prompt.
    const sentFrom = sent.length;

    // (1) The child exists before the held stream so it can be displayed first.
    await send(page, "child:announce");
    await expect(rowByTitle(page, "Researcher")).toHaveCount(1, { timeout: 30_000 });

    await send(page, "hold child:stream:3");
    await ctx.waitForMarker("prompt-hold", 1);
    await selectChild(page, "Researcher");
    const rowsBefore = await childTimeline(page).locator(".row").count();
    await markIdentity(page, "[data-role='timeline'][aria-label='Subagent conversation']");
    await markIdentity(page, ".child-strip");

    await ctx.release();
    await ctx.waitForMarker("child-stream:3", 1);
    const timeline = childTimeline(page);
    await expect(timeline).toContainText("child chunk 1", { timeout: 20_000 });
    await expect(timeline).toContainText("child chunk 2");
    await expect(timeline).toContainText("child chunk 3");
    await expect(timeline.locator(".row")).toHaveCount(rowsBefore + 3, { timeout: 20_000 });
    expect(await identityOf(page, "[data-role='timeline'][aria-label='Subagent conversation']")).toBe("kept");
    expect(await identityOf(page, ".child-strip")).toBe("kept");

    // (2) Per-child usage and cost never sum with the root's.
    await breadcrumb(page).locator(".crumb").nth(0).click();
    await expect(designation(page)).toHaveCount(0, { timeout: 20_000 });
    await expect(composer(page)).toBeVisible();

    await send(page, "hold child:usage");
    await ctx.waitForMarker("prompt-hold", 2);
    await selectChild(page, "Researcher");
    await expect(page.locator("[data-role='child-usage']")).toHaveText("Context unavailable");
    await ctx.release();
    await ctx.waitForMarker("child-usage", 1);
    await expect(page.locator("[data-role='child-usage']")).toContainText("Context 42/200", { timeout: 20_000 });
    await expect(page.locator("[data-role='child-cost']")).toHaveText("Cost: $0.3", { timeout: 20_000 });
    // The root keeps its own 1.20 status text; nothing is summed to 1.50.
    await breadcrumb(page).locator(".crumb").nth(0).click();
    await expect(page.locator("[data-role='ctx-footer']")).toContainText("Context 1k/200k", { timeout: 20_000 });
    await expect(page.locator("[data-role='ctx-footer']")).toContainText("$1.2", { timeout: 20_000 });
    expect(await page.locator("body").innerText()).not.toContain("$1.5");

    // A report without cost keeps the host unknown-cost label; a child that
    // never reported is the explicit unavailable state.
    await selectChild(page, "Silent");
    await expect(page.locator("[data-role='child-cost']")).toHaveText("Cost: unknown", { timeout: 20_000 });
    await breadcrumb(page).locator(".crumb").nth(0).click();
    await selectChild(page, "Ghost");
    await expect(page.locator("[data-role='child-usage']")).toHaveText("Context unavailable", { timeout: 20_000 });

    // (3) A retitle patches the strip and the overview row without re-shelling.
    await breadcrumb(page).locator(".crumb").nth(0).click();
    await expect(designation(page)).toHaveCount(0, { timeout: 20_000 });
    await send(page, "hold child:retitle");
    await ctx.waitForMarker("prompt-hold", 3);
    await selectChild(page, "Researcher");
    await markIdentity(page, "[data-role='timeline'][aria-label='Subagent conversation']");
    await ctx.release();
    await ctx.waitForMarker("child-retitled:Analyst", 1);
    await expect(designation(page)).toHaveText("Subagent · Analyst", { timeout: 20_000 });
    await expect(rowByTitle(page, "Analyst")).toHaveCount(1, { timeout: 20_000 });
    await ctx.waitForMarker("child-retitled:fallback", 1);
    await expect(designation(page)).toHaveText(/^Subagent · Subagent \d+$/, { timeout: 20_000 });
    expect(await identityOf(page, "[data-role='timeline'][aria-label='Subagent conversation']")).toBe("kept");

    // (4) The root turn finished while the child was displayed: returning shows
    // its text and the child's own state word stayed Running.
    await breadcrumb(page).locator(".crumb").nth(0).click();
    await expect(designation(page)).toHaveCount(0, { timeout: 20_000 });
    await expect(page.locator("[data-role='timeline']").first()).toContainText("Root finished.", { timeout: 20_000 });
    await expect(childRows(page).first().locator(".child-state")).toContainText("Running", { timeout: 20_000 });

    // (5) No page error, no console error, and only local navigation and send.
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    const commands = sent.slice(sentFrom).map(frame => frame.command).filter((command): command is string => typeof command === "string");
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      // Local selection, the prompts, composer/viewport bookkeeping and the
      // read receipts — never an ACP navigation or agent action.
      expect([
        "overview/select-child",
        "child/select",
        "chat/send",
        "chat/draft",
        "chat/anchor",
        "roots/ack",
        "receipt/ack",
        "child/viewport",
      ]).toContain(command);
    }
    expect(commands.filter(command => command === "chat/send").length).toBe(4);
  } finally {
    await ctx.dispose();
  }
});
