// Extracted from ./recovery.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 52-06 (HEALTH-01/HEALTH-02): real-Chromium evidence for the whole phase
// surface: explicit restart and its focus rules, crash-row reconnect,
// refusal notices, unsupported/gone cards, the explicit new session,
// multi-tab lease isolation, post-restore re-present and announcement
// uniqueness. Real server, real child agent, shipped bundle — no DOM stubs.
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";

const SMOKE_AGENT = join(process.cwd(), "test/support/installedSmokeAgent.ts");

type Mode = {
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

const agentDefinition = (mode: Mode): Record<string, unknown> => ({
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

async function recoveryServer(mode: Mode = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-recovery-"));
  const configPath = join(configDir, "agents.json");
  const settingsPath = join(configDir, "settings.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-recovery-project-")));
  await writeFile(configPath, JSON.stringify(mode.globalSmoke === false ? {} : { smoke: agentDefinition(mode) }));
  await writeFile(settingsPath, JSON.stringify({ version: 1, settings: { inactivityWarningSeconds: mode.thresholdSeconds ?? 1 } }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath, SMOKE_MARKER: markerPath } });
  const markerLines = async (): Promise<string[]> => {
    try { return (await readFile(markerPath, "utf8")).split("\n").filter(line => line.length > 0); } catch { return []; }
  };
  const spawnedCount = (): number => server.stderr().filter(line => /spawned agent/.test(line)).length;
  const restoreCount = async (kind: "resume" | "load"): Promise<number> =>
    (await markerLines()).filter(line => line.startsWith(`session-${kind}:smoke-session`)).length;
  return { server, configPath, project, terminalAgentDefinition: agentDefinition(mode), spawnedCount, restoreCount, dispose: () => server.dispose() };
}

const composer = (page: Page) => page.locator("[data-role='composer-input']");
const stalledCard = (page: Page) => page.locator("#app [data-role='stalled-card']");

async function prompt(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

test.describe("inactivity warning settings link", () => {
  test("the warning card's settings link opens the Settings drawer at the inactivity row", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ progressDelayMs: 4_000 });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await prompt(page, "stay silent");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });

      await stalledCard(page).getByRole("button", { name: "Inactivity warning settings" }).click();
      await expect(page.locator("#settings-panel")).toBeVisible();
      await expect(page.locator("#settings-list li.settings-row[data-key='inactivityWarningSeconds']")).toBeVisible();
      await expect(page.locator("#settings-list li.settings-row[data-key='inactivityWarningSeconds'] [data-role='settings-effective']")).toContainText("1 seconds");
    } finally {
      await ctx.dispose();
    }
  });
});
