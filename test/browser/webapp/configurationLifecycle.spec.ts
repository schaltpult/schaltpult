// 42-04/42-05 (CONF-04/CONF-06): live-process preservation, restart durability,
// literal argv/env fidelity and removal notices against the real server and a
// real stdio smoke agent.

import { expect, type Page } from "@playwright/test";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startServerWith, tempDir, test } from "./support/serverHarness";
import { newProjectDir, openEditor, openManagement, openPanel, row, saved, selectProject } from "./support/configurationPage";
import { chooseUrl, openChat as openChatShared, openAuthorized, launchAgent } from "./support/openChat";
import { createMarkerReader } from "../../support/serverWaits.js";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu } from "./support/headerMenu";
import { composerButton, send } from "./support/composer";

const liveOptions = {
  configPrefix: "acp-removal-web-",
  marker: { fileName: "removal-marker.log", envName: "SMOKE_MARKER" },
  agents: [{ key: "shared", displayName: "Shared Agent", args: [SMOKE_AGENT] }],
};

async function openLiveChat(page: Page, dir: string): Promise<void> {
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await openChatShared(page, page.url(), dir, "shared");
}

async function sendMessage(page: Page, text: string): Promise<void> {
  await send(page, text);
  // The smoke agent settles every turn; a busy refusal is not this test's subject.
  await expect(page.locator(".composer-reason")).toHaveText("");
  await expect(composerButton(page)).toBeEnabled();
}

/** Create a project override for `shared` from the welcome/management surface. */
async function saveSharedOverride(page: Page, command: string, marker: string): Promise<void> {
  await openPanel(page);
  await openEditor(page, "shared");
  await page.locator("#configuration-scope").selectOption("project");
  await page.locator("#configuration-command").fill(command);
  const args = page.locator("#configuration-args textarea.arg-input");
  await expect(args).toHaveCount(1);
  await args.first().fill(SMOKE_AGENT);
  const envRows = page.locator("#configuration-env .env-row");
  await expect(envRows).toHaveCount(1);
  await envRows.first().locator("[data-role='configuration-env-value']").fill(marker);
  await page.locator("#configuration-save").click();
  await saved(page);
  await expect(row(page, "shared").locator("[data-role='configuration-scope-label']")).toHaveText("This project");
}

async function markerPathOf(fixture: { configPath: string }): Promise<string> {
  const stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { env?: Record<string, string> }>;
  return stored.shared.env!.SMOKE_MARKER;
}

test("the open Agent definitions drawer shows its title once", async ({ page }) => {
  const fixture = await openManagement(page);
  try {
    const drawer = page.locator("#shell-drawer");
    await expect(drawer).toHaveAttribute("aria-label", "Agent definitions");
    await expect(drawer.getByRole("heading", { name: "Agent definitions", exact: true })).toHaveCount(1);
    await expect(drawer.getByText("Agent definitions", { exact: true })).toHaveCount(1);
    await expect(page.locator("#configuration-panel")).toHaveAttribute("aria-label", "Agent definitions");
    await expect(page.locator("#configuration-heading")).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});

test("a live chat survives a global agent definition edit and an override removal with one process", async ({ page }) => {
  const fixture = await openManagement(page, { server: liveOptions, project: false, panel: false });
  const dir = fixture.dir;
  const marker = await markerPathOf(fixture);
  try {
    await openLiveChat(page, dir);
    await sendMessage(page, "before edit");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(1);

    // An agent definition edit never touches the captured live process.
    await openPanel(page);
    await openEditor(page, "shared");
    await page.locator("#configuration-command").fill("/bin/shared-edited");
    await page.locator("#configuration-save").click();
    await saved(page);
    await sendMessage(page, "after edit");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(2);

    // Remove override: only the project entry disappears; the chat keeps running.
    await saveSharedOverride(page, process.execPath, marker);
    await sendMessage(page, "after override created");
    await row(page, "shared").locator("[data-role='configuration-remove-override']").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "removed");
    await expect(page.locator("#configuration-status")).toContainText("Global is effective again");
    await expect(row(page, "shared").locator("[data-role='configuration-scope-label']")).toHaveText("Global");
    await sendMessage(page, "after override removed");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(4);
    await expect(page.locator("#stop-ended")).toBeHidden();

    // One agent process, one lazy session across the whole sequence.
    await expect(async () => {
      const lines = await fixture.markerLines!();
      expect(lines.filter(line => line === "agent-started")).toHaveLength(1);
      expect(lines.filter(line => line === "session-new")).toHaveLength(1);
      expect(lines.filter(line => line.startsWith("prompt-start:"))).toHaveLength(4);
    }).toPass({ timeout: 15_000 });
  } finally {
    await fixture.dispose();
  }
});

test("global removal stops only the inheriting project's chat while an override project keeps running", async ({ page, context }) => {
  const fixture = await openManagement(page, { server: liveOptions, project: false, panel: false });
  const inheriting = fixture.dir;
  const overriding = await newProjectDir();
  const marker = await markerPathOf(fixture);
  try {
    await openLiveChat(page, inheriting);
    await sendMessage(page, "inheriting turn");

    const second = await context.newPage();
    await openAuthorized(second, fixture.server.url);
    await selectProject(second, overriding);
    await saveSharedOverride(second, process.execPath, marker);
    await openLiveChat(second, overriding);
    await sendMessage(second, "override turn");

    // Remove the global agent from the inheriting project's tab.
    await openPanel(page);
    await row(page, "shared").locator("[data-role='configuration-remove-agent']").click();
    await expect(page.locator("#configuration-removal")).toBeVisible();
    await expect(page.locator("[data-role='configuration-removal-affected']")).toContainText("1 live chat(s) will be stopped");
    await expect(page.locator("[data-role='configuration-removal-scope']")).toContainText("inheriting");
    await page.locator("[data-role='configuration-removal-confirm']").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "removed");

    // The inheriting chat is truthfully ended.
    await expect(page.locator("#stop-ended")).toBeVisible();
    await expect(page.locator("#app [data-role='row-user']", { hasText: "inheriting turn" })).toHaveCount(0);

    // The override project's chat still streams on the same process.
    await sendMessage(second, "override still live");
    await expect(second.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(2);
    await expect(second.locator("#stop-ended")).toBeHidden();
    await expect(row(second, "shared").locator("[data-role='configuration-scope-label']")).toHaveText("This project");
    const globalAfter = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, unknown>;
    expect(globalAfter.shared).toBeUndefined();
  } finally {
    await fixture.dispose();
  }
});

test("a chat started after the plan re-presents the renewed set before any teardown", async ({ page, context }) => {
  const fixture = await openManagement(page, { server: liveOptions, project: false, panel: false });
  const first = fixture.dir;
  const second = await newProjectDir();
  try {
    await openLiveChat(page, first);
    await sendMessage(page, "first turn");

    // A second runtime exists before the plan but has no chat yet.
    const other = await context.newPage();
    await openAuthorized(other, fixture.server.url);
    await selectProject(other, second);

    await openPanel(page);
    await row(page, "shared").locator("[data-role='configuration-remove-agent']").click();
    await expect(page.locator("#configuration-removal")).toBeVisible();
    await expect(page.locator("[data-role='configuration-removal-affected']")).toContainText("1 live chat(s)");

    await openLiveChat(other, second);
    await sendMessage(other, "late second turn");

    await page.locator("[data-role='configuration-removal-confirm']").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "renewed");
    await expect(page.locator("[data-role='configuration-removal-affected']")).toContainText("2 live chat(s)");
    // Nothing was torn down by the renewal.
    await expect(page.locator("#stop-ended")).toBeHidden();
    await expect(other.locator("#stop-ended")).toBeHidden();
    await sendMessage(page, "still first");
    await sendMessage(other, "still second");

    await page.locator("[data-role='configuration-removal-confirm']").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "removed");
    await expect(page.locator("#stop-ended")).toBeVisible();
    await expect(other.locator("#stop-ended")).toBeVisible();
  } finally {
    await fixture.dispose();
  }
});

test("configuration and consent survive a real server restart over one state root", async ({ page }) => {
  const stateDir = await tempDir("acp-durable-state-");
  const configDir = await tempDir("acp-durable-config-");
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "durable-marker.log");
  await writeFile(configPath, JSON.stringify({
    durable: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Durable Agent",
      env: { SMOKE_MARKER: markerPath },
    },
    globalagent: { command: "/bin/global", args: ["--g"] },
    "demo-agent": { command: "demo-agent", args: ["--acp"] },
  }), "utf8");
  const markerLines = createMarkerReader(markerPath);
  const dir = await newProjectDir();

  const first = await startServerWith({ stateDir, env: { SCHALTPULT_CONFIG: configPath } });
  let projectId = "";
  try {
    await page.goto(first.url);
    projectId = await selectProject(page, dir);
    await launchAgent(page, "durable");
    await page.locator("#app .consent .btn-primary").click();
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    await expect(async () => {
      expect((await markerLines()).filter(line => line === "agent-started")).toHaveLength(1);
    }).toPass({ timeout: 15_000 });

    await openPanel(page);
    await openEditor(page, "globalagent");
    await page.locator("#configuration-command").fill("/bin/global-restarted");
    await page.locator("#configuration-save").click();
    await saved(page);
    await openEditor(page, "demo-agent");
    await expect(page.locator("#configuration-scope")).toHaveValue("global");
    await page.locator("#configuration-scope").selectOption("project");
    await page.locator("#configuration-command").fill("/bin/project-demo-agent");
    await page.locator("#configuration-save").click();
    await saved(page);
    await expect(row(page, "demo-agent").locator("[data-role='configuration-scope-label']")).toHaveText("This project");
  } finally {
    await first.dispose();
  }
  await first.exited;

  const consent = JSON.parse(await readFile(join(stateDir, "consent.json"), "utf8")) as {
    version: number;
    records: Array<{ projectId: string; grants: Array<{ agent: string; command: string; args: string[] }> }>;
  };
  expect(consent.version).toBe(1);
  expect(consent.records.find(record => record.projectId === projectId)?.grants.some(grant =>
    grant.agent === "durable" && grant.command === process.execPath && grant.args.length === 1 && grant.args[0] === SMOKE_AGENT,
  )).toBe(true);
  const configuration = JSON.parse(await readFile(join(stateDir, "configuration.json"), "utf8")) as {
    version: number;
    records: Array<{ projectId: string; agentDefinitions: Record<string, { command: string }> }>;
  };
  expect(configuration.records.find(record => record.projectId === projectId)?.agentDefinitions["demo-agent"].command).toBe("/bin/project-demo-agent");
  // Application metadata never lands inside the project repository.
  const projectEntries = await readdir(dir);
  expect(projectEntries.filter(name => ["configuration.json", "consent.json", "projects.json"].includes(name))).toEqual([]);

  const second = await startServerWith({ stateDir, env: { SCHALTPULT_CONFIG: configPath } });
  try {
    await page.goto(chooseUrl(second.url));
    await page.locator("#projects-toggle").click();
    await expect(page.locator(`#recents li[data-project-id="${projectId}"]`)).toHaveCount(1);
    await page.locator(`#recents li[data-project-id="${projectId}"] [data-role='open-recent']`).click();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await expect(page.locator("#app")).toHaveAttribute("data-project", projectId);

    await openPanel(page);
    await expect(row(page, "globalagent").locator("[data-role='configuration-scope-label']")).toHaveText("Global");
    await expect(row(page, "globalagent").locator(".configuration-summary")).toContainText("/bin/global-restarted");
    await expect(row(page, "demo-agent").locator("[data-role='configuration-scope-label']")).toHaveText("This project");
    await expect(row(page, "demo-agent").locator(".configuration-summary")).toContainText("/bin/project-demo-agent");

    // The granted tuple launches without a consent card after the restart.
    await launchAgent(page, "durable");
    await expect(page.locator("#app .consent")).toHaveCount(0);
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    await expect(async () => {
      expect((await markerLines()).filter(line => line === "agent-started")).toHaveLength(2);
    }).toPass({ timeout: 15_000 });
  } finally {
    await second.dispose();
  }
});

test("literal argv with spaces, quotes and metacharacters reaches the spawned process exactly", async ({ page }) => {
  const literalArgs = [
    "--path",
    "two words",
    'quote " and \' apostrophe',
    "$HOME;`echo pwned`",
    "back\\slash",
    "ümlaut-✓",
  ];
  const configDir = await tempDir("acp-literal-");
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "literal-marker.log");
  await writeFile(configPath, JSON.stringify({
    literal: {
      command: process.execPath,
      args: [SMOKE_AGENT, ...literalArgs],
      displayName: "Literal Agent",
      env: { SMOKE_MARKER: markerPath },
    },
  }), "utf8");
  const dir = await newProjectDir();
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  try {
    await page.goto(server.url);
    await selectProject(page, dir);
    await launchAgent(page, "literal");
    await page.locator("#app .consent .btn-primary").click();
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    await expect(async () => {
      const recorded = (await readFile(markerPath, "utf8")).split("\n").find(line => line.startsWith("argv:"));
      expect(recorded).toBeDefined();
      expect(JSON.parse(recorded!.slice("argv:".length))).toEqual(literalArgs);
    }).toPass({ timeout: 15_000 });
  } finally {
    await server.dispose();
  }
});

test("env values are editable in the management surface and absent from every ordinary surface", async ({ page }) => {
  const secret = "hidden-env-secret-42";
  const rotated = "rotated-env-value-42";
  const configDir = await tempDir("acp-hidden-");
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "hidden-marker.log");
  await writeFile(configPath, JSON.stringify({
    hidden: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Hidden Env Agent",
      env: { HIDDEN_SECRET: secret, SMOKE_MARKER: markerPath },
    },
  }), "utf8");
  const dir = await newProjectDir();
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  try {
    await page.goto(server.url);
    await selectProject(page, dir);
    await openPanel(page);
    await openEditor(page, "hidden");

    // The authorized management surface shows and preserves the value.
    const values = page.locator("#configuration-env .env-row [data-role='configuration-env-value']");
    await expect(values.first()).toHaveValue(secret);
    await values.first().fill(rotated);
    await page.locator("#configuration-save").click();
    await saved(page);
    const stored = JSON.parse(await readFile(configPath, "utf8")) as Record<string, { env: Record<string, string> }>;
    expect(stored.hidden.env.HIDDEN_SECRET).toBe(rotated);
    await openEditor(page, "hidden");
    await expect(page.locator("#configuration-env .env-row [data-role='configuration-env-value']").first()).toHaveValue(rotated);

    // The ordinary catalog never carries env values.
    await expect(page.locator("#launcher-agent")).not.toContainText(rotated);
    await expect(page.locator("#launcher-agent")).not.toContainText(secret);
    // Nor does the consent card.
    await launchAgent(page, "hidden");
    await expect(page.locator("#app .consent")).toHaveCount(1);
    await expect(page.locator("#app .consent")).not.toContainText(rotated);
    await expect(page.locator("#app .consent")).not.toContainText(secret);
    await page.locator("#app .consent .btn-primary").click();
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();

    // Nor diagnostics, once the real launch/handshake entries have landed.
    // The drawer reads a snapshot on open, so re-open it until the entry lands.
    await expect(async () => {
      if (await page.locator("#diagnostics").isVisible()) {
        await page.locator("#shell-drawer-close").click();
        await expect(page.locator("#diagnostics")).toBeHidden();
      }
      await clickHeaderMenu(page, "Diagnostics");
      await expect(page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='lifecycle']").filter({ hasText: "initialized" })).toHaveCount(1);
    }).toPass({ timeout: 15_000 });
    await expect(page.locator("#diagnostics")).toBeVisible();
    await expect(page.locator("#diagnostics")).not.toContainText(rotated);
    await expect(page.locator("#diagnostics")).not.toContainText(secret);
  } finally {
    await server.dispose();
  }
});

test("a stale start of a removed agent definition shows an actionable notice and spawns nothing", async ({ page, context }) => {
  const fixture = await openManagement(page, { server: liveOptions, project: false, panel: false });
  const one = fixture.dir;
  // A second project with no live chat keeps the pre-removal agent definition list.
  const two = await newProjectDir();
  try {
    await openLiveChat(page, one);
    await sendMessage(page, "before removal");

    // The second project's launcher still lists the global agent definition.
    const second = await context.newPage();
    await openAuthorized(second, fixture.server.url);
    await selectProject(second, two);
    await expect(second.locator("#launcher-agent option[value='shared']")).toHaveCount(1);

    await openPanel(page);
    await row(page, "shared").locator("[data-role='configuration-remove-agent']").click();
    await expect(page.locator("#configuration-removal")).toBeVisible();
    await page.locator("[data-role='configuration-removal-confirm']").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "removed");

    // The stale view still offers the removed agent definition; clicking it is refused
    // with the actionable notice and no launch attempt.
    await expect(second.locator("#launcher-agent option[value='shared']")).toHaveCount(1);
    await launchAgent(second, "shared");
    await expect(second.locator("#project-message")).toHaveAttribute("data-result", "refused");
    await expect(second.locator("#project-message")).toContainText("shared");
    await expect(second.locator("#project-message")).toContainText("Open Agent definitions to add or restore this agent definition.");
    await expect(second.locator("#app .consent")).toHaveCount(0);
    await expect(second.locator("#app [data-role='timeline']")).toHaveCount(0);
    await expect(async () => {
      const lines = await fixture.markerLines!();
      expect(lines.filter(line => line === "agent-started")).toHaveLength(1);
    }).toPass({ timeout: 15_000 });
  } finally {
    await fixture.dispose();
  }
});
