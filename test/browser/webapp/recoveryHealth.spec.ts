// 52-06 (HEALTH-01/HEALTH-02): real-Chromium evidence for the live health
// surface: the stalled card, the overview health line, dismissal, the header
// inactivity bar and the announcement rules. Real server, real child agent,
// shipped bundle — no DOM stubs.
import { expect, type Page } from "@playwright/test";
import { sentFrames } from "./support/frames";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { expectNoStatus, expectStatusNot, statusGlyph, statusLine } from "../support/messageBar";
import { composer, typePrompt, composerButton } from "./support/composer";
import { MEDIUM, EXTENDED } from "./support/timeouts";
import {
  STALLED_COPY,
  cards,
  healthBarText,
  healthDismiss,
  observeStatus,
  overviewAlert,
  overviewHealth,
  presentExistingChat,
  reachRestoreFailed,
  recoveryCard,
  recoveryServer,
  stalledCard,
  stalledDismiss,
  status,
  writesMatching,
} from "./support/recoveryFixture";

test.describe("live health (52-01, HEALTH-01)", () => {
  test("a live stall renders the verbatim card and overview line, announces once and clears with progress", async ({ page }) => {
  test.setTimeout(MEDIUM);
    const ctx = await recoveryServer({ progressDelayMs: 4_000 });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await expect(stalledCard(page)).toHaveCount(0);
      await expect(overviewHealth(page)).toBeHidden();

      await typePrompt(page, "stay silent");

      // Both surfaces render from the same host fact, in place.
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      await expect(stalledCard(page).locator(".msg")).toHaveText(STALLED_COPY);
      await expect(stalledCard(page).locator(".stalled-restart-detail")).toContainText("never resends your prompt");
      await expect(overviewHealth(page)).toBeVisible();
      await expect(overviewHealth(page)).toHaveText(/^Possibly stalled · no agent progress for \d+s \(threshold 1s\)$/);
      await expect.poll(async () => writesMatching(page, /^No agent activity for/).then(writes => writes.length)).toBe(1);

      // Observe-only: no attention rank, badge or Next-input target changes.
      await expect(page.locator("#running-region [data-role='running-card'] [data-role='card-state']").first()).not.toHaveText(/needs input/i);
      await expect(page.locator("#running-region [data-role='running-card'] [data-role='unread-dot']").first()).toBeHidden();

      // The next accepted progress clears both surfaces without a notice.
      await expect(stalledCard(page)).toHaveCount(0, { timeout: 20_000 });
      await expect(overviewHealth(page)).toBeHidden({ timeout: 20_000 });
      expect(await writesMatching(page, /^No agent activity for/)).toHaveLength(1);
      // WR-02: the persistent warning line is cleared with the condition.
      await expectNoStatus(page);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("stale banner after a same-chat re-presentation", () => {
  test("re-presenting the stalled chat never wedges the header warning after progress", async ({ page }) => {
  test.setTimeout(MEDIUM);
    const ctx = await recoveryServer({ progressDelayMs: 5_000 });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await typePrompt(page, "stay silent");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      await expect(status(page)).toHaveText(STALLED_COPY);

      // overview/activate on the current chat is a real re-presentation.
      await cards(page).first().locator("[data-role='card-main']").click();
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      await expect(status(page)).toHaveText(STALLED_COPY);

      // The delayed progress ends the stall; the header must clear.
      await expect(composerButton(page)).toHaveText("Send", { timeout: 20_000 });
      await expectNoStatus(page, { timeout: 20_000 });
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("inactivity warning dismissal", () => {
  test("the chat warning X removes the card, survives an unrelated re-render, and returns for a new stall", async ({ page }) => {
  test.setTimeout(MEDIUM);
    const ctx = await recoveryServer({ progressDelayMs: 3_000 });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await typePrompt(page, "stay silent");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      // The shared .consent warning border is actually painted in the webapp.
      await expect(stalledCard(page)).toHaveCSS("border-top-style", "solid");
      await expect(stalledCard(page)).toHaveCSS("border-top-width", "1px");
      await expect(stalledDismiss(page)).toBeVisible();

      await stalledDismiss(page).click();
      await expect(stalledCard(page)).toHaveCount(0);
      // 52-WR-03: the one dismissal hides the header bar and the overview alert.
      await expectNoStatus(page);
      await expect(overviewAlert(page)).toBeHidden();
      // Focus is not stranded on the removed control.
      await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-role") ?? ""))
        .toBe("composer-input");

      // An unrelated composer update and a queued prompt must not resurrect it.
      await composer(page).type("draft after dismiss");
      await typePrompt(page, "queued while stalled");
      await expect(page.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(1);
      await expect(stalledCard(page)).toHaveCount(0);

      // Health clears (the delayed progress ends the turn) and the queued prompt
      // starts a new stalled turn — the dismissal is over, so the card returns.
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      await expect(stalledCard(page).locator(".msg")).toHaveText(STALLED_COPY);
    } finally {
      await ctx.dispose();
    }
  });

  test("the overview warning X hides the alert row while card activation and a later stall still work", async ({ page }) => {
  test.setTimeout(MEDIUM);
    const ctx = await recoveryServer({ progressDelayMs: 3_000 });
    const frames = sentFrames<{ command?: string }>(page);
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await typePrompt(page, "stay silent");
      await expect(overviewAlert(page)).toBeVisible({ timeout: 20_000 });
      await expect(overviewAlert(page)).toHaveCSS("border-top-width", "1px");
      await expect(cards(page).first().locator("[data-role='card-main']")).toHaveAttribute("aria-label", /possibly stalled/);

      await overviewAlert(page).getByRole("button", { name: /^Dismiss inactivity warning/ }).click();
      await expect.poll(() => frames.filter(frame => frame.command === "chat/dismiss-health").length).toBe(1);
      const sent = frames.find(frame => frame.command === "chat/dismiss-health") as
        | { chatId?: string; generation?: number; turnToken?: number }
        | undefined;
      expect(sent?.chatId).toBeTruthy();
      expect(typeof sent?.generation).toBe("number");
      expect(typeof sent?.turnToken).toBe("number");
      await expect(overviewAlert(page)).toBeHidden();
      await expect(overviewHealth(page)).toBeHidden();
      // 52-WR-03: the overview X hides the header bar and the transcript card too.
      await expectNoStatus(page);
      await expect(stalledCard(page)).toHaveCount(0);
      await expect(cards(page).first().locator("[data-role='card-main']")).not.toHaveAttribute("aria-label", /possibly stalled/);

      // The activation control is untouched by the dismissal.
      await cards(page).first().locator("[data-role='card-main']").click();
      await expect(composer(page)).toBeVisible();

      // A healthy snapshot drops the dismissal; the next stall shows it again.
      await expect(composerButton(page)).toHaveText("Send", { timeout: 20_000 });
      await typePrompt(page, "stay silent again");
      await expect(overviewAlert(page)).toBeVisible({ timeout: 20_000 });
      await expect(overviewHealth(page)).toHaveText(/^Possibly stalled · no agent progress for \d+s \(threshold 1s\)$/);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("header inactivity bar (52-WR-03)", () => {
  test("the bar carries the exact sentence and its X hides the header, card and overview alert", async ({ page }) => {
  test.setTimeout(MEDIUM);
    const ctx = await recoveryServer({ progressDelayMs: 6_000 });
    const frames = sentFrames<{ command?: string }>(page);
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await typePrompt(page, "stay silent");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });

      await expect(statusLine(page)).toBeVisible();
      await expect(statusGlyph(page)).toHaveAttribute("data-severity", "warning");
      await expect(healthBarText(page)).toHaveText(STALLED_COPY);
      await expect(healthDismiss(page)).toBeVisible();
      await expect(healthDismiss(page)).toHaveAttribute("aria-label", "Dismiss");

      // 4D: the header entry is the host's message; its X dismisses that message (key + episode).
      await healthDismiss(page).click();
      await expect.poll(() => frames.filter(frame => frame.command === "message/dismiss").length).toBe(1);
      const sent = frames.find(frame => frame.command === "message/dismiss") as
        | { key?: string; episode?: number }
        | undefined;
      expect(sent?.key).toMatch(/^card:stalled:/);
      expect(typeof sent?.episode).toBe("number");
      await expectNoStatus(page);
      await expectNoStatus(page);
      await expect(stalledCard(page)).toHaveCount(0);
      await expect(overviewAlert(page)).toBeHidden();
      await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-role") ?? ""))
        .toBe("composer-input");

      // A same-chat re-presentation rehydrates the host fact silently.
      await cards(page).first().locator("[data-role='card-main']").click();
      await expectNoStatus(page);
      await expect(stalledCard(page)).toHaveCount(0);
      await expect(overviewAlert(page)).toBeHidden();
      // The single transition announced once; the dismissal added no sentence.
      expect(await writesMatching(page, /^No agent activity for/)).toHaveLength(1);
    } finally {
      await ctx.dispose();
    }
  });

  test("one tab's header X hides the same stall in another tab showing the chat", async ({ page, context }) => {
    test.setTimeout(EXTENDED);
    const ctx = await recoveryServer({ progressDelayMs: 10_000 });
    let second: Page | undefined;
    try {
      await openChat(page, ctx.server.url, ctx.project);
      second = await context.newPage();
      await presentExistingChat(second, ctx.server.url, ctx.project);

      await typePrompt(page, "stay silent");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      await expect(stalledCard(second)).toBeVisible({ timeout: 20_000 });
      await expect(statusLine(second)).toBeVisible();

      await healthDismiss(page).click();
      await expect(stalledCard(page)).toHaveCount(0);
      await expectNoStatus(page);
      await expect(stalledCard(second)).toHaveCount(0, { timeout: 20_000 });
      await expectNoStatus(second);
      await expect(overviewAlert(second)).toBeHidden();
    } finally {
      await second?.close();
      await ctx.dispose();
    }
  });

  test("a non-health persistent bar dismisses only the header; its recovery card remains", async ({ page }) => {
  test.setTimeout(MEDIUM);
    const ctx = await recoveryServer({ restore: "resume", restoreFail: true });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await reachRestoreFailed(page);
      await expect(recoveryCard(page)).toBeVisible();
      await expect(statusLine(page)).toBeVisible();
      await expect(healthBarText(page)).toHaveText(/^Couldn't restore the previous session: /);
      await expect(healthDismiss(page)).toHaveAttribute("aria-label", "Dismiss");

      await healthDismiss(page).click();
      // 2D: the dismissed entry leaves the line; the card's own headline (a second,
      // sticky entry for the same failure) may take its place, so the line no longer
      // says the notice text.
      await expectStatusNot(page, /^Couldn't restore the previous session: /);
      // The recovery card is the action owner; the header-only dismissal keeps it.
      await expect(recoveryCard(page)).toBeVisible();
      await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-role") ?? ""))
        .toBe("composer-input");

      // The same sentence on a re-presentation stays suppressed.
      await cards(page).first().locator("[data-role='card-main']").click();
      await expect(recoveryCard(page)).toBeVisible();
      await expectStatusNot(page, /^Couldn't restore the previous session: /);
    } finally {
      await ctx.dispose();
    }
  });

  test("a threshold change updates the visible detail without a second announcement", async ({ page }) => {
    test.setTimeout(EXTENDED);
    const ctx = await recoveryServer({ thresholdSeconds: 5, progressDelayMs: 30_000 });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await typePrompt(page, "stay silent");
      await expect(stalledCard(page)).toBeVisible({ timeout: 25_000 });
      await expect(healthBarText(page)).toHaveText(/\(inactivity warning after 5s\)/);
      expect(await writesMatching(page, /^No agent activity for/)).toHaveLength(1);

      await stalledCard(page).getByRole("button", { name: "Inactivity warning settings" }).click();
      await expect(page.locator("#settings-panel")).toBeVisible();
      const input = page.locator("#settings-list li.settings-row[data-key='inactivityWarningSeconds'] [data-role='settings-value']");
      await input.fill("1");
      await input.press("Enter");
      await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "saved");

      // The visible line follows the new detail; the update is silent, so the
      // announcer (counted below) never says a second sentence.
      await expect(healthBarText(page)).toHaveText(/\(inactivity warning after 1s\)/, { timeout: 20_000 });
      expect(await writesMatching(page, /^No agent activity for/)).toHaveLength(1);
    } finally {
      await ctx.dispose();
    }
  });
});

for (const mode of ["loaded at 390", "shrunk from 1280 to 390"] as const) {
  test(`the inactivity warning card stays inside the viewport (${mode})`, async ({ page }) => {
    test.setTimeout(MEDIUM);
    const ctx = await recoveryServer({ progressDelayMs: 15_000 });
    try {
      await page.setViewportSize(mode === "loaded at 390" ? { width: 390, height: 844 } : { width: 1280, height: 800 });
      await openChat(page, ctx.server.url, ctx.project);
      await typePrompt(page, "stay silent");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      if (mode === "shrunk from 1280 to 390") await page.setViewportSize({ width: 390, height: 844 });
      const measure = () => page.evaluate(() => {
        const card = document.querySelector("#app [data-role='stalled-card']") as HTMLElement;
        const box = card.getBoundingClientRect();
        return { left: box.left, right: box.right, width: box.width, viewport: window.innerWidth };
      });
      await expect.poll(async () => {
        const box = await measure();
        return box.left >= -0.5 && box.right <= box.viewport + 0.5;
      }).toBe(true);
      const box = await measure();
      expect(box.right, JSON.stringify(box)).toBeLessThanOrEqual(box.viewport + 0.5);
      expect(box.left, JSON.stringify(box)).toBeGreaterThanOrEqual(-0.5);
    } finally {
      await ctx.dispose();
    }
  });
}
