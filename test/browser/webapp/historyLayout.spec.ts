// 57-10 (HIST-02, HIST-05): real-Chromium evidence for the history surface's
// layout, forced-colors border and shutdown retirement. Real built server,
// bundle and stdio agent; no route, socket, server or agent is faked.
import { expect, type Page } from "@playwright/test";
import { HISTORY_AGENT, isRetired, openHistoryProject, seedEntry, seededHistoryScene, startHistoryServer } from "./support/historyFixture";
import { agentRow, consentRow } from "./support/agentsRegion";
import { inlineBlock, inlineCancel } from "./support/historyRows";
import { collectErrors } from "./support/pageErrors";
import { test } from "./support/serverHarness";
import { SHORT } from "./support/timeouts";
import { chooseUrl, openChat } from "./support/openChat";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

test("the history surface has no horizontal overflow at 320, 375, 480 and 600 px and long argv wraps (HIST-02)", async ({ page }) => {
  const longArgs = Array.from({ length: 40 }, (_, index) => `--argument-${String(index).padStart(2, "0")}=${"x".repeat(60)}`);
  const scene = await seededHistoryScene(page, {
    capabilities: { sessionList: true, loadSession: true, sessionResume: false },
    entries: [seedEntry("earlier-01", "Earlier 01 with a deliberately long session title that must ellipsize instead of widening the rail", Date.now() - 60_000)],
    agentDefinition: { args: [HISTORY_AGENT, ...longArgs] },
  });
  const errors = collectErrors(page);
  try {
    await scene.open(page);
    for (const width of [320, 375, 480, 600]) {
      await page.setViewportSize({ width, height: 800 });
      // The region lives in the drawer at these widths.
      const strip = page.locator("#strip-agents");
      await expect(strip).toBeVisible();
      if (await page.locator("#shell-drawer").isHidden()) await strip.click();
      await expect(page.locator("#shell-drawer #agents-region")).toBeVisible();
      if (await agentRow(page).getAttribute("aria-expanded") !== "true") await agentRow(page).click();
      await expect(consentRow(page)).toHaveCount(1);
      await consentRow(page).click();
      const block = inlineBlock(page);
      await expect(block).toBeVisible();

      const metrics = await page.evaluate(() => {
        const facts = document.querySelector("#agents-region [data-role='agents-consent-facts']") as HTMLElement;
        const factsStyle = getComputedStyle(facts);
        const blockEl = document.querySelector("#agents-region [data-role='agents-inline']") as HTMLElement;
        const buttons = [...document.querySelectorAll("#agents-region [data-role='agents-inline-action'], #agents-region [data-role='agents-inline-cancel']")]
          .map(button => button.getBoundingClientRect().height);
        const list = document.querySelector("#agents-region [data-role='agents-list']") as HTMLElement;
        return {
          scrollWidth: document.documentElement.scrollWidth,
          factsMax: factsStyle.maxHeight,
          factsOverflowY: factsStyle.overflowY,
          factsScrolls: facts.scrollHeight > facts.clientHeight,
          factsHeight: facts.getBoundingClientRect().height,
          blockOverflows: blockEl.scrollWidth > blockEl.clientWidth + 1,
          listOverflows: list.scrollWidth > list.clientWidth + 1,
          buttons,
        };
      });
      expect(metrics.scrollWidth, `document width at ${width}px`).toBe(width);
      expect(metrics.factsMax).toBe("200px");
      expect(metrics.factsOverflowY).toBe("auto");
      expect(metrics.factsScrolls, `long argv scrolls inside the facts block at ${width}px`).toBe(true);
      expect(metrics.factsHeight).toBeLessThanOrEqual(200);
      expect(metrics.blockOverflows, `argv wraps inside the block at ${width}px`).toBe(false);
      expect(metrics.listOverflows).toBe(false);
      for (const height of metrics.buttons) expect(height).toBeGreaterThanOrEqual(24);

      await inlineCancel(block).click();
      await expect(block).toBeHidden();
      await page.locator("#shell-drawer-close").click();
      await expect(page.locator("#shell-drawer")).toBeHidden();
    }
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await scene.dispose();
  }
});

test("forced colors give the inline block a CanvasText border and focus enters and leaves the block (HIST-02)", async ({ page }) => {
  const scene = await seededHistoryScene(page, {
    capabilities: { sessionList: true, loadSession: true, sessionResume: false },
    entries: [seedEntry("earlier-01", "Earlier 01", Date.now() - 60_000)],
  });
  const errors = collectErrors(page);
  try {
    await scene.open(page);
    await agentRow(page).click();
    await consentRow(page).click();
    const block = inlineBlock(page);
    await expect(block).toBeFocused();

    const borderColors = () => page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.border = "1px solid CanvasText";
      document.body.append(probe);
      const canvasText = getComputedStyle(probe).borderTopColor;
      probe.remove();
      const blockEl = document.querySelector("#agents-region [data-role='agents-inline']") as HTMLElement;
      const action = document.querySelector("#agents-region [data-role='agents-inline-action']") as HTMLElement;
      return {
        canvasText,
        block: getComputedStyle(blockEl).borderTopColor,
        action: getComputedStyle(action).borderTopColor,
      };
    });

    // Negative control: the normal palette uses the warning border, not CanvasText.
    const normal = await borderColors();
    expect(normal.block).not.toBe(normal.canvasText);

    await page.emulateMedia({ forcedColors: "active" });
    await expect.poll(async () => (await borderColors()).block).toBe((await borderColors()).canvasText);
    const forced = await borderColors();
    expect(forced.action).toBe(forced.canvasText);

    // Escape returns focus to the consent row from inside the block.
    await page.keyboard.press("Escape");
    await expect(block).toBeHidden();
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.rowId)).toBe("agent:smoke:consent");
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await scene.dispose();
  }
});

test("a server shutdown retires every discovery and chat child and the page shows the connection lost (HIST-05)", async ({ page, context }) => {
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "2", HISTORY_AUTH: "required" } });
  const errors = collectErrors(page);
  let second: Page | undefined;
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect.poll(() => ctx.pids(), { timeout: 20_000 }).toHaveLength(1);
    second = await context.newPage();
    await second.goto(chooseUrl(new URL(ctx.server.url).origin));
    await openHistoryProject(second, ctx.server.url, ctx.project);

    // Each tab holds an expanded agent parked at its own sign-in operation.
    await agentRow(page).click();
    await agentRow(second).click();
    await expect(page.locator("#agents-region [data-role='agents-row']:is([data-kind='hint'],[data-kind='load-more'])", { hasText: "Authentication required" })).toHaveCount(1);
    await expect(second.locator("#agents-region [data-role='agents-row']:is([data-kind='hint'],[data-kind='load-more'])", { hasText: "Authentication required" })).toHaveCount(1);
    await expect.poll(() => ctx.pids()).toHaveLength(3);
    const pids = await ctx.pids();
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);

    const started = Date.now();
    await ctx.server.dispose();
    expect(Date.now() - started).toBeLessThan(5_000);
    for (const pid of pids) await expect.poll(() => isRetired(pid), { timeout: 10_000 }).toBe(true);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 15_000 });
    await expect(second.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 15_000 });
    expect(errors.pageErrors).toEqual([]);
  } finally {
    if (second !== undefined) await second.close().catch(() => {});
    await ctx.dispose();
  }
});
