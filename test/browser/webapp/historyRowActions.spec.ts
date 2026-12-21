// 57-10 (HIST-06, HIST-07, HIST-05): copy, forget, reopen, inert rows, layout,
// forced colors, focus and shutdown in real Chromium on the real built server,
// bundle and a real stdio agent. No route, socket, server or agent is faked;
// the only page-level injection is the rejecting clipboard write used for the
// copy-failure case.
import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { openChat, startAgent } from "./support/openChat";
import {
  agentRow,
  chatOrAuthFrames,
  collectErrors,
  commandsSince,
  consentRow,
  inlineBlock,
  isRetired,
  loadMoreRow,
  openHistoryProject,
  seedEntry,
  seededHistoryScene,
  sentFrames,
  sessionRows,
  startHistoryServer,
  type CapabilityRecord,
  type WireFrame,
} from "./support/historyServer";
import { test } from "./support/serverHarness";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");
const LOCAL_ONLY: CapabilityRecord = { sessionList: false, loadSession: true, sessionResume: false };

const rowByLabel = (page: Page, label: string) =>
  sessionRows(page).filter({ has: page.locator(".row-label", { hasText: label }) });

/** The row's hover/focus-revealed action button. */
const rowAction = (row: ReturnType<typeof rowByLabel>, label: string) => row.locator(`.icon-btn[aria-label='${label}']`);

/** Row actions are revealed on hover (UI-SPEC §11.4): hover, then activate. */
async function clickAction(row: ReturnType<typeof rowByLabel>, label: string): Promise<void> {
  await row.hover();
  await rowAction(row, label).click();
}

type HistoryDocument = { projects?: Record<string, { agents?: Record<string, { sessionId?: string }[]> }> };

async function persistedSessionIds(stateDir: string, projectId: string): Promise<string[]> {
  try {
    const document = JSON.parse(await readFile(join(stateDir, "history.json"), "utf8")) as HistoryDocument;
    return (document.projects?.[projectId]?.agents?.smoke ?? []).map(entry => String(entry.sessionId));
  } catch {
    return [];
  }
}

test("Copy Session ID shows Copied after a real clipboard write and clears on the next projection (HIST-07)", async ({ page, context }) => {
  test.setTimeout(60_000);
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "3", HISTORY_PAGE: "3" } });
  const frames = sentFrames(page);
  const errors = collectErrors(page);
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(ctx.server.url).origin });
    await openChat(page, ctx.server.url, ctx.project);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(3);

    const row = rowByLabel(page, "History 03");
    const mark = frames.length;
    await clickAction(row, "Copy Session ID");
    // One role=status element on that row, host-confirmed after the write.
    await expect(row.locator(".row-status")).toHaveText("Copied");
    await expect(row.locator("[role='status']")).toHaveCount(1);
    await expect(row.locator(".row-status")).toHaveAttribute("data-tone", "info");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("hist-session-03");
    expect(commandsSince(frames, mark)).toEqual(["agents/copy-result"]);
    // Only the copied row carries a status.
    await expect(page.locator("#agents-region .row-status")).toHaveCount(1);

    // A following refresh shows no stale Copied (backstop: status then refresh).
    await agentRow(page).hover();
    await agentRow(page).hover();
    await agentRow(page).locator(".icon-btn[aria-label='Refresh Sessions']").click();
    await expect(page.locator("#agents-region .row-status")).toHaveCount(0);
    await expect(sessionRows(page)).toHaveCount(3);

    // Same for a collapse and re-expand.
    await clickAction(rowByLabel(page, "History 02"), "Copy Session ID");
    await expect(page.locator("#agents-region .row-status")).toHaveText("Copied");
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(0);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(3);
    await expect(page.locator("#agents-region .row-status")).toHaveCount(0);

    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a rejected clipboard write ends in Copy failed. on the affected row only (HIST-07)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "2", HISTORY_PAGE: "2" } });
  const errors = collectErrors(page);
  try {
    // The single permitted page-level injection: a clipboard whose write rejects
    // and no legacy copy command to fall back on.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => Promise.reject(new DOMException("denied", "NotAllowedError")) },
      });
      // The helper falls back to the legacy copy command when the async write
      // rejects, and headless Chromium lets that succeed; refuse it too so the
      // whole copy path is denied.
      document.execCommand = () => false;
    });
    await openChat(page, ctx.server.url, ctx.project);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(2);

    // Observe (never alter) how many times the status is announced.
    await page.evaluate(() => {
      const w = window as unknown as { __statusAdds: string[] };
      w.__statusAdds = [];
      new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node instanceof Element && node.matches(".row-status")) w.__statusAdds.push(node.textContent ?? "");
          }
          if (record.target instanceof Element && record.target.matches(".row-status") && record.type === "characterData") {
            w.__statusAdds.push(record.target.textContent ?? "");
          }
        }
      }).observe(document.querySelector("#agents-region")!, { childList: true, subtree: true, characterData: true });
    });

    const row = rowByLabel(page, "History 02");
    await clickAction(row, "Copy Session ID");
    await expect(row.locator(".row-status")).toHaveText("Copy failed.");
    await expect(row.locator(".row-status")).toHaveAttribute("data-tone", "error");
    await expect(row.locator("[role='status']")).toHaveCount(1);
    // The other row is untouched and no toast or alert appeared.
    await expect(page.locator("#agents-region .row-status")).toHaveCount(1);
    // The message bar's own assertive live region (2C) is always present and empty; only a non-empty alert counts.
    await expect(page.locator(".toast, #app [role='alert']").filter({ hasText: /\S/ })).toHaveCount(0);
    expect((await page.evaluate(() => (window as unknown as { __statusAdds: string[] }).__statusAdds)).filter(text => text === "Copy failed.")).toHaveLength(1);

    expect(errors.page).toEqual([]);
    // A rejected write is an expected, handled outcome and logs nothing.
    expect(errors.console).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("Forget removes only the local entry after an inline confirmation and never stops the live chat (HIST-07)", async ({ page }) => {
  test.setTimeout(60_000);
  const scene = await seededHistoryScene(page, {
    capabilities: LOCAL_ONLY,
    entries: [seedEntry("earlier-01", "Earlier 01", Date.now() - 120_000), seedEntry("earlier-02", "Earlier 02", Date.now() - 60_000)],
    history: { HISTORY_CAPS: "load" },
  });
  const ctx = scene.ctx;
  const frames = sentFrames(page);
  const errors = collectErrors(page);
  try {
    await scene.open(page);
    // A live chat of the project keeps running through the whole case.
    await startAgent(page);
    await expect.poll(() => ctx.pids(), { timeout: 20_000 }).toHaveLength(1);
    const [chatPid] = await ctx.pids() as [number];
    await agentRow(page).click();
    await expect(rowByLabel(page, "Earlier 01")).toHaveCount(1);
    await expect(rowByLabel(page, "Earlier 02")).toHaveCount(1);

    const row = rowByLabel(page, "Earlier 01");
    const forget = rowAction(row, "Forget Session");
    const block = inlineBlock(page);
    const mark = frames.length;

    // Step 1 opens the inline block with the exact sentence and sends nothing.
    await clickAction(row, "Forget Session");
    await expect(block).toBeVisible();
    await expect(block).toHaveAttribute("data-kind", "forget");
    await expect(block).toBeFocused();
    await expect(block.locator(".agents-inline-prompt")).toHaveText("Forget 'Earlier 01' from local history? The agent's own record is not deleted.");
    await expect(block.locator(".agents-inline-action")).toHaveText("Forget session");
    await expect(block.locator(".agents-inline-cancel")).toHaveText("Cancel forget");
    expect(commandsSince(frames, mark)).toEqual([]);

    // Escape and Cancel forget close it with no frame and return focus to the action.
    await page.keyboard.press("Escape");
    await expect(block).toBeHidden();
    await expect(forget).toBeFocused();
    await clickAction(row, "Forget Session");
    await block.locator(".agents-inline-cancel").click();
    await expect(block).toBeHidden();
    await expect(forget).toBeFocused();
    expect(commandsSince(frames, mark)).toEqual([]);
    expect(await persistedSessionIds(ctx.stateDir, scene.projectId)).toContain("earlier-01");

    // Confirm: exactly one agents/forget-session, the row goes, the other stays.
    await clickAction(row, "Forget Session");
    await block.locator(".agents-inline-action").click();
    await expect.poll(() => commandsSince(frames, mark).filter(command => command === "agents/forget-session")).toHaveLength(1);
    await expect(rowByLabel(page, "Earlier 01")).toHaveCount(0);
    await expect(rowByLabel(page, "Earlier 02")).toHaveCount(1);
    const forgotten = frames.slice(mark).find((frame: WireFrame) => frame.command === "agents/forget-session");
    expect(forgotten).toMatchObject({ agentName: "smoke", sessionId: "earlier-01" });
    // The removed focus owner falls back to the parent agent row.
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.rowId)).toBe("agent:smoke");

    // history.json loses exactly that entry.
    await expect.poll(() => persistedSessionIds(ctx.stateDir, scene.projectId), { timeout: 15_000 }).not.toContain("earlier-01");
    expect(await persistedSessionIds(ctx.stateDir, scene.projectId)).toContain("earlier-02");

    // The live chat is still running; no session/delete anywhere.
    await expect(page.locator("#stop-chat")).toBeVisible();
    expect(await isRetired(chatPid)).toBe(false);
    expect(JSON.stringify(frames)).not.toContain("session/delete");
    expect((await ctx.markerLines()).join("\n")).not.toMatch(/delete|close/i);
    expect(ctx.server.stderr().join("\n")).not.toContain("session/delete");
    expect(chatOrAuthFrames(commandsSince(frames, mark))).toEqual([]);

    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);
  } finally {
    await scene.dispose();
  }
});

test("a live-listed row offers Copy Session ID and no Forget action (HIST-07)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "2", HISTORY_PAGE: "2" } });
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(2);
    for (const row of await sessionRows(page).all()) {
      await row.hover();
      await expect(rowAction(row, "Copy Session ID")).toHaveCount(1);
      await expect(rowAction(row, "Forget Session")).toHaveCount(0);
    }
    // The keyboard route offers the same: no Forget item for a live row.
    await sessionRows(page).first().focus();
    await page.keyboard.press("ContextMenu");
    await expect(page.locator(".row-menu-popup .row-menu-item")).toHaveText(["Copy Session ID"]);
    await page.keyboard.press("Escape");
    await expect(page.locator(".row-menu-popup")).toHaveCount(0);
  } finally {
    await ctx.dispose();
  }
});

for (const route of ["click", "Enter"] as const) {
  test(`a supported session reopens through its row by ${route} with one process and one session/load (HIST-06)`, async ({ page }) => {
    test.setTimeout(60_000);
    const scene = await seededHistoryScene(page, {
      capabilities: LOCAL_ONLY,
      entries: [seedEntry("earlier-01", "Earlier 01", Date.now() - 120_000), seedEntry("earlier-02", "Earlier 02", Date.now() - 60_000)],
      history: { HISTORY_CAPS: "load", HISTORY_LOAD_DELAY_MS: "1500" },
      keepConsent: true,
    });
    const ctx = scene.ctx;
    const frames = sentFrames(page);
    const errors = collectErrors(page);
    try {
      await scene.open(page);
      await agentRow(page).click();
      const row = rowByLabel(page, "Earlier 02");
      await expect(row).toHaveCount(1);
      await expect(row).not.toHaveAttribute("aria-disabled", "true");
      expect(await ctx.pids()).toEqual([]);

      const mark = frames.length;
      if (route === "click") await row.click();
      else {
        await row.focus();
        await page.keyboard.press("Enter");
      }
      // The overlay names the host label and offers Cancel Load.
      const overlay = page.locator("[data-role='load-overlay']");
      await expect(overlay).toBeVisible();
      await expect(overlay.locator(".load-title")).toHaveText("Loading session…");
      await expect(overlay.locator(".load-sub")).toContainText("Earlier 02");
      await expect(overlay.locator(".cancel-load")).toHaveText("Cancel Load");
      await expect(overlay.locator(".cancel-load")).toBeFocused();

      // A second activation while loading joins the in-flight open.
      await row.click();
      await expect(overlay).toBeHidden({ timeout: 30_000 });
      await expect(page.locator("#stop-chat")).toBeVisible();
      await expect(row.locator(".row-label")).toHaveText("Earlier 02 (open in Chat)");
      // Both activations reached the host; it joined the second to the first.
      expect(commandsSince(frames, mark).filter(command => command === "agents/open-session")).toHaveLength(2);

      // One agent process, one session/load for that id, nothing for the sibling.
      expect(await ctx.pids()).toHaveLength(1);
      const loads = (await ctx.markerLines()).filter(line => line.startsWith("session-load"));
      expect(loads).toEqual(["session-load earlier-02"]);

      // A later activation focuses the same chat: no new process or load.
      const markerBefore = await ctx.markerLines();
      await row.click();
      await expect(page.locator("#stop-chat")).toBeVisible();
      await page.waitForTimeout(500);
      expect(await ctx.markerLines()).toEqual(markerBefore);
      expect(await ctx.pids()).toHaveLength(1);

      expect(errors.page).toEqual([]);
      expect(errors.console).toEqual([]);
    } finally {
      await scene.dispose();
    }
  });
}

test("Cancel Load aborts the reopen, lifts the overlay and leaves one stoppable chat that owns the only process (HIST-06)", async ({ page }) => {
  test.setTimeout(60_000);
  const scene = await seededHistoryScene(page, {
    capabilities: LOCAL_ONLY,
    entries: [seedEntry("earlier-01", "Earlier 01", Date.now() - 60_000)],
    history: { HISTORY_CAPS: "load", HISTORY_LOAD_DELAY_MS: "20000" },
    keepConsent: true,
  });
  const ctx = scene.ctx;
  const errors = collectErrors(page);
  try {
    await scene.open(page);
    await agentRow(page).click();
    const row = rowByLabel(page, "Earlier 01");
    await row.click();
    const overlay = page.locator("[data-role='load-overlay']");
    await expect(overlay).toBeVisible();
    await expect.poll(() => ctx.pids(), { timeout: 20_000 }).toHaveLength(1);
    await ctx.waitForMarker("session-load");
    const [pid] = await ctx.pids() as [number];

    await overlay.locator(".cancel-load").click();
    await expect(overlay).toBeHidden({ timeout: 15_000 });
    await expect(row.locator(".row-label")).toHaveText("Earlier 01");
    // The aborted open is a plain rollback with a "Load cancelled" notice; the
    // chat it was opened in stays a visible, stoppable chat that owns the one
    // process, so nothing is leaked.
    await expect(page.locator("#chat-region").getByText("Load cancelled")).toBeVisible();
    expect((await ctx.markerLines()).filter(line => line.startsWith("session-load"))).toEqual(["session-load earlier-01"]);
    expect(await ctx.pids()).toHaveLength(1);
    await expect(page.locator("#stop-chat")).toBeEnabled({ timeout: 15_000 });
    expect(await isRetired(pid)).toBe(false);
    await page.locator("#stop-chat").click();
    await expect.poll(() => isRetired(pid), { timeout: 15_000 }).toBe(true);
    expect(errors.page).toEqual([]);
  } finally {
    await scene.dispose();
  }
});

test("a row the agent cannot reopen is aria-disabled, inert to every key and states why (HIST-06)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "2", HISTORY_PAGE: "2", HISTORY_CAPS: "list" } });
  const frames = sentFrames(page);
  const errors = collectErrors(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(2);
    const row = sessionRows(page).first();
    await expect(row).toHaveAttribute("aria-disabled", "true");
    await expect(row.locator(".row-desc")).toContainText("Cannot reopen");
    expect(await row.locator(".row-label").getAttribute("title")).toContain("Reopening this session is not supported by this agent.");

    const mark = frames.length;
    const markerBefore = await ctx.markerLines();
    // aria-disabled rows are skipped by Playwright's actionability wait, so the
    // real click is forced through to prove the page itself ignores it.
    await row.click({ force: true });
    await row.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await page.waitForTimeout(300);
    expect(commandsSince(frames, mark)).toEqual([]);
    expect(await ctx.markerLines()).toEqual(markerBefore);
    await expect(page.locator("[data-role='load-overlay']")).toHaveCount(0);

    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("the history surface has no horizontal overflow at 320, 375, 480 and 600 px and long argv wraps (HIST-02)", async ({ page }) => {
  test.setTimeout(60_000);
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
        const facts = document.querySelector("#agents-region .agents-consent-facts") as HTMLElement;
        const factsStyle = getComputedStyle(facts);
        const blockEl = document.querySelector("#agents-region .agents-inline") as HTMLElement;
        const buttons = [...document.querySelectorAll("#agents-region .agents-inline-action, #agents-region .agents-inline-cancel")]
          .map(button => button.getBoundingClientRect().height);
        const list = document.querySelector("#agents-region .agents-list") as HTMLElement;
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

      await block.locator(".agents-inline-cancel").click();
      await expect(block).toBeHidden();
      await page.locator("#shell-drawer-close").click();
      await expect(page.locator("#shell-drawer")).toBeHidden();
    }
    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);
  } finally {
    await scene.dispose();
  }
});

test("forced colors give the inline block a CanvasText border and focus enters and leaves the block (HIST-02)", async ({ page }) => {
  test.setTimeout(60_000);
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
      const blockEl = document.querySelector("#agents-region .agents-inline") as HTMLElement;
      const action = document.querySelector("#agents-region .agents-inline-action") as HTMLElement;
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
    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);
  } finally {
    await scene.dispose();
  }
});

test("a server shutdown retires every discovery and chat child and the page shows the connection lost (HIST-05)", async ({ page, context }) => {
  test.setTimeout(60_000);
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "2", HISTORY_AUTH: "required" } });
  const errors = collectErrors(page);
  let second: Page | undefined;
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect.poll(() => ctx.pids(), { timeout: 20_000 }).toHaveLength(1);
    second = await context.newPage();
    await second.goto(new URL(ctx.server.url).origin);
    await openHistoryProject(second, ctx.server.url, ctx.project);

    // Each tab holds an expanded agent parked at its own sign-in operation.
    await agentRow(page).click();
    await agentRow(second).click();
    await expect(page.locator("#agents-region .agents-row.agents-hint", { hasText: "Authentication required" })).toHaveCount(1);
    await expect(second.locator("#agents-region .agents-row.agents-hint", { hasText: "Authentication required" })).toHaveCount(1);
    await expect.poll(() => ctx.pids()).toHaveLength(3);
    const pids = await ctx.pids();
    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);

    const started = Date.now();
    await ctx.server.dispose();
    expect(Date.now() - started).toBeLessThan(5_000);
    for (const pid of pids) await expect.poll(() => isRetired(pid), { timeout: 10_000 }).toBe(true);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 15_000 });
    await expect(second.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 15_000 });
    expect(errors.page).toEqual([]);
  } finally {
    if (second !== undefined) await second.close().catch(() => {});
    await ctx.dispose();
  }
});

// Backstop (UI row 28 neighbours): a Load more… leaf stays the final child.
test("the Load more… leaf stays the last child while another row copies (UI-SPEC row 15)", async ({ page, context }) => {
  test.setTimeout(60_000);
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "3", HISTORY_PAGE: "2" } });
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(ctx.server.url).origin });
    await openChat(page, ctx.server.url, ctx.project);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(2);
    await clickAction(rowByLabel(page, "History 03"), "Copy Session ID");
    await expect(loadMoreRow(page)).toHaveCount(1);
    expect(await page.locator("#agents-region .agents-row").last().textContent()).toContain("Load more…");
    expect(await sessionRows(page).locator(".row-label").allTextContents()).toEqual(["History 03", "History 02"]);
  } finally {
    await ctx.dispose();
  }
});
