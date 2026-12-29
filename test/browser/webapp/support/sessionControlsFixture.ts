// Shared fixture for the session-controls specs: a real server over a fresh
// state root, the options-server variant and the picker helpers.
import { expect, type Locator, type Page } from "@playwright/test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { startServerWith, tempDir } from "./serverHarness";
import { agentServer } from "./agentServer";
import { openChat } from "./openChat";
import { typePrompt, composerButton } from "./composer";
import { SMOKE_AGENT } from "../../../support/smokeAgents.js";
import { SMOKE_AGENT_NAME } from "../../support/agents.js";

export type Fixture = {
  server: Awaited<ReturnType<typeof startServerWith>>;
  project: string;
  configDir: string;
  markerPath: string;
  markerLines: () => Promise<string[]>;
};

export type FixtureInput = {
  stateDir: string;
  /** Advertised model values: `1` keeps the full list, a comma list withholds the rest. */
  options?: string;
  /** Session option ids hidden for the fixture agent. */
  hiddenOptions?: string[];
  /** Defined = advertise this command list on the first prompt; `""` = empty list. */
  commands?: string;
  configDir?: string;
  project?: string;
  /** Hold the agent's initialize so the chat stays provisional (not ready). */
  initializeDelayMs?: number;
};

export async function optionsServer(input: FixtureInput): Promise<Fixture> {
  const ctx = await agentServer({
    configPrefix: "acp-session-controls-config-",
    projectPrefix: "acp-project-",
    ...(input.configDir === undefined ? {} : { configDir: input.configDir }),
    ...(input.project === undefined ? {} : { project: input.project }),
    stateDir: input.stateDir,
    cleanup: false,
    marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
    agents: [{
      key: "smoke",
      displayName: SMOKE_AGENT_NAME,
      args: [SMOKE_AGENT],
      env: {
        SMOKE_OPTIONS: input.options ?? "1",
        ...(input.commands === undefined ? {} : { SMOKE_COMMANDS: input.commands }),
        ...(input.initializeDelayMs === undefined ? {} : { SMOKE_DELAY_INITIALIZE_MS: String(input.initializeDelayMs) }),
      },
      ...(input.hiddenOptions === undefined ? {} : { extra: { hiddenOptions: input.hiddenOptions } }),
    }],
  });
  return {
    server: ctx.server,
    project: ctx.project,
    configDir: ctx.configDir,
    markerPath: join(ctx.configDir, "smoke-marker.log"),
    markerLines: ctx.markerLines,
  };
}

export const newStateDir = (): Promise<string> => tempDir("acp-session-controls-state-");

export async function removePaths(...paths: string[]): Promise<void> {
  for (const path of paths) await rm(path, { recursive: true, force: true }).catch(() => {});
}


export const bar = (page: Page) => page.locator("#app [data-role='status-bar']");
export const barPicker = (page: Page) => bar(page).locator(".model-picker[data-config-id='model']");
export const barInput = (page: Page) => barPicker(page).locator(".model-picker-input");
export const barList = (page: Page) => barPicker(page).locator(".model-picker-list");
export const opener = (page: Page) => page.locator("#app [data-role='options-opener']");
export const panel = (page: Page) => page.locator("#app [data-role='options-panel']");
export const panelInput = (page: Page) => panel(page).locator(".model-picker[data-config-id='model'] .model-picker-input");
export const panelList = (page: Page) => panel(page).locator(".model-picker[data-config-id='model'] .model-picker-list");
export const favoritesGroup = (scope: Locator) =>
  scope.locator(".model-picker-group").filter({ hasText: "Favorites" });

export const rowByLabel = (page: Page, scope: Locator, label: string): Locator =>
  scope.locator(".model-picker-option")
    .filter({ has: page.locator(".model-picker-option-label", { hasText: label }) });

/** Open a chat, create its session and wait until the authoritative Model control mounts. */
export async function establish(page: Page, fixture: Fixture): Promise<void> {
  await openChat(page, fixture.server.url, fixture.project);
  await typePrompt(page, "establish session");
  await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 1." })).toHaveCount(1, { timeout: 20_000 });
  await expect(barPicker(page)).toHaveCount(1, { timeout: 20_000 });
  await expect(opener(page)).toHaveCount(1);
  await expect(page.locator("#app [data-role='status-controls'] [data-role='pending-note']")).toHaveCount(0);
}

export async function settleTurn(page: Page): Promise<void> {
  // The action button shows Stop while busy; the shipped idle signal is the
  // empty composer reason (chat.spec uses the same pair).
  await expect(page.locator(".composer-reason")).toHaveText("", { timeout: 20_000 });
  await expect(composerButton(page)).toHaveText("Send");
}

export async function openBarPicker(page: Page): Promise<void> {
  await barInput(page).click();
  await expect(barList(page)).toBeVisible();
}

export function countLines(lines: string[], prefix: string): number {
  return lines.filter(line => line.startsWith(prefix)).length;
}

export function countValueLines(lines: string[], value: string): number {
  return lines.filter(line => line.startsWith("set-config-option:") && line.includes(`"value":"${value}"`)).length;
}

export type OptionsFixtureContext = {
  fixture: Fixture;
  stateDir: string;
};

export type OptionsFixtureInput = Omit<FixtureInput, "stateDir">;

/** Create a state root and options server, run `fn` and remove everything on exit. */
export async function withOptionsServer(
  input: OptionsFixtureInput,
  fn: (ctx: OptionsFixtureContext) => Promise<void>,
): Promise<void> {
  const stateDir = await newStateDir();
  const fixture = await optionsServer({ ...input, stateDir });
  try {
    await fn({ fixture, stateDir });
  } finally {
    await fixture.server.dispose().catch(() => {});
    await removePaths(stateDir, fixture.configDir, fixture.project);
  }
}
