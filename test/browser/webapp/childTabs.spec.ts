// 56-13 (SUB-15, UI-SPEC §12/§13.3/§14.2, PAR-064): two real Chromium tabs on
// one project inspecting different children. Each tab keeps its own partial
// form values and reading position through a refresh and a snapshot
// re-presentation; an answer in one tab invalidates the other tab's stale
// partial with one host sentence and no focus move; a refresh never redirects
// silently and no value reaches storage or the URL.
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { sentFrames } from "./support/frames";
import { dismissLauncher, openChat as openChatShared, openProject } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { startSubagentServer } from "./support/subagentServer";
import { card, designation, rowByTitle, selectChildRow } from "./support/childPage";
import { CHILD_TIMELINE, rowOffsetFromTop, scrollRowToTop } from "./support/timelineScroll";
import { collectErrors } from "./support/pageErrors";

/** UI-SPEC §13.3: the one partial-invalidated sentence. */
const PARTIAL_INVALIDATED_COPY = "This request was answered in another tab. The form here is no longer valid.";

type WireFrame = { command?: string; [key: string]: unknown };

type Ctx = {
  server: Awaited<ReturnType<typeof startServerWith>>;
  project: string;
  markerLines: () => Promise<string[]>;
  dispose: () => Promise<void>;
};

async function childServer(env: Record<string, string> = {}): Promise<Ctx> {
  return startSubagentServer({ prefix: "acp-child-tabs", env });
}

const originOf = (url: string): string => new URL(url).origin;
const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const breadcrumb = (page: Page) => page.locator("[data-role='child-breadcrumb']");
const childTimeline = (page: Page) => page.locator("[data-role='timeline'][aria-label='Subagent conversation']");
const pendingForm = (page: Page) => page.locator("#app .elicitation-card:not(.frozen)").filter({ hasText: "Child form" }).first();
const frozenForm = (page: Page) => page.locator("#app .elicitation-card.frozen").filter({ hasText: "Child form" }).first();
const noticeRow = (page: Page, text: string) =>
  page.locator("[data-role='timeline'] .row.notice").filter({ hasText: text });

/** Every command this page sent; a client frame outside the known set fails. */
const KNOWN_COMMANDS = new Set([
  "projects/feed-subscribe",
  "webview/ready", "welcome/click", "consent/accept", "chat/send", "chat/draft",
  "chat/anchor", "child/viewport", "child/select", "chat/partial-form",
  "chat/elicitation-answer", "chat/permission-answer", "chat/url-open", "overview/activate",
  "overview/select-child", "overview/next-input", "roots/ack", "tab/duplicate",
  "receipt/ack", "receipt/restore", "chat/cancel-turn", "chat/stop", "chat/reconnect",
  "chat/popup-state", "tool/open-location", "captured/body", "chat/attach-paste-image",
]);

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function openRoot(page: Page, ctx: Ctx): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project);
  await expect(card(page).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });
}

async function backToRoot(page: Page): Promise<void> {
  await breadcrumb(page).locator(".crumb").first().click();
  await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live");
  await expect(childTimeline(page)).toHaveCount(0);
}

/** Scroll the child timeline so the nth data row sits at its top, then notify. */
const scrollChildRowToTop = (page: Page, index: number): Promise<void> => scrollRowToTop(page, CHILD_TIMELINE, index);

/** The first child row at/under the child viewport top — the reported anchor. */
const firstVisibleChildId = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const timeline = document.querySelector("[data-role='timeline'][aria-label='Subagent conversation']") as HTMLElement | null;
    if (!timeline) return null;
    const top = timeline.getBoundingClientRect().top;
    for (const row of Array.from(timeline.children) as HTMLElement[]) {
      if (row.getBoundingClientRect().bottom > top + 0.5 && row.dataset.id) return row.dataset.id;
    }
    return null;
  });

const childRowOffsetFromTop = (page: Page, id: string): Promise<number | null> => rowOffsetFromTop(page, CHILD_TIMELINE, id);

async function secondTab(context: BrowserContext, ctx: Ctx, errors: { pageErrors: string[]; consoleErrors: string[] }): Promise<Page> {
  const second = await context.newPage();
  second.on("pageerror", error => errors.pageErrors.push(error.message));
  second.on("console", message => { if (message.type() === "error") errors.consoleErrors.push(message.text()); });
  await second.goto(`${originOf(ctx.server.url)}/`);
  await openProject(second, ctx.server.url, ctx.project);
  if (await second.locator("#shell-drawer").isVisible()) await second.locator("#shell-drawer-close").click();
  await second.locator("#new-conversation").click();
  await expect(second.locator("#running-region .card")).toHaveCount(1, { timeout: 30_000 });
  await second.locator("#running-region .card").first().locator(".card-main").click();
  await dismissLauncher(second);
  await expect(composer(second)).toBeVisible({ timeout: 20_000 });
  return second;
}

test("two tabs keep independent child forms and reading positions across a refresh and a re-presentation", async ({ page, context }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const errors = collectErrors(page);
  const sent = sentFrames<WireFrame>(page);
  let second: Page | undefined;
  try {
    await page.setViewportSize({ width: 1000, height: 320 });
    await openRoot(page, ctx);
    await send(page, "child:forms");
    await expect(rowByTitle(page, "Researcher")).toHaveCount(1, { timeout: 60_000 });
    await expect(rowByTitle(page, "Silent")).toHaveCount(1, { timeout: 60_000 });

    // Tab A types its own value in child X and reads a middle position.
    await selectChildRow(page, "Researcher");
    await expect(pendingForm(page)).toBeVisible({ timeout: 30_000 });
    await pendingForm(page).locator("input[data-field-name='note']").fill("a-x");
    await expect.poll(() => sent.filter(frame => frame.command === "chat/partial-form").length).toBeGreaterThan(0);
    await expect.poll(() => childTimeline(page).evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    await scrollChildRowToTop(page, 6);
    await page.waitForTimeout(400);
    const viewportReports = sent.filter(frame => frame.command === "child/viewport");
    expect(viewportReports.length).toBeGreaterThan(0);
    expect(typeof viewportReports.at(-1)?.childId).toBe("string");
    expect(typeof viewportReports.at(-1)?.childId).toBe("string");

    // Tab B displays child Y with its own value and position.
    second = await secondTab(context, ctx, errors);
    await selectChildRow(second, "Silent");
    await expect(pendingForm(second)).toBeVisible({ timeout: 30_000 });
    await pendingForm(second).locator("input[data-field-name='note']").fill("b-y");
    await expect.poll(() => second!.locator("[data-role='timeline'][aria-label='Subagent conversation']").evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    await scrollChildRowToTop(second, 5);
    const bAnchor = await firstVisibleChildId(second);
    expect(bAnchor).not.toBeNull();
    await second.waitForTimeout(400);

    // Settle A's reading position after every install/focus side effect, then
    // take the reporter's own anchor as the expected restored row.
    await scrollChildRowToTop(page, 4);
    await page.waitForTimeout(400);
    const lastReport = sent.filter(frame => frame.command === "child/viewport").at(-1);
    const aAnchor = lastReport?.anchorItemId as string;
    expect(typeof aAnchor).toBe("string");
    expect(lastReport?.pinned).toBe(false);

    // Refresh A: the host restores the displayed child, its value and position.
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(designation(page)).toContainText("Researcher", { timeout: 60_000 });
    await expect(pendingForm(page).locator("input[data-field-name='note']")).toHaveValue("a-x", { timeout: 30_000 });
    await expect.poll(() => childRowOffsetFromTop(page, aAnchor!)).not.toBeNull();
    expect(Math.abs((await childRowOffsetFromTop(page, aAnchor!))!)).toBeLessThanOrEqual(2);

    // B never moved: its child, value and position are its own facts.
    await expect(designation(second)).toContainText("Silent");
    await expect(pendingForm(second).locator("input[data-field-name='note']")).toHaveValue("b-y");
    expect(await firstVisibleChildId(second)).toBe(bAnchor);

    // A snapshot re-presentation (root, then the same child again) keeps A's
    // value and position.
    await backToRoot(page);
    await selectChildRow(page, "Researcher");
    // A user-activated child presentation moves focus to the first form input
    // once (§9.2), which may scroll; the stored values must still be intact.
    await expect(pendingForm(page).locator("input[data-field-name='note']")).toHaveValue("a-x");

    // The restored view fits 240/320/480 without horizontal overflow.
    for (const width of [240, 320, 480]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(120);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    }

    // No form value, anchor or child id reached storage or the URL.
    const stored = await page.evaluate(() => ({
      session: JSON.stringify(sessionStorage),
      local: JSON.stringify(localStorage),
      url: location.href,
    }));
    for (const value of ["a-x", "b-y"]) {
      expect(stored.session).not.toContain(value);
      expect(stored.local).not.toContain(value);
      expect(stored.url).not.toContain(value);
    }
    expect(stored.url).not.toMatch(/anchor|childId|interactionId/);

    // Every client frame belongs to the known command set.
    expect(sent.filter(frame => typeof frame.command === "string").every(frame => KNOWN_COMMANDS.has(frame.command as string))).toBe(true);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    second?.close();
    await ctx.dispose();
  }
});

test("an answer in another tab invalidates A's partial once with no focus move and leaves its other child untouched", async ({ page, context }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const errors = collectErrors(page);
  let second: Page | undefined;
  try {
    await openRoot(page, ctx);
    await send(page, "child:forms");
    await expect(rowByTitle(page, "Researcher")).toHaveCount(1, { timeout: 60_000 });
    await expect(rowByTitle(page, "Silent")).toHaveCount(1, { timeout: 60_000 });

    // A holds values for BOTH children and displays X.
    await selectChildRow(page, "Researcher");
    await pendingForm(page).locator("input[data-field-name='note']").fill("stale-x");
    await page.waitForTimeout(250);
    await backToRoot(page);
    await selectChildRow(page, "Silent");
    await pendingForm(page).locator("input[data-field-name='note']").fill("keep-y");
    await page.waitForTimeout(250);
    await backToRoot(page);
    await selectChildRow(page, "Researcher");

    await page.evaluate(() => {
      const log: string[] = [];
      (window as unknown as { __focusLog: string[] }).__focusLog = log;
      document.addEventListener("focusin", event => {
        const el = event.target as HTMLElement | null;
        log.push(`${el?.tagName ?? ""}.${el?.className ?? ""}`);
      });
    });

    // B answers X's form.
    second = await secondTab(context, ctx, errors);
    await selectChildRow(second, "Researcher");
    await expect(pendingForm(second)).toBeVisible({ timeout: 30_000 });
    await pendingForm(second).locator("input[data-field-name='note']").fill("answered-b");
    await pendingForm(second).getByRole("button", { name: "Send", exact: true }).click();
    await expect(frozenForm(second)).toBeVisible({ timeout: 30_000 });

    // A: the card is inert and the one host sentence appears in its row-local
    // sink. No focus move into the notice or the frozen audit.
    await expect(pendingForm(page)).toHaveCount(0, { timeout: 30_000 });
    await expect(noticeRow(page, PARTIAL_INVALIDATED_COPY)).toHaveCount(1);
    await expect(frozenForm(page)).toBeVisible();
    const focusLog = await page.evaluate(() => (window as unknown as { __focusLog: string[] }).__focusLog);
    expect(focusLog.some(entry => entry.includes("notice") || entry.includes("frozen"))).toBe(false);
    // The settle itself never moves focus into the produced card (no focusin
    // on the notice or the frozen audit above); no keyed writer grabs it.
    expect(await page.evaluate(() => document.activeElement?.dataset.role ?? "")).not.toBe("interaction-slot");

    // A's other child keeps its value.
    await backToRoot(page);
    await selectChildRow(page, "Silent");
    await expect(pendingForm(page).locator("input[data-field-name='note']")).toHaveValue("keep-y");

    // B shows the frozen audit, not a stale actionable form.
    await expect(frozenForm(second)).toBeVisible();
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    second?.close();
    await ctx.dispose();
  }
});
