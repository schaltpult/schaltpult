// Extracted from ./childView.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 21-06 (INSP-02/AC-07, Plan 03/04 shapes): the restricted child Chat view in
// a real Chromium page — the header strip (designation, breadcrumb, pinned
// notice, cancel hint), the timeline rendering the child's own items, and the
// PHYSICAL ABSENCE of every forbidden control (no disabled ghost chrome).
import { test, expect, type BrowserContext } from "@playwright/test";
import { openRenderer, showChild, type Renderer } from "./support/rendererHarness.js";

/** Plan 03 payload shape (protocol.ts show-child). */
async function childItems(r: Renderer): Promise<void> {
  await r.receive({
    t: "snapshot", chatId: "root1", childId: "ch-1", rev: 1,
    items: [
      { type: "agent", id: "m1", html: "<p>Child asks for the go-ahead</p>" },
      { type: "agent", id: "m2", html: "<p>Second child item</p>" },
    ],
  });
}

/** Marks a live element with an expando so a later query proves identity. */
async function mark(page: Renderer["page"], selector: string): Promise<void> {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) (el as unknown as Record<string, unknown>).__b31mark = true;
  }, selector);
}

async function isMarked(page: Renderer["page"], selector: string): Promise<boolean> {
  return page.evaluate((sel) =>
    (document.querySelector(sel) as unknown as { __b31mark?: boolean } | null)?.__b31mark === true, selector);
}

function userIntents(r: Renderer): Promise<Record<string, unknown>[]> {
  return r.sent().then((msgs) =>
    msgs.filter((m) => (m as { command?: string }).command !== undefined));
}

async function openChild(ctx: BrowserContext): Promise<Renderer> {
  const r = await openRenderer(ctx);
  await r.receive(showChild());
  await childItems(r);
  return r;
}

// Every control the restricted view must PHYSICALLY omit (count === 0 — no
// disabled ghost chrome; AC-07/SUB-08).
const FORBIDDEN: [string, string][] = [
  ["prompt composer textarea", "[data-role='composer-input']"],
  ["composer send/stop button", "\[data-role='composer-btn'\]"],
  ["attachment controls", "[data-role='composer-attach']"],
  ["queue preview", "[data-role='queue-preview']"],
  ["slash popup", "[data-role='slash-popup']"],
  ["session options opener", "[data-role='options-opener']"],
  ["status bar", "[data-role='status-bar']"],
  ["root chat header (banner)", "[data-role=banner-title]"],
  ["rename-as-root control", ".chat-rename"],
];

test("child view: header strip present (designation, breadcrumb, notice, cancel), timeline renders child items", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openChild(ctx);
  try {
    await expect(r.page.locator("[data-role='child-designation']")).toHaveText("Subagent · Researcher");
    const crumbs = r.page.locator("[data-role='child-breadcrumb'] .crumb");
    await expect(crumbs).toHaveCount(2);
    await expect(crumbs.nth(0)).toHaveText("Root conversation");
    await expect(crumbs.nth(1)).toHaveText("Researcher");
    await expect(r.page.locator("[data-role='child-notice']")).toHaveText("Work assigned by the parent agent — replies are not available here.");
    await expect(r.page.locator("[data-role='child-cancel']")).toBeVisible();
    // Timeline renders the child's own items.
    await expect(r.page.locator("[data-role='timeline']")).toContainText("Child asks for the go-ahead");
    await expect(r.page.locator("[data-role='timeline']")).toContainText("Second child item");
    // Read-only usage/context footer (SUB-13) — no usage reported stays unknown.
    await expect(r.page.locator("[data-role='child-usage']")).toHaveText("Context unavailable");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("child view: forbidden chrome is physically absent (count === 0)", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openChild(ctx);
  try {
    for (const [name, sel] of FORBIDDEN) {
      expect(await r.page.locator(sel).count(), `${name} physically absent`).toBe(0);
    }
    // No composer module at all (not just hidden).
    expect(await r.page.locator("textarea").count()).toBe(0);
    // No root-owned mode/model/rename/close surfaces either.
    expect(await r.page.locator("[data-role='child-cancelling']").count()).toBe(0); // not cancelling
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("child view: breadcrumb links post local select intents only (root crumb childless, child crumb targeted)", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openChild(ctx);
  try {
    await r.page.locator("[data-role='child-breadcrumb'] .crumb").nth(0).click();
    await r.page.locator("[data-role='child-breadcrumb'] .crumb").nth(1).click();
    const intents = await userIntents(r);
    const rootSelect = intents.find((m) => m.command === "child/select" && m.chatId === "root1" && !("childId" in m));
    expect(rootSelect, "root crumb posts a childless local select").toBeTruthy();
    const childSelect = intents.find((m) => m.command === "child/select" && m.chatId === "root1" && m.childId === "ch-1");
    expect(childSelect, "child crumb posts a child-targeted local select").toBeTruthy();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("child view: a foreign-child snapshot never repaints the displayed child", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openChild(ctx);
  try {
    await expect(r.page.locator('[data-id="m1"]')).toHaveCount(1);
    await mark(r.page, "[data-role='timeline']");
    await mark(r.page, '[data-id="m1"]');

    await r.receive({
      t: "snapshot", chatId: "root1", childId: "ch-2", rev: 9,
      items: [{ type: "agent", id: "foreign", html: "<p>another child's item</p>" }],
    });

    expect(await isMarked(r.page, "[data-role='timeline']"), "[data-role='timeline'] is not re-created").toBe(true);
    expect(await isMarked(r.page, '[data-id="m1"]'), "the displayed row keeps identity").toBe(true);
    await expect(r.page.locator('[data-id="foreign"]')).toHaveCount(0);
    await expect(r.page.locator("[data-role='timeline']")).toContainText("Child asks for the go-ahead");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
