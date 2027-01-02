// Shared fixture for the settings specs: a real server over caller-owned
// config/state roots, the project selection and settings-page helpers.
import { expect, type Page } from "@playwright/test";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { startServerWith, tempDir } from "./serverHarness";
import { agentServer } from "./agentServer";
import { openProject } from "./openChat";
import { clickHeaderMenu } from "./headerMenu";
import { SMOKE_AGENT } from "../../../support/smokeAgents.js";
import { SMOKE_AGENT_NAME } from "../../support/agents.js";

export type Fixture = {
  server: Awaited<ReturnType<typeof startServerWith>>;
  configDir: string;
  configPath: string;
  settingsPath: string;
};

export type SettingsServerOptions = {
  settings?: Record<string, unknown>;
  agents?: Record<string, unknown>;
  stateDir?: string;
  scriptArgs?: string[];
};

export async function settingsServer(opts: SettingsServerOptions = {}): Promise<Fixture> {
  const ctx = await agentServer({
    configPrefix: "acp-settings-",
    rawAgents: opts.agents ?? {},
    ...(opts.settings === undefined ? {} : { settings: opts.settings }),
    ...(opts.stateDir === undefined ? {} : { stateDir: opts.stateDir }),
    ...(opts.scriptArgs === undefined ? {} : { scriptArgs: opts.scriptArgs }),
  });
  return { server: ctx.server, configDir: ctx.configDir, configPath: ctx.configPath, settingsPath: join(ctx.configDir, "settings.json") };
}

export type ChatFixture = Fixture & {
  project: string;
  markerPath: string;
  markerLines(): Promise<string[]>;
};

export async function chatServer(opts: { settings?: Record<string, unknown>; stateDir?: string; scriptArgs?: string[] } = {}): Promise<ChatFixture> {
  const ctx = await agentServer({
    configPrefix: "acp-settings-chat-",
    projectPrefix: "acp-project-",
    marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
    ...(opts.settings === undefined ? {} : { settings: opts.settings }),
    ...(opts.stateDir === undefined ? {} : { stateDir: opts.stateDir }),
    ...(opts.scriptArgs === undefined ? {} : { scriptArgs: opts.scriptArgs }),
    agents: [{ key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT] }],
  });
  return {
    server: ctx.server,
    configDir: ctx.configDir,
    configPath: ctx.configPath,
    settingsPath: join(ctx.configDir, "settings.json"),
    project: ctx.project,
    markerPath: join(ctx.configDir, "smoke-marker.log"),
    markerLines: ctx.markerLines,
  };
}

/** Start a chat server, run `fn` and dispose the server on exit. */
export async function withChatServer(
  opts: { settings?: Record<string, unknown>; stateDir?: string; scriptArgs?: string[] },
  fn: (fixture: ChatFixture) => Promise<void>,
): Promise<void> {
  const fixture = await chatServer(opts);
  try {
    await fn(fixture);
  } finally {
    await fixture.server.dispose();
  }
}

export async function selectProject(page: Page, dir: string): Promise<string> {
  await openProject(page, page.url(), dir);
  return (await page.locator("#app").getAttribute("data-project"))!;
}

/** Open the settings panel and wait for its list; content checks live in the dedicated layout case. */
export async function openSettings(page: Page): Promise<void> {
  if (await page.locator("#settings-panel").isHidden()) await clickHeaderMenu(page, "Settings");
  await expect(page.locator("#settings-panel")).toBeVisible();
  await expect(page.locator("#settings-list li.settings-row[data-key]")).toHaveCount(6);
}

export type SettingsPageContext = {
  fixture: Fixture;
  project: string;
  projectId: string;
};

/** Start a settings server, select a fresh project, open settings and dispose on exit. */
export async function withSettingsPage(
  page: Page,
  opts: SettingsServerOptions,
  fn: (ctx: SettingsPageContext) => Promise<void>,
): Promise<void> {
  const fixture = await settingsServer(opts);
  const project = await realpath(await tempDir("acp-project-"));
  try {
    await page.goto(fixture.server.url);
    const projectId = await selectProject(page, project);
    await openSettings(page);
    await fn({ fixture, project, projectId });
  } finally {
    await fixture.server.dispose();
  }
}

export type SettingsKey = "autoApprovePermissions" | "busySendMode" | "inactivityWarningSeconds" | "logLevel";

export const SELECT_KEYS: ReadonlySet<SettingsKey> = new Set(["autoApprovePermissions", "busySendMode", "logLevel"]);

export function row(page: Page, key: SettingsKey) {
  return page.locator(`#settings-list li.settings-row[data-key="${key}"]`);
}

export const scopeSwitch = (page: Page) => page.locator("#settings-scope-switch");

export async function chooseScope(page: Page, scope: "global" | "project"): Promise<void> {
  const name = scope === "project" ? "This project" : "Global";
  const radio = scopeSwitch(page).getByRole("radio", { name, exact: true });
  await radio.click();
  await expect(radio).toHaveAttribute("aria-checked", "true");
}

export async function setValue(page: Page, key: SettingsKey, value: string): Promise<void> {
  const input = row(page, key).locator("[data-role='settings-value']");
  if (SELECT_KEYS.has(key)) await input.selectOption(value);
  else await input.fill(value);
}

/** Wait until the row's inline "Saved · Undo" status renders after a save. */
export async function expectRowSaved(page: Page, key: SettingsKey): Promise<void> {
  await expect(row(page, key).locator("[data-role='settings-row-status']")).toContainText("Saved");
  await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "saved");
}

export async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

/** Reach the live chat from a tab that may or may not have auto-restored it. */
export async function joinLiveChat(page: Page, dir: string): Promise<void> {
  await expect(async () => {
    if (await page.locator("#app [data-role='timeline']").count() === 1) return;
    await openProject(page, page.url(), dir);
    expect(await page.locator("#app [data-role='timeline']").count()).toBe(1);
  }).toPass({ timeout: 20_000 });
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
}

export const pendingCard = (page: Page) => page.locator("#app [data-role='permission-card']").filter({ hasText: "Smoke permission" }).first();
