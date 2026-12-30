// Shared fixture for the recovery specs: a real server, real child agent and
// shipped bundle, with the recovery surface locators and the reach helpers the
// cases share.
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./agentServer";
import { dismissLauncher, openProject } from "./openChat";
import { observeBarAnnouncements, statusLine } from "../../support/messageBar";
import { SMOKE_AGENT } from "../../../support/smokeAgents.js";
import { composer, typePrompt } from "./composer";

export const STALLED_COPY = /^No agent activity for \d+s \(inactivity warning after 1s\)\. The agent may still be working — this is not proof of a problem\.$/;
export const NOTICE_MISSING_AGENT_DEFINITION = /^Reconnect refused: agent definition "smoke" is not in the current effective catalog\./;
export const STALE_RESTART = "That restart confirmation is no longer valid. Nothing was restarted.";

export type Mode = {
  /** Inactivity threshold for this server (defaults to the 1s test value). */
  thresholdSeconds?: number;
  restore?: "load" | "resume";
  restoreFail?: boolean;
  restoreGone?: boolean;
  restoreAuth?: boolean;
  restoreReplayChunks?: number;
  refuseText?: string;
  crashOnPrompt?: boolean;
  progressDelayMs?: number;
  /** false keeps the global file free of a `smoke` entry (project override only). */
  globalSmoke?: boolean;
};

export const agentDefinition = (mode: Mode): Record<string, unknown> => ({
  command: process.execPath,
  args: [SMOKE_AGENT],
  displayName: "Stall Agent",
  env: {
    ...(mode.restore !== undefined ? { SMOKE_RESTORE_SESSION: mode.restore } : {}),
    ...(mode.restoreFail === true ? { SMOKE_RESTORE_FAIL: "1" } : {}),
    ...(mode.restoreGone === true ? { SMOKE_RESTORE_GONE: "1" } : {}),
    ...(mode.restoreAuth === true ? { SMOKE_RESTORE_AUTH: "1" } : {}),
    ...(mode.restoreReplayChunks !== undefined ? { SMOKE_RESTORE_REPLAY_CHUNKS: String(mode.restoreReplayChunks) } : {}),
    ...(mode.refuseText !== undefined ? { SMOKE_REFUSE_TEXT: mode.refuseText } : {}),
    ...(mode.crashOnPrompt === true ? { SMOKE_CRASH_ON_PROMPT: "1" } : {}),
    ...(mode.progressDelayMs !== undefined ? { SMOKE_PROGRESS_DELAY_MS: String(mode.progressDelayMs) } : {}),
  },
});

export async function recoveryServer(mode: Mode = {}) {
  const ctx = await agentServer({
    configPrefix: "acp-recovery-",
    projectPrefix: "acp-recovery-project-",
    settings: { inactivityWarningSeconds: mode.thresholdSeconds ?? 1 },
    marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
    env: (configDir) => ({ SMOKE_MARKER: join(configDir, "smoke-marker.log") }),
    rawAgents: (configDir) => mode.globalSmoke === false ? {} : {
      smoke: { ...agentDefinition(mode), env: { ...agentDefinition(mode).env as Record<string, string>, SMOKE_MARKER: join(configDir, "smoke-marker.log") } },
    },
  });
  const spawnedCount = (): number => ctx.server.stderr().filter(line => /spawned agent/.test(line)).length;
  const restoreCount = async (kind: "resume" | "load"): Promise<number> =>
    (await ctx.markerLines()).filter(line => line.startsWith(`session-${kind}:smoke-session`)).length;
  return {
    server: ctx.server,
    configPath: ctx.configPath,
    project: ctx.project,
    terminalAgentDefinition: agentDefinition(mode),
    spawnedCount,
    restoreCount,
    dispose: ctx.dispose,
  };
}

export const timeline = (page: Page) => page.locator("#app [data-role='timeline']");
export const stalledCard = (page: Page) => page.locator("#app [data-role='stalled-card']");
export const overviewHealth = (page: Page) => page.locator("#running-region [data-role='running-card'] [data-role='card-health']").first();
export const overviewAlert = (page: Page) => page.locator("#running-region [data-role='running-card'] [data-role='card-health-alert']").first();
export const stalledDismiss = (page: Page) => stalledCard(page).getByRole("button", { name: "Dismiss inactivity warning" });
export const recoveryCard = (page: Page) => page.locator("#app [data-role='recovery-card']");
export const restartCard = (page: Page) => page.locator("#app [data-role='restart-card']");
export const crashRow = (page: Page) => page.locator("#app .row.crash");
export const noticeRows = (page: Page) => page.locator("#app [data-role='timeline'] [data-role='row-notice']");
export const status = (page: Page) => statusLine(page);
// 2D: the header inactivity bar is the one message bar's line.
export const healthBarText = (page: Page) => statusLine(page);
export const healthDismiss = (page: Page) => page.locator("[data-role='message-bar'] [data-role='mbar-line'] [data-role='mbar-dismiss']");
export const cards = (page: Page) => page.locator("#running-region [data-role='running-card']");

/** Count real writes to the bar's announcers (the shell's live regions). */
export async function observeStatus(page: Page): Promise<void> {
  await observeBarAnnouncements(page);
}

export const statusWrites = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { barAnnouncements: string[] }).barAnnouncements);

/** Announcements read "<Severity>: [<scope label>: ]<sentence>"; `^` anchors the sentence. */
export const writesMatching = async (page: Page, pattern: RegExp): Promise<string[]> => {
  const anchored = new RegExp(pattern.source.replace(/^\^/, "(?:^|: )"), pattern.flags);
  return (await statusWrites(page)).filter(text => anchored.test(text));
};

/** A second tab presents the project's live chat without starting a new one. */
export async function presentExistingChat(page: Page, url: string, dir: string): Promise<void> {
  await openProject(page, url, dir);
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await page.locator("#new-conversation").click();
  await expect(page.locator("[data-role='launcher']")).toBeVisible();
  await expect(cards(page)).not.toHaveCount(0);
  await cards(page).first().locator("[data-role='card-main']").click();
  await dismissLauncher(page);
  await expect(composer(page)).toBeVisible();
}

export async function projectIdOf(page: Page): Promise<string> {
  const payload = await page.evaluate(async () => {
    const response = await fetch("/api/projects");
    return response.json() as Promise<{ projects: { id: string; selected: boolean }[] }>;
  });
  const selected = payload.projects.find(project => project.selected);
  if (selected === undefined) throw new Error("no selected project");
  return selected.id;
}

/** Reach the crash row: a real nonzero agent exit, then the explicit row. */
export async function crash(page: Page): Promise<void> {
  await typePrompt(page, "die now");
  await expect(crashRow(page)).toBeVisible({ timeout: 20_000 });
  await expect(composer(page)).toBeVisible();
}

/** Expose a chat-scoped recovery fact by failing a restore. */
export async function reachRestoreFailed(page: Page): Promise<void> {
  await typePrompt(page, "hold this turn");
  await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
  await stalledCard(page).getByRole("button", { name: "Restart the agent…" }).click();
  await expect(restartCard(page)).toBeVisible();
  await restartCard(page).getByRole("button", { name: "Restart now" }).click();
  await expect(recoveryCard(page)).toBeVisible({ timeout: 30_000 });
  await expect(recoveryCard(page).locator(".msg")).toHaveText(/^Could not restore this session with Stall Agent in /);
}
