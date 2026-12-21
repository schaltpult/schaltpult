// Extracted from ./agentsView.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 13-05 Task 1 (AV-22, D13-17): the Agents view in a real Chromium page —
// always-visible tier-1 actions (AV-03), icon-only buttons (AV-04), row menu
// via ellipsis + contextmenu (AV-05), hover/focus tier-2 reveal (AV-06),
// load-more (AV-09), the D13-11 key map (AV-12/AV-13), the revision gate
// (AV-15), theme-variable colors (AV-18), and reduced motion (AV-20).
import { test, expect } from "@playwright/test";
import {
  openAgentsRenderer,
  makeAgentRow,
  makeSessionRow,
  makeSnapshot,
  type AgentsRenderer,
} from "./support/agentsHarness.js";

async function intents(r: AgentsRenderer): Promise<Record<string, unknown>[]> {
  return (await r.sent()).filter((m) => m.command !== "agents/ready");
}

const TWO_AGENTS = [
  makeAgentRow("nobs", { expanded: true }),
  makeSessionRow("nobs", "s1"),
  makeSessionRow("nobs", "s2", { source: "live" }),
  makeAgentRow("other", { expanded: false }),
];

test("AV-04: every .icon-btn holds exactly one svg and no text", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openAgentsRenderer(ctx);
  try {
    await r.snapshot(makeSnapshot(1, TWO_AGENTS));
    const shapes = await r.page.locator(".icon-btn").evaluateAll((els) =>
      els.map((el) => ({
        svgs: el.querySelectorAll("svg").length,
        text: Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim() !== ""),
      })));
    expect(shapes.length).toBeGreaterThan(0);
    for (const s of shapes) {
      expect(s.svgs).toBe(1);
      expect(s.text).toBe(false);
    }
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("AV-09: load-more row appears only when snapshotted and posts agents/load-more", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openAgentsRenderer(ctx);
  try {
    const base = [makeAgentRow("nobs", { expanded: false })];
    await r.snapshot(makeSnapshot(1, base));
    await expect(r.page.locator(".agents-row[data-row-id='agent:nobs:load-more']")).toHaveCount(0);

    await r.snapshot(makeSnapshot(2, [
      makeAgentRow("nobs", { expanded: true }),
      {
        id: "agent:nobs:load-more", type: "load-more", level: 2,
        label: "Load more…", agentName: "nobs",
      },
    ]));
    const lm = r.page.locator(".agents-row[data-row-id='agent:nobs:load-more']");
    await expect(lm).toBeVisible();
    await lm.click();
    expect((await intents(r))).toContainEqual({ command: "agents/load-more", agentName: "nobs" });
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("AV-15: stale/equal revision snapshots leave the DOM unchanged", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openAgentsRenderer(ctx);
  try {
    await r.snapshot(makeSnapshot(5, TWO_AGENTS));
    const before = await r.page.locator(".agents-row .row-label").allTextContents();

    // Older rev with different content — ignored entirely.
    await r.snapshot(makeSnapshot(4, [makeAgentRow("ghost", { expanded: false })]));
    expect(await r.page.locator(".agents-row .row-label").allTextContents()).toEqual(before);

    // Duplicate JSON — ignored (no DOM churn, no focus steal).
    await r.snapshot(makeSnapshot(5, TWO_AGENTS));
    expect(await r.page.locator(".agents-row .row-label").allTextContents()).toEqual(before);
    expect(await r.page.locator(".agents-row").count()).toBe(4);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
