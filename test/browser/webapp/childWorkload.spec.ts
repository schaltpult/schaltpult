// 56-14 (SUB-01, G-CLOSEOUT, T-56-41): the phase-sized child workload in real
// Chromium against the real built server, bundle and agent. One root announces
// ten children with a depth-three nested branch and streams 500 items into the
// selected child. Ten child switches are measured in the page from the click to
// the designation text changing; the p95 stays within P95_BUDGET_MS, the frames sent
// during the switches are navigation commands only, and no page error occurs.
// No DOM stubs and no route interception.
import { expect, type Page } from "@playwright/test";
import { sentFrames } from "./support/frames";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { percentile } from "../../support/workloadStats";
import { startSubagentServer } from "./support/subagentServer";

const CHILDREN = 10;
const ITEMS = 500;
const SWITCHES = 10;
// Load-tolerant ceiling: this spec shares the machine with the 4-worker webapp
// suite. With ten switches the p95 is the slowest one: the switch away from the
// child that is streaming, 460 to 586 ms on an idle machine. A value near the
// ceiling means that streaming blocks the page again. The strict 500 ms switch-paint budget is enforced by
// test/browser/soakBudgets.spec.ts, which runs alone on one worker.
const P95_BUDGET_MS = 1500;

type WireFrame = { command?: string; [key: string]: unknown };

async function childServer() {
  const ctx = await startSubagentServer({ prefix: "acp-child-workload" });
  return { ...ctx, waitForMarker: (prefix: string, minCount = 1): Promise<void> => ctx.waitForMarker(prefix, minCount, 120_000) };
}

type Ctx = Awaited<ReturnType<typeof childServer>>;

/** Navigation plus the local host-state commands the shell emits around a
 *  switch (per-tab child viewport, receipt acknowledgement). None of them
 *  reaches the agent. */
const LOCAL_COMMANDS = new Set([
  "overview/toggle-expand",
  "overview/toggle-idle-group",
  "overview/select-child",
  "overview/activate",
  "overview/next-input",
  "child/select",
  "child/viewport",
  "receipt/ack",
]);

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const card = (page: Page) => page.locator("#running-region .card").first();
const designation = (page: Page) => page.locator("[data-role='child-designation']");
const childRows = (page: Page) => page.locator("#running-region .card .child-row[data-child-id]");
const rowByTitle = (page: Page, title: string) =>
  childRows(page).filter({
    has: page.locator(".child-title", { hasText: new RegExp(`^${title.replace(/[()]/g, "\\$&")}$`) }),
  }).first();

test("phase-sized child workload stays fast and navigation-only in a real browser", async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(card(page).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });

    await composer(page).fill(`child:workload:${CHILDREN}:${ITEMS}`);
    await composer(page).press("Enter");
    await ctx.waitForMarker("child-workload:streaming");
    await ctx.waitForMarker("child-workload:announced");
    await expect(childRows(page).first()).toBeVisible({ timeout: 60_000 });
    await expect.poll(async () => childRows(page).count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(CHILDREN);

    // The agent retires Worker 1 and Worker 2 once its stream ends; a retired
    // child moves into the collapsed "Inactive subagents" group and its row is
    // hidden, so a switch that is still running then would click a hidden row.
    // Switch only between children that stay live, cycling through them.
    const RETIRING = new Set(["Worker 1", "Worker 2"]);
    const titles = await childRows(page).locator(".child-title").allTextContents();
    const live = titles.filter(title => !title.startsWith("Inactive subagents") && !RETIRING.has(title));
    expect(live.length).toBeGreaterThanOrEqual(2);
    const targets = Array.from({ length: SWITCHES }, (_, i) => live[i % live.length]!);

    const sentFrom = sent.length;
    const samples: number[] = [];
    for (const title of targets) {
      const started = Date.now();
      // Bounded: a row that never becomes clickable fails here, not at the test timeout.
      await rowByTitle(page, title).locator(".child-row-main").click({ timeout: 10_000 });
      await page.waitForFunction(
        expected => document.querySelector("[data-role='child-designation']")?.textContent?.includes(expected) === true,
        title,
        { timeout: 30_000 },
      );
      samples.push(Date.now() - started);
    }

    const p50 = percentile(samples, 0.5);
    const p95 = percentile(samples, 0.95);
    const max = Math.max(...samples);
    const commands = sent.slice(sentFrom).map(frame => frame.command).filter((command): command is string => typeof command === "string");
    const nonLocal = commands.filter(command => !LOCAL_COMMANDS.has(command));
    const acpCommands = commands.filter(command => command === "chat/send" || command.startsWith("session/"));
    testInfo.annotations.push({
      type: "PHASE56_WORKLOAD",
      description: JSON.stringify({
        children: CHILDREN,
        items: ITEMS,
        switches: samples.length,
        p50Ms: p50,
        p95Ms: p95,
        maxMs: max,
        nonLocalCommands: nonLocal.length,
      }),
    });
    expect(p95, `switch p95 ${p95}ms`).toBeLessThanOrEqual(P95_BUDGET_MS);
    expect(nonLocal, "switches send only local navigation and host-state commands").toEqual([]);
    expect(acpCommands, "switches send no ACP navigation or prompt").toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
