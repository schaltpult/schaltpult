// 52-06: real-Chromium evidence for multi-tab lease isolation, post-restore
// re-presentation and announcement uniqueness. Real server, real child agent,
// shipped bundle.
import { expect, type Page } from "@playwright/test";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { expectStatusNot } from "../support/messageBar";
import { typePrompt } from "./support/composer";
import { MEDIUM, EXTENDED } from "./support/timeouts";
import { nextFrames } from "../support/waits.js";
import {
  STALE_RESTART,
  crash,
  crashRow,
  noticeRows,
  observeStatus,
  presentExistingChat,
  recoveryCard,
  recoveryServer,
  restartCard,
  stalledCard,
  timeline,
  writesMatching,
} from "./support/recoveryFixture";

test.describe("multi-tab lease isolation (52-06)", () => {
  test("tab A arms and tab B sees no card; a confirm wins once and the late loser gets one stale warning", async ({ page, context }) => {
    test.setTimeout(EXTENDED);
    const ctx = await recoveryServer({ restore: "resume" });
    let second: Page | undefined;
    try {
      await openChat(page, ctx.server.url, ctx.project);
      second = await context.newPage();
      await presentExistingChat(second, ctx.server.url, ctx.project);
      await observeStatus(second);

      await typePrompt(page, "hold this turn");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      await expect(stalledCard(second)).toBeVisible({ timeout: 20_000 });

      // Tab A arms: only A renders the confirmation, B announces nothing.
      await stalledCard(page).getByRole("button", { name: "Restart the agent…" }).click();
      await expect(restartCard(page)).toBeVisible();
      await expect(restartCard(second)).toHaveCount(0);
      expect(await writesMatching(second, /^Restart Stall Agent in/)).toHaveLength(0);

      // B may arm its own independent lease.
      await stalledCard(second).getByRole("button", { name: "Restart the agent…" }).click();
      await expect(restartCard(second)).toBeVisible();
      const lateConfirm = await restartCard(second).getByRole("button", { name: "Restart now" }).elementHandle();

      // A confirms first; the shared lifecycle change withdraws B's card silently.
      await restartCard(page).getByRole("button", { name: "Restart now" }).click();
      await expect(restartCard(second)).toHaveCount(0, { timeout: 20_000 });
      await expect.poll(() => ctx.restoreCount("resume")).toBe(1);
      expect(await noticeRows(second).count()).toBe(0);
      expect(await writesMatching(second, /no longer valid/)).toHaveLength(0);

      // The losing tab's late confirm is answered with exactly one warning.
      await lateConfirm!.evaluate(el => (el as HTMLElement).click());
      const stale = noticeRows(second).first();
      await expect(stale).toHaveClass(/tone-warning/);
      await expect(stale).toHaveText(STALE_RESTART);
      await expect(noticeRows(second)).toHaveCount(1);
      expect(await writesMatching(second, /no longer valid/)).toHaveLength(1);
      expect(await ctx.restoreCount("resume")).toBe(1);
    } finally {
      await second?.close();
      await ctx.dispose();
    }
  });
});

test.describe("post-restore re-present (52-06)", () => {
  test("a load restore installs one row set, no empty flash and keeps a pinned viewport pinned", async ({ page }) => {
  test.setTimeout(MEDIUM);
    const ctx = await recoveryServer({ restore: "load", restoreReplayChunks: 30 });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await typePrompt(page, "bulk: long transcript");
      await expect(page.locator("#app .row.image")).toHaveCount(500, { timeout: 90_000 });
      await typePrompt(page, "hold this turn");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });

      const tl = timeline(page);
      await tl.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await expect.poll(() => tl.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(40);
      const pinnedBefore = await tl.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
      expect(pinnedBefore).toBeLessThan(40);

      // Record the smallest row population seen during the restore.
      await page.evaluate(() => {
        const el = document.querySelector("#app [data-role='timeline']");
        (window as unknown as { __minRows: number }).__minRows = el?.children.length ?? 0;
        if (el === null) return;
        new MutationObserver(() => {
          const state = window as unknown as { __minRows: number };
          if (el.children.length < state.__minRows) state.__minRows = el.children.length;
        }).observe(el, { childList: true });
      });
      const idsBefore = await tl.evaluate(el => Array.from(el.querySelectorAll<HTMLElement>("[data-id]")).map(row => row.dataset.id));

      await stalledCard(page).getByRole("button", { name: "Restart the agent…" }).click();
      await restartCard(page).getByRole("button", { name: "Restart now" }).click();
      await expect.poll(() => ctx.restoreCount("load"), { timeout: 30_000 }).toBe(1);
      await expect(stalledCard(page)).toHaveCount(0, { timeout: 30_000 });
      // The replayed row set landed before the row identity is read.
      await expect(page.locator("#app [data-role='timeline'] [data-role='row-tool']").filter({ hasText: "Replayed fragment" })).toHaveCount(30);

      // Exactly one row set: the load replay replaced the retained rows once.
      const idsAfter = await tl.evaluate(el => Array.from(el.querySelectorAll<HTMLElement>("[data-id]")).map(row => row.dataset.id));
      expect(idsAfter).toEqual([...new Set(idsAfter)]);
      expect(idsAfter).not.toEqual(idsBefore);
      await expect(page.locator("#app [data-role='timeline'] [data-role='row-tool']").filter({ hasText: "Replayed fragment" })).toHaveCount(30);
      await expect(page.locator("#app .row.image")).toHaveCount(0);
      expect(await page.locator("#app .row.crash").count()).toBe(0);
      expect(await page.evaluate(() => (window as unknown as { __minRows: number }).__minRows)).toBeGreaterThan(0);
      // Scroll anchoring settles after the re-presented row set has laid out.
      await expect.poll(async () => tl.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(40);
    } finally {
      await ctx.dispose();
    }
  });

  test("a failed reconnect rolls back to the pre-restore rows exactly once and keeps one crash row", async ({ page }) => {
  test.setTimeout(MEDIUM);
    const ctx = await recoveryServer({ restore: "resume", restoreFail: true, crashOnPrompt: true });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await typePrompt(page, "settle a turn");
      await expect(page.locator("#app [data-role='row-user']")).toHaveCount(1);
      await crash(page);
      const idsBefore = await timeline(page).evaluate(el => Array.from(el.querySelectorAll<HTMLElement>("[data-id]")).map(row => row.dataset.id));
      expect(await page.locator("#app .row.crash").count()).toBe(1);

      await crashRow(page).getByRole("button", { name: "Reconnect the agent" }).click();
      await expect(recoveryCard(page).locator(".msg")).toHaveText(/^Could not restore this session with Stall Agent in /, { timeout: 30_000 });
      await nextFrames(page, 2);
      const idsAfter = await timeline(page).evaluate(el => Array.from(el.querySelectorAll<HTMLElement>("[data-id]")).map(row => row.dataset.id));
      // Retained rows survive exactly once (prefix), then only new live content.
      expect(idsAfter.slice(0, idsBefore.length)).toEqual(idsBefore);
      expect(idsAfter).toEqual([...new Set(idsAfter)]);
      expect(await page.locator("#app .row.crash").count()).toBe(1);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("announcement uniqueness (52-06)", () => {
  test("snapshots, focus moves and another tab's actions write nothing", async ({ page, context }) => {
    test.setTimeout(EXTENDED);
    const ctx = await recoveryServer({ restore: "resume" });
    let second: Page | undefined;
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await typePrompt(page, "hold this turn");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      expect(await writesMatching(page, /^No agent activity for/)).toHaveLength(1);

      // Another tab's action and this tab's focus moves announce nothing.
      second = await context.newPage();
      await presentExistingChat(second, ctx.server.url, ctx.project);
      await observeStatus(second);
      await stalledCard(page).getByRole("button", { name: "Restart the agent…" }).click();
      await expect(restartCard(page)).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Restart now");
      await page.keyboard.press("Tab");
      await expect(restartCard(second)).toHaveCount(0);
      expect(await writesMatching(second, /^Restart Stall Agent in/)).toHaveLength(0);
      expect(await writesMatching(second, /^No agent activity for/)).toHaveLength(0);

      // A re-present (snapshot) of a chat holding a recovery kind is silent.
      await restartCard(page).getByRole("button", { name: "Keep waiting" }).click();
      // 2D: the arming tab's card headline is announced once (its own action); no other write.
      expect(await writesMatching(page, /^Restart Stall Agent in/)).toHaveLength(1);
      await expectStatusNot(page, STALE_RESTART);
    } finally {
      await second?.close();
      await ctx.dispose();
    }
  });
});
