// Extracted from ./settings.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 44-04 (SET-01..04, G-BROWSER, PAR-046/PAR-058): the dedicated settings view
// and the root-chat approval toggle against the real standalone server and
// real Chromium. Every case drives caller-owned config/state roots and disposes
// its server in `finally` (a spawned server is killed by the harness on a
// failed setup, so a setup throw cannot leak a handle into Mocha).
import { expect, type Page } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { openChat as openChatShared, openProject } from "./support/openChat";

const SMOKE_AGENT = join(process.cwd(), "test/support/installedSmokeAgent.ts");

type Fixture = {
  server: Awaited<ReturnType<typeof startServerWith>>;
  configDir: string;
  configPath: string;
  settingsPath: string;
};

async function settingsServer(opts: {
  settings?: Record<string, unknown>;
  agents?: Record<string, unknown>;
  stateDir?: string;
  scriptArgs?: string[];
} = {}): Promise<Fixture> {
  const configDir = await mkdtemp(join(tmpdir(), "acp-settings-"));
  const configPath = join(configDir, "agents.json");
  await writeFile(configPath, JSON.stringify(opts.agents ?? {}, null, 2), "utf8");
  const settingsPath = join(configDir, "settings.json");
  if (opts.settings !== undefined) {
    await writeFile(settingsPath, JSON.stringify({ version: 1, settings: opts.settings }, null, 2), "utf8");
  }
  const server = await startServerWith({
    env: { SCHALTPULT_CONFIG: configPath },
    ...(opts.stateDir !== undefined ? { stateDir: opts.stateDir } : {}),
    ...(opts.scriptArgs !== undefined ? { scriptArgs: opts.scriptArgs } : {}),
  });
  return { server, configDir, configPath, settingsPath };
}

type ChatFixture = Fixture & {
  project: string;
  markerPath: string;
  markerLines(): Promise<string[]>;
};

async function selectProject(page: Page, dir: string): Promise<string> {
  await openProject(page, page.url(), dir);
  return (await page.locator("#app").getAttribute("data-project"))!;
}

test("the agent management toolbar icon opens global and project definitions", async ({ page }) => {
  const fixture = await settingsServer({ agents: { globalagent: { command: "/bin/global" } } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  try {
    await page.goto(fixture.server.url);
    await page.locator("#agent-management-toggle").click();
    await expect(page.locator("#configuration-panel")).toBeVisible();
    await expect(page.locator("#configuration-scope")).toHaveValue("global");
    await expect(page.locator(`#configuration-agent-definitions li.configuration-row[data-agent-definition="globalagent"]`)).toHaveCount(1);

    // The open drawer blocks the Projects form; close it before selecting.
    await page.locator("#shell-drawer-close").click();
    await selectProject(page, dir);
    await page.locator("#agent-management-toggle").click();
    await expect(page.locator("#configuration-panel")).toBeVisible();
    await expect(page.locator("#configuration-scope")).toHaveValue("project");
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

async function openChat(page: Page, fixture: ChatFixture): Promise<void> {
  await openChatShared(page, fixture.server.url, fixture.project);
}
