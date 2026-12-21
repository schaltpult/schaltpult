// 38-03 (UXR-04/UXR-09): the counts-adjacent next-input action in real
// Chromium — 320px reachability, untargeted intent, card and child reveal,
// the starvation guard, one-snapshot consumption and the hidden zero state.
import { test, expect } from "@playwright/test";
import {
  makeCard,
  makeChild,
  makeSnapshot,
  openOverviewRenderer,
  type OverviewRenderer,
} from "./support/overviewHarness.js";

async function userIntents(r: OverviewRenderer): Promise<Record<string, unknown>[]> {
  return (await r.sent()).filter((m) => m.command !== "overview/ready" && m.command !== "overview/local-ui");
}

test("counts action posts an untargeted next-input intent at 320px", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    const cards = Array.from({ length: 40 }, (_, i) => makeCard(`c${i}`, i === 35 ? { primary: "needs-input" } : {}));
    await r.snapshot(makeSnapshot(1, cards, {
      counts: { open: 1234, working: 999, needsInput: 1, errors: 999 },
    }));
    const button = r.page.locator(".overview-next-input");
    await expect(button).toBeInViewport();
    await button.click();
    expect((await userIntents(r)).at(-1)).toEqual({ command: "overview/next-input" });
    const style = await r.page.locator(".overview-counts-text").evaluate((el) => {
      const cs = getComputedStyle(el);
      return { textOverflow: cs.textOverflow, whiteSpace: cs.whiteSpace };
    });
    expect(style).toEqual({ textOverflow: "ellipsis", whiteSpace: "nowrap" });
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("reveal scrolls the owning card into the viewport and keeps the button focused", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    const cards = Array.from({ length: 40 }, (_, i) => makeCard(`c${i}`, i === 35 ? { primary: "needs-input" } : {}));
    const counts = { open: 40, needsInput: 1 };
    await r.snapshot(makeSnapshot(1, cards, { counts }));
    await r.page.locator(".overview-next-input").click();
    await r.snapshot(makeSnapshot(2, cards, { counts, selection: { t: "conversation", chatId: "c35" } }));
    await expect(r.page.locator(".card[data-chat-id='c35']")).toBeInViewport();
    await expect(r.page.locator(".overview-next-input")).toBeFocused();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("reveal scrolls a selected child row after its owning card", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    const children = Array.from({ length: 30 }, (_, i) =>
      makeChild(i === 29 ? "deep" : `k${i}`, i === 29 ? { needsInput: true } : {}));
    const cards = [makeCard("root", { children })];
    const counts = { open: 1, needsInput: 1 };
    await r.snapshot(makeSnapshot(1, cards, { counts }));
    await r.page.locator(".overview-next-input").click();
    await r.snapshot(makeSnapshot(2, cards, { counts, selection: { t: "child", chatId: "root", childId: "deep" } }));
    await expect(r.page.locator(".card[data-chat-id='root']")).toBeInViewport();
    await expect(r.page.locator("[data-child-id='deep']")).toBeInViewport();
    await expect(r.page.locator(".overview-next-input")).toBeFocused();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("single already-selected needs-input card reveals at click time", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    const cards = Array.from({ length: 40 }, (_, i) => makeCard(`c${i}`, i === 35 ? { primary: "needs-input" } : {}));
    await r.snapshot(makeSnapshot(1, cards, {
      counts: { open: 40, needsInput: 1 },
      selection: { t: "conversation", chatId: "c35" },
    }));
    const card = r.page.locator(".card[data-chat-id='c35']");
    await r.page.locator("[data-role='overview-list']").evaluate((el) => { el.scrollTop = 0; });
    await expect(card).not.toBeInViewport();
    await r.page.locator(".overview-next-input").click();
    await expect(card).toBeInViewport();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("a different selection after a click is revealed once, then consumed", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    const cards = Array.from({ length: 40 }, (_, i) => makeCard(`c${i}`, i === 35 ? { primary: "needs-input" } : {}));
    const counts = { open: 40, needsInput: 1 };
    await r.snapshot(makeSnapshot(1, cards, { counts, selection: { t: "conversation", chatId: "c35" } }));
    await r.page.locator(".overview-next-input").click();
    await r.snapshot(makeSnapshot(2, cards, { counts, selection: { t: "conversation", chatId: "c10" } }));
    await expect(r.page.locator(".card[data-chat-id='c10']")).toBeInViewport();
    const before = await r.page.locator("[data-role='overview-list']").evaluate((el) => el.scrollTop);
    await r.snapshot(makeSnapshot(3, cards, { counts, selection: { t: "conversation", chatId: "c20" } }));
    const after = await r.page.locator("[data-role='overview-list']").evaluate((el) => el.scrollTop);
    expect(after).toBe(before);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("zero needs-input hides the action and a none selection reveals nothing", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    const cards = Array.from({ length: 40 }, (_, i) => makeCard(`c${i}`));
    await r.snapshot(makeSnapshot(1, cards, { counts: { open: 40 }, selection: { t: "none" } }));
    await expect(r.page.locator(".overview-next-input")).toBeHidden();
    // Rearm: one input target makes the action visible again so a real
    // request exists before the none selection clears it.
    await r.snapshot(makeSnapshot(2, cards, { counts: { open: 40, needsInput: 1 }, selection: { t: "none" } }));
    await r.page.locator(".overview-next-input").click();
    const before = await r.page.locator("[data-role='overview-list']").evaluate((el) => el.scrollTop);
    await r.snapshot(makeSnapshot(3, cards, { counts: { open: 40, needsInput: 1 }, selection: { t: "none" } }));
    await r.snapshot(makeSnapshot(4, cards, { counts: { open: 40, needsInput: 1 }, selection: { t: "conversation", chatId: "c20" } }));
    const after = await r.page.locator("[data-role='overview-list']").evaluate((el) => el.scrollTop);
    expect(after, "a none selection clears the request; the later selection does not scroll").toBe(before);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
