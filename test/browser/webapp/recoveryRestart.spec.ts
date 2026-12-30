// 52-06: real-Chromium evidence for explicit restart, crash-row reconnect and
// the explicit new session. Real server, real child agent, shipped bundle.
import { expect } from "@playwright/test";
import { sentFrames } from "./support/frames";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { composer, typePrompt } from "./support/composer";
import { MEDIUM } from "./support/timeouts";
import {
  cards,
  crash,
  crashRow,
  noticeRows,
  observeStatus,
  reachRestoreFailed,
  recoveryCard,
  recoveryServer,
  restartCard,
  stalledCard,
  timeline,
  writesMatching,
} from "./support/recoveryFixture";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: MEDIUM });

test.describe("explicit restart (52-06)", () => {
  test("arming from the stalled card moves focus once; cancel returns to the opener; confirm restores with the draft and queue", async ({ page }) => {
    const ctx = await recoveryServer({ restore: "resume", refuseText: "refuse-me" });
    const frames = sentFrames<{ command?: string }>(page);
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      // A failed send is retained work too: it must survive the restart.
      await typePrompt(page, "refuse-me now");
      await expect(page.locator(".failed-work-row").filter({ hasText: "refuse-me now" })).toBeVisible({ timeout: 20_000 });
      await typePrompt(page, "hold this turn");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      // A queued follow-up is retained work, not a prompt replay.
      await typePrompt(page, "queued while running");
      await expect(page.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(1);
      await composer(page).fill("unsent restart draft");

      // Arm: focus lands on Restart now exactly once.
      await stalledCard(page).getByRole("button", { name: "Restart the agent…" }).click();
      await expect(restartCard(page)).toBeVisible();
      await expect(restartCard(page).locator(".msg")).toHaveText(/^Restart Stall Agent in .+\? The running turn stops immediately\.$/);
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Restart now");
      // A later rerender/focus elsewhere never re-focuses the card.
      await page.keyboard.press("Tab");
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Keep waiting");

      // Escape cancels only the confirmation and returns focus to the opener.
      await page.keyboard.press("Escape");
      await expect(restartCard(page)).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Restart the agent…");

      // Keep waiting does the same and withdraws silently.
      await stalledCard(page).getByRole("button", { name: "Restart the agent…" }).click();
      await restartCard(page).getByRole("button", { name: "Keep waiting" }).click();
      await expect(restartCard(page)).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Restart the agent…");
      await expect(noticeRows(page).filter({ hasText: "no longer valid" })).toHaveCount(0);

      // Confirm restores the same chat through session/resume.
      await stalledCard(page).getByRole("button", { name: "Restart the agent…" }).click();
      await restartCard(page).getByRole("button", { name: "Restart now" }).click();
      await expect(composer(page)).toHaveValue("unsent restart draft", { timeout: 30_000 });
      await expect.poll(() => ctx.restoreCount("resume")).toBe(1);
      // The queued prompt survives the restart: it is delivered exactly once
      // to the restored session, never lost and never duplicated.
      await expect(page.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(0);
      await expect(page.locator("#app [data-role='row-user']", { hasText: "queued while running" })).toHaveCount(1);
      await expect(page.locator(".failed-work-row").filter({ hasText: "refuse-me now" })).toBeVisible();
      expect(frames.filter(frame => frame.command === "recovery/restart-confirm")).toHaveLength(1);
      // One polite health sentence, nothing for the restore itself. 2D: the restart card's own
      // headline is one polite message per arming (three armings above), never one per snapshot.
      expect(await writesMatching(page, /^No agent activity for/)).toHaveLength(1);
      expect(await writesMatching(page, /^Restart Stall Agent in/)).toHaveLength(3);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("crash-row reconnect (52-06)", () => {
  test("Reconnect is single-shot while in flight and restores the same chat with the draft", async ({ page }) => {
    const ctx = await recoveryServer({ restore: "resume", crashOnPrompt: true });
    const frames = sentFrames<{ command?: string }>(page);
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await crash(page);
      await composer(page).fill("draft after crash");

      const before = ctx.spawnedCount();
      const reconnect = crashRow(page).getByRole("button", { name: "Reconnect the agent" });
      await reconnect.click();
      await expect(reconnect).toHaveAttribute("aria-busy", "true");
      await expect(reconnect).toHaveAttribute("aria-disabled", "true");
      // A second activation is inert: exactly one intent left this tab.
      await reconnect.click({ force: true });
      await expect.poll(() => frames.filter(frame => frame.command === "chat/reconnect")).toHaveLength(1);

      // The historical crash row stays; the restore itself completed once.
      await expect.poll(() => ctx.restoreCount("resume")).toBe(1);
      await expect(composer(page)).toHaveValue("draft after crash");
      await expect(reconnect).not.toHaveAttribute("aria-busy", "true");
      expect(await ctx.spawnedCount()).toBe(before + 1);
      // One crash row, no duplicate; no prompt was replayed by the restore.
      await expect(crashRow(page)).toHaveCount(1);
      await expect(page.locator("#app [data-role='row-user']")).toHaveCount(1);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("explicit new session (52-06)", () => {
  test("the confirm variant, its focus rules, and the draft that moves only on success", async ({ page }) => {
    const ctx = await recoveryServer({ restore: "resume", restoreFail: true });
    const frames = sentFrames<{ command?: string }>(page);
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await reachRestoreFailed(page);
      await composer(page).fill("unsent fresh-session draft");
      await expect.poll(() => frames.some(frame => frame.command === "chat/draft" && (frame as { text?: string }).text === "unsent fresh-session draft")).toBe(true);

      // Arm: the confirm variant replaces the actions and focuses Start once.
      await recoveryCard(page).getByRole("button", { name: "Start a new session" }).click();
      await expect(recoveryCard(page).locator(".msg")).toHaveText(/^Start a new session with Stall Agent in .+\? The previous agent context will not carry over\. Your unsent message will be kept\.$/);
      await expect(recoveryCard(page).locator(".btn-row button")).toHaveCount(2);
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Start a new session");

      // Keep this chat dismisses and focuses the non-confirm Start button.
      await recoveryCard(page).getByRole("button", { name: "Keep this chat" }).click();
      await expect(recoveryCard(page).locator(".msg")).toHaveText(/^Could not restore this session with Stall Agent in /);
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Start a new session");
      expect(await cards(page).count()).toBe(1);

      // Confirm creates the new chat; the draft appears there only after success.
      await recoveryCard(page).getByRole("button", { name: "Start a new session" }).click();
      await expect(recoveryCard(page).locator(".msg")).toHaveText(/^Start a new session with Stall Agent in /);
      await recoveryCard(page).getByRole("button", { name: "Start a new session" }).click();
      await expect(cards(page)).toHaveCount(2, { timeout: 30_000 });
      const agentNames = await cards(page).locator("[data-role='card-agent']").allTextContents();
      expect(agentNames).toHaveLength(2);
      for (const line of agentNames) expect(line).toBe("Stall Agent");
      const agentPaths = await cards(page).locator("[data-role='card-agent']").evaluateAll(rows => rows.map(row => row.getAttribute("title")));
      expect(new Set(agentPaths)).toEqual(new Set([ctx.project]));

      // The draft moved to the new chat only after the host confirmed it.
      const newCard = cards(page).filter({ has: page.locator("[data-role='card-title']", { hasText: "Chat 2" }) });
      await expect(newCard).toHaveCount(1);
      await newCard.locator("[data-role='card-main']").click();
      await expect(page.locator("#chat-region-title")).toHaveText("Chat 2");
      await expect(composer(page)).toHaveValue("unsent fresh-session draft", { timeout: 20_000 });
      // The old chat kept its transcript and no longer holds the moved draft.
      const oldCard = cards(page).filter({ has: page.locator("[data-role='card-title']", { hasText: "Chat 1" }) });
      await oldCard.locator("[data-role='card-main']").click();
      await expect(composer(page)).toHaveValue("");
      await expect(timeline(page)).toContainText("Smoke stream");


    } finally {
      await ctx.dispose();
    }
  });
});
