// 57-10 (HIST-06, HIST-07): copy, forget, reopen and inert rows in real
// Chromium on the real built server, bundle and a real stdio agent. No route,
// socket, server or agent is faked; the only page-level injection is the
// rejecting clipboard write used for the copy-failure case.
import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { openChat, startAgent } from "./support/openChat";
import {
  isRetired,
  seedEntry,
  seededHistoryScene,
  startHistoryServer,
  type CapabilityRecord,
} from "./support/historyFixture";
import { agentRow, sessionRows } from "./support/agentsRegion";
import {
  inlineAction,
  inlineBlock,
  inlineCancel,
  inlinePrompt,
  rowAction as historyRowAction,
  rowStatus,
} from "./support/historyRows";
import { chatOrAuthFrames, commandsSince, sentFrames, type WireFrame } from "./support/frames";
import { collectErrors } from "./support/pageErrors";
import { test } from "./support/serverHarness";
import { SHORT } from "./support/timeouts";
import { nextFrames, settleWindow } from "../support/waits.js";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

const LOCAL_ONLY: CapabilityRecord = { sessionList: false, loadSession: true, sessionResume: false };

const rowByLabel = (page: Page, label: string) =>
  sessionRows(page).filter({ has: page.locator("[data-role='row-label']", { hasText: label }) });

const ACTION_BY_LABEL = {
  "Copy session ID": "copy-session-id",
  "Forget session": "forget-session",
  "Refresh sessions": "refresh-sessions",
} as const;

/** The row's hover/focus-revealed action button, keyed by its stable action. */
const rowAction = (row: ReturnType<typeof rowByLabel>, label: keyof typeof ACTION_BY_LABEL) =>
  historyRowAction(row, ACTION_BY_LABEL[label]);

/** Row actions are revealed on hover (UI-SPEC §11.4): hover, then activate. */
async function clickAction(row: ReturnType<typeof rowByLabel>, label: keyof typeof ACTION_BY_LABEL): Promise<void> {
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
    await clickAction(row, "Copy session ID");
    // One role=status element on that row, host-confirmed after the write.
    // Deliberate copy assertion: HIST-07 names these exact status words.
    await expect(rowStatus(row)).toHaveText("Copied");
    await expect(row.locator("[role='status']")).toHaveCount(1);
    await expect(rowStatus(row)).toHaveAttribute("data-tone", "info");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("hist-session-03");
    expect(commandsSince(frames, mark)).toEqual(["agents/copy-result"]);
    // Only the copied row carries a status.
    await expect(page.locator("#agents-region [data-role='row-status']")).toHaveCount(1);

    // A following refresh shows no stale Copied (backstop: status then refresh).
    await agentRow(page).hover();
    await agentRow(page).hover();
    await rowAction(agentRow(page), "Refresh sessions").click();
    await expect(page.locator("#agents-region [data-role='row-status']")).toHaveCount(0);
    await expect(sessionRows(page)).toHaveCount(3);

    // Same for a collapse and re-expand.
    await clickAction(rowByLabel(page, "History 02"), "Copy session ID");
    await expect(page.locator("#agents-region [data-role='row-status']")).toHaveText("Copied");
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(0);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(3);
    await expect(page.locator("#agents-region [data-role='row-status']")).toHaveCount(0);

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a rejected clipboard write ends in Copy failed. on the affected row only (HIST-07)", async ({ page }) => {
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
            if (node instanceof Element && node.matches("[data-role='row-status']")) w.__statusAdds.push(node.textContent ?? "");
          }
          if (record.target instanceof Element && record.target.matches("[data-role='row-status']") && record.type === "characterData") {
            w.__statusAdds.push(record.target.textContent ?? "");
          }
        }
      }).observe(document.querySelector("#agents-region")!, { childList: true, subtree: true, characterData: true });
    });

    const row = rowByLabel(page, "History 02");
    await clickAction(row, "Copy session ID");
    await expect(row.locator("[data-role='row-status']")).toHaveText("Copy failed.");
    await expect(row.locator("[data-role='row-status']")).toHaveAttribute("data-tone", "error");
    await expect(row.locator("[role='status']")).toHaveCount(1);
    // The other row is untouched and no toast or alert appeared.
    await expect(page.locator("#agents-region [data-role='row-status']")).toHaveCount(1);
    // The message bar's own assertive live region (2C) is always present and empty; only a non-empty alert counts.
    await expect(page.locator(".toast, #app [role='alert']").filter({ hasText: /\S/ })).toHaveCount(0);
    expect((await page.evaluate(() => (window as unknown as { __statusAdds: string[] }).__statusAdds)).filter(text => text === "Copy failed.")).toHaveLength(1);

    expect(errors.pageErrors).toEqual([]);
    // A rejected write is an expected, handled outcome and logs nothing.
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("Forget removes only the local entry after an inline confirmation and never stops the live chat (HIST-07)", async ({ page }) => {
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
    const forget = rowAction(row, "Forget session");
    const block = inlineBlock(page);
    const mark = frames.length;

    // Step 1 opens the inline block with the exact sentence and sends nothing.
    await clickAction(row, "Forget session");
    await expect(block).toBeVisible();
    await expect(block).toHaveAttribute("data-kind", "forget");
    await expect(block).toBeFocused();
    await expect(inlinePrompt(block)).toHaveText("Forget 'Earlier 01' from local history? The agent's own record is not deleted.");
    await expect(inlineAction(block)).toHaveText("Forget session");
    await expect(inlineCancel(block)).toHaveText("Cancel forget");
    expect(commandsSince(frames, mark)).toEqual([]);

    // Escape and Cancel forget close it with no frame and return focus to the action.
    await page.keyboard.press("Escape");
    await expect(block).toBeHidden();
    await expect(forget).toBeFocused();
    await clickAction(row, "Forget session");
    await inlineCancel(block).click();
    await expect(block).toBeHidden();
    await expect(forget).toBeFocused();
    expect(commandsSince(frames, mark)).toEqual([]);
    expect(await persistedSessionIds(ctx.stateDir, scene.projectId)).toContain("earlier-01");

    // Confirm: exactly one agents/forget-session, the row goes, the other stays.
    await clickAction(row, "Forget session");
    await inlineAction(block).click();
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

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await scene.dispose();
  }
});

test("a live-listed row offers Copy Session ID and no Forget action (HIST-07)", async ({ page }) => {
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "2", HISTORY_PAGE: "2" } });
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(2);
    for (const row of await sessionRows(page).all()) {
      await row.hover();
      await expect(rowAction(row, "Copy session ID")).toHaveCount(1);
      await expect(rowAction(row, "Forget session")).toHaveCount(0);
    }
    // The keyboard route offers the same: no Forget item for a live row.
    await sessionRows(page).first().focus();
    await page.keyboard.press("ContextMenu");
    await expect(page.locator("[data-role='row-menu-popup'] [data-role='row-menu-item']")).toHaveText(["Copy session ID"]);
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-role='row-menu-popup']")).toHaveCount(0);
  } finally {
    await ctx.dispose();
  }
});

test("a supported session reopens through its row by click with one process and one session/load (HIST-06)", async ({ page }) => {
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
    await row.click();
    // The overlay names the host label and offers Cancel loading.
    const overlay = page.locator("[data-role='load-overlay']");
    await expect(overlay).toBeVisible();
    await expect(overlay.locator("[data-role='load-title']")).toHaveText("Loading session…");
    await expect(overlay.locator("[data-role='load-sub']")).toContainText("Earlier 02");
    await expect(overlay.locator("[data-role='cancel-load']")).toHaveText("Cancel loading");
    await expect(overlay.locator("[data-role='cancel-load']")).toBeFocused();

    // A second activation while loading joins the in-flight open.
    await row.click();
    await expect(overlay).toBeHidden({ timeout: 30_000 });
    await expect(page.locator("#stop-chat")).toBeVisible();
    await expect(row.locator("[data-role='row-label']")).toHaveText("Earlier 02 (open in Chat)");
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
    await settleWindow(page, 500, "refocusing the open session spawns and loads nothing");
    expect(await ctx.markerLines()).toEqual(markerBefore);
    expect(await ctx.pids()).toHaveLength(1);

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await scene.dispose();
  }
});

test("Cancel Load aborts the reopen, lifts the overlay and leaves one stoppable chat that owns the only process (HIST-06)", async ({ page }) => {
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

    await overlay.locator("[data-role='cancel-load']").click();
    await expect(overlay).toBeHidden({ timeout: 15_000 });
    await expect(row.locator("[data-role='row-label']")).toHaveText("Earlier 01");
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
    expect(errors.pageErrors).toEqual([]);
  } finally {
    await scene.dispose();
  }
});

test("a row the agent cannot reopen is aria-disabled, inert to every key and states why (HIST-06)", async ({ page }) => {
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "2", HISTORY_PAGE: "2", HISTORY_CAPS: "list" } });
  const frames = sentFrames(page);
  const errors = collectErrors(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(2);
    const row = sessionRows(page).first();
    await expect(row).toHaveAttribute("aria-disabled", "true");
    await expect(row.locator("[data-role='row-desc']")).toContainText("Cannot reopen");
    expect(await row.locator("[data-role='row-label']").getAttribute("title")).toContain("Reopening this session is not supported by this agent.");

    const mark = frames.length;
    const markerBefore = await ctx.markerLines();
    // aria-disabled rows are skipped by Playwright's actionability wait, so the
    // real click is forced through to prove the page itself ignores it.
    await row.click({ force: true });
    await row.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await nextFrames(page, 2);
    expect(commandsSince(frames, mark)).toEqual([]);
    expect(await ctx.markerLines()).toEqual(markerBefore);
    await expect(page.locator("[data-role='load-overlay']")).toHaveCount(0);

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
