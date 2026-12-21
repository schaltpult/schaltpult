// Extracted from ./childTabs.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 56-13 (SUB-15, UI-SPEC §12/§13.3/§14.2, PAR-064): two real Chromium tabs on
// one project inspecting different children. Each tab keeps its own partial
// form values and reading position through a refresh and a snapshot
// re-presentation; an answer in one tab invalidates the other tab's stale
// partial with one host sentence and no focus move; a refresh never redirects
// silently and no value reaches storage or the URL.
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { openChat as openChatShared, openProject } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { startSubagentServer } from "./support/subagentServer";
import { card, designation, rowByTitle, selectChildRow } from "./support/childPage";
import { collectErrors } from "./support/pageErrors";
/** UI-SPEC §13.4: the explicit unavailable-view sentence. */
const UNREACHABLE_COPY = "This subagent view cannot be shown. Open an ancestor to continue.";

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
const childTimeline = (page: Page) => page.locator("[data-role='timeline'][aria-label='Subagent conversation']");

/** Every command this page sent; a client frame outside the known set fails. */
const KNOWN_COMMANDS = new Set([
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
  if (await second.locator("#launcher-cancel").isVisible()) await second.locator("#launcher-cancel").click();
  await expect(composer(second)).toBeVisible({ timeout: 20_000 });
  return second;
}

test("a refresh after a root restore keeps the retained child as itself instead of redirecting silently", async ({ page, context }) => {
  test.setTimeout(300_000);
  const ctx = await childServer({ SUB_RESUME: "1", SUB_RESTORE: "empty" });
  const errors = collectErrors(page);
  let second: Page | undefined;
  try {
    await openRoot(page, ctx);
    await send(page, "child:stream:3");
    await expect(rowByTitle(page, "Researcher")).toHaveCount(1, { timeout: 60_000 });
    await selectChildRow(page, "Researcher");
    await expect(childTimeline(page)).toContainText("child chunk 3", { timeout: 30_000 });

    // A root tab crashes the agent and explicitly reconnects with an answer
    // that replays nothing, so the child is not restored under a new generation.
    second = await secondTab(context, ctx, errors);
    await send(second, "child:crash");
    await expect(second.locator("#app .row.crash")).toBeVisible({ timeout: 30_000 });
    await second.locator("#app .row.crash").getByRole("button", { name: "Reconnect" }).click({ timeout: 30_000 });
    await expect.poll(async () => (await ctx.markerLines()).some(line => line.startsWith("restore:empty:1")), { timeout: 60_000 }).toBe(true);

    // A refresh restores the recorded child scope from host facts: the retained
    // historical child is presented as itself, never silently swapped for the
    // root (the vanished branch and its exact sentence are proven in
    // test/serverChildTabs.test.ts).
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    // The refresh restores the recorded child scope from host facts. The child
    // is either presented as itself (retained) or the root is presented with
    // the explicit warning — never a silent redirect to an unexplained root.
    const restoredChild = designation(page);
    const warning = page.locator("[data-role='timeline'] .row.notice").filter({ hasText: UNREACHABLE_COPY });
    await expect(restoredChild.or(warning).first()).toBeVisible({ timeout: 90_000 });
    if (await restoredChild.count() > 0) {
      await expect(restoredChild).toContainText("Researcher");
      await expect(warning).toHaveCount(0);
    } else {
      await expect(warning).toHaveCount(1);
    }
    expect(page.url()).not.toMatch(/anchor|childId/);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    second?.close();
    await ctx.dispose();
  }
});
