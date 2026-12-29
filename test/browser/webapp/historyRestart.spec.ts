// 57-10 (HIST-08): a real server restart. Server A records a session and is
// stopped; server B starts over the same state root and project. Nothing from
// A's process may reappear: every agent is collapsed, no session row, running
// card, chat, status or inline block exists, and expansion re-reads persisted
// metadata only. Real servers, real Chromium, real stdio agent; no fakes.
import { expect } from "@playwright/test";
import { readFile, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { openChat } from "./support/openChat";
import {
  openHistoryProject,
  projectIdFromApi,
  startHistoryServer,
} from "./support/historyFixture";
import { agentRow, hintRow, inlineBlock, sessionRows } from "./support/agentsRegion";
import { commandsSince, sentFrames } from "./support/frames";
import { collectErrors } from "./support/pageErrors";
import { test, tempDir } from "./support/serverHarness";
import { composer } from "./support/composer";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });


type HistoryDocument = { projects?: Record<string, { agents?: Record<string, { sessionId?: string; firstPrompt?: string }[]> }> };

async function persistedEntries(stateDir: string, projectId: string): Promise<{ sessionId?: string; firstPrompt?: string }[]> {
  try {
    const document = JSON.parse(await readFile(join(stateDir, "history.json"), "utf8")) as HistoryDocument;
    return document.projects?.[projectId]?.agents?.smoke ?? [];
  } catch {
    return [];
  }
}

test("after a real restart every agent is collapsed with no session, card or chat and expansion re-reads metadata only (HIST-08)", async ({ page }) => {
  const stateDir = await tempDir("acp-history-restart-state-");
  const project = await realpath(await tempDir("acp-history-restart-project-"));
  const configDir = await tempDir("acp-history-restart-config-");
  const first = await startHistoryServer({ stateDir, project, configDir, env: { HISTORY_CAPS: "load" } });
  let second: Awaited<ReturnType<typeof startHistoryServer>> | undefined;
  const errors = collectErrors(page);
  try {
    // Server A: a live chat records a session, with an unsent draft pending.
    await openChat(page, first.server.url, project);
    const projectId = await projectIdFromApi(page);
    await composer(page).fill("remember this");
    await composer(page).press("Enter");
    await first.waitForMarker("prompt-text");
    await expect.poll(async () => (await persistedEntries(stateDir, projectId)).map(entry => entry.firstPrompt), { timeout: 20_000 })
      .toContain("remember this");
    await composer(page).fill("an unsent draft");
    await expect(composer(page)).toHaveValue("an unsent draft");
    await agentRow(page).click();
    await expect(sessionRows(page)).not.toHaveCount(0);

    await page.goto("about:blank");
    await first.dispose();

    // Server B over the same state root and project; the page reloads onto it.
    second = await startHistoryServer({ stateDir, project, configDir, env: { HISTORY_CAPS: "load" } });
    const frames = sentFrames(page);
    await page.goto(second.server.url);
    await openHistoryProject(page, second.server.url, project);

    // Nothing from the previous process: collapsed agents, no rows, no card,
    // no chat, no draft, no status, no inline block, no spinner.
    await expect(agentRow(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#agents-region [data-role='agents-row'][data-kind='agent'][aria-expanded='true']")).toHaveCount(0);
    await expect(sessionRows(page)).toHaveCount(0);
    await expect(page.locator("#agents-region [data-role='agents-row']:is([data-kind='hint'],[data-kind='load-more'])")).toHaveCount(0);
    await expect(page.locator("#agents-region [data-role='row-status']")).toHaveCount(0);
    await expect(inlineBlock(page)).toHaveCount(0);
    await expect(page.locator("#running-region").getByText("No open conversations")).toBeVisible();
    await expect(page.locator("#running-region [data-role='running-card']")).toHaveCount(0);
    await expect(page.locator("#stop-chat")).toBeHidden();
    await expect(composer(page)).toBeHidden();
    await expect(page.locator(".composer-pending-chip")).toHaveCount(0);
    expect(await second.pids()).toEqual([]);

    // Expansion re-reads persisted metadata only: the saved capability (no
    // listing) selects the local source and no agent process is started.
    const mark = frames.length;
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(1);
    await expect(sessionRows(page).locator("[data-role='row-label']")).toHaveText("remember this");
    expect(await sessionRows(page).locator("[data-role='row-label']").getAttribute("title")).toContain("Source: Local history");
    await expect(hintRow(page, "Grant access…")).toHaveCount(0);
    expect(commandsSince(frames, mark)).toContain("agents/toggle-expand");
    expect(await second.pids()).toEqual([]);
    // The persisted session is metadata only: it is not open in any chat.
    await expect(page.locator("#running-region [data-role='running-card']")).toHaveCount(0);
    await expect(sessionRows(page).locator("[data-role='row-label']")).not.toContainText("(open in Chat)");

    // Opening the session is the user's own act; only then the draft is back.
    await sessionRows(page).first().click();
    await expect(composer(page)).toHaveValue("an unsent draft", { timeout: 20_000 });

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await first.dispose().catch(() => {});
    await second?.dispose().catch(() => {});
    await rm(stateDir, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
    await rm(configDir, { recursive: true, force: true });
  }
});

test("a restart keeps the saved listing capability and consent so expansion lists the agent's sessions (HIST-08)", async ({ page }) => {
  const stateDir = await tempDir("acp-history-restart-state-");
  const project = await realpath(await tempDir("acp-history-restart-project-"));
  const env = { HISTORY_SESSIONS: "2", HISTORY_PAGE: "2" };
  const configDir = await tempDir("acp-history-restart-config-");
  const first = await startHistoryServer({ stateDir, project, configDir, env });
  let second: Awaited<ReturnType<typeof startHistoryServer>> | undefined;
  const errors = collectErrors(page);
  try {
    await openChat(page, first.server.url, project);
    await expect.poll(() => first.pids(), { timeout: 20_000 }).toHaveLength(1);
    // The agent has started, but its capabilities are saved only after it answered.
    await expect.poll(() => readFile(join(stateDir, "session-capabilities.json"), "utf8").catch(() => ""), { timeout: 20_000 })
      .toMatch(/"sessionList":\s*true/);
    await page.goto("about:blank");
    await first.dispose();

    second = await startHistoryServer({ stateDir, project, configDir, env });
    await page.goto(second.server.url);
    await openHistoryProject(page, second.server.url, project);
    await expect(agentRow(page)).toHaveAttribute("aria-expanded", "false");
    await expect(sessionRows(page)).toHaveCount(0);
    expect(await second.pids()).toEqual([]);

    await agentRow(page).click();
    await expect(sessionRows(page).locator("[data-role='row-label']")).toHaveText(["History 02", "History 01"], { timeout: 30_000 });
    for (const row of await sessionRows(page).locator("[data-role='row-label']").all()) {
      expect(await row.getAttribute("title")).toContain("Source: Agent-listed history");
    }
    // One discovery child for the new process; nothing was restored.
    expect(await second.pids()).toHaveLength(1);
    await expect(page.locator("#running-region [data-role='running-card']")).toHaveCount(0);
    await expect(page.locator("#stop-chat")).toBeHidden();
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await first.dispose().catch(() => {});
    await second?.dispose().catch(() => {});
    await rm(stateDir, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
    await rm(configDir, { recursive: true, force: true });
  }
});
