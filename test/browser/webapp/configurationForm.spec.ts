// 42-03 (CONF-01/CONF-02/CONF-05/CONF-07): the authorized management form
// against the real server and real Chromium. Scope, env/args fidelity and
// removal notices; each case runs over its own temp roots.

import { expect } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startServerWith, tempDir, test } from "./support/serverHarness";
import { newProjectDir, openEditor, openManagement, openPanel, row, saved, selectProject } from "./support/configurationPage";
import { openAuthorized } from "./support/openChat";

test("edits a global agent definition and creates a project override with visible scope labels", async ({ page }) => {
  const fixture = await openManagement(page);
  try {

    // The global entry shows its defining scope.
    await expect(row(page, "globalagent")).toHaveCount(1);
    await expect(row(page, "globalagent").locator("[data-role='configuration-scope-label']")).toHaveText("Global");
    // A second global entry is listed with its defining scope too.
    await expect(row(page, "demo-agent").locator("[data-role='configuration-scope-label']")).toHaveText("Global");
    // The expandable view exposes the other layers.
    await row(page, "globalagent").locator("details.configuration-layers summary").click();
    await expect(row(page, "globalagent").locator("details li[data-layer='global']")).toContainText("/bin/global");

    // Edit the global layer.
    await openEditor(page, "globalagent");
    await expect(page.locator("#configuration-scope")).toHaveValue("global");
    await page.locator("#configuration-command").fill("/bin/global-edited");
    await page.locator("#configuration-save").click();
    await saved(page);
    await expect(row(page, "globalagent").locator("[data-role='configuration-scope-label']")).toHaveText("Global");
    await expect(row(page, "globalagent").locator(".configuration-summary")).toContainText("/bin/global-edited");

    // Create a project override over the global demo-agent entry: editing a
    // global entry preselects Global, so choose This project explicitly.
    await openEditor(page, "demo-agent");
    await expect(page.locator("#configuration-scope")).toHaveValue("global");
    await page.locator("#configuration-scope").selectOption("project");
    await page.locator("#configuration-command").fill("/bin/project-demo-agent");
    await page.locator("#configuration-save").click();
    await saved(page);
    await expect(row(page, "demo-agent").locator("[data-role='configuration-scope-label']")).toHaveText("This project");
    await expect(row(page, "globalagent").locator("[data-role='configuration-scope-label']")).toHaveText("Global");

    const stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { command: string }>;
    expect(stored.globalagent.command).toBe("/bin/global-edited");
    // Project overrides never land in the user's global file: the global
    // demo-agent entry stays unchanged while the project record carries it.
    expect(stored["demo-agent"]).toEqual({ command: "demo-agent", args: ["--acp"] });
    const projectStored = JSON.parse(await readFile(join(fixture.server.stateDir, "configuration.json"), "utf8")) as {
      records: Array<{ agentDefinitions: Record<string, { command: string }> }>;
    };
    const record = projectStored.records.find(candidate => candidate.agentDefinitions["demo-agent"] !== undefined);
    expect(record?.agentDefinitions["demo-agent"]?.command).toBe("/bin/project-demo-agent");
  } finally {
    await fixture.dispose();
  }
});

test("env values round-trip and args keep an empty argument distinct", async ({ page }) => {
  const fixture = await openManagement(page);
  try {
    await openEditor(page, "globalagent");

    const envRows = page.locator("#configuration-env .env-row");
    await expect(envRows).toHaveCount(1);
    await expect(envRows.first().locator("[data-role='configuration-env-key']")).toHaveValue("GLOBAL_KEY");
    await envRows.first().locator("[data-role='configuration-env-value']").fill("new-value");

    // One literal argument per row; the new row stays empty and visible.
    const args = page.locator("#configuration-args textarea.arg-input");
    await expect(args).toHaveCount(1);
    await page.locator("#configuration-args [data-role='agent-args-add']").click();
    await expect(args).toHaveCount(2);
    await expect(args.nth(1)).toHaveValue("");

    await page.locator("#configuration-save").click();
    await saved(page);

    const stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { args: string[]; env: Record<string, string> }>;
    expect(stored.globalagent.args).toEqual(["--g", ""]);
    expect(stored.globalagent.env).toEqual({ GLOBAL_KEY: "new-value" });

    // Re-reading through the surface shows the new env value and the literal
    // empty argument (zero rows vs one empty row stay distinct).
    await openEditor(page, "globalagent");
    await expect(page.locator("#configuration-env .env-row [data-role='configuration-env-value']")).toHaveValue("new-value");
    await expect(page.locator("#configuration-args textarea.arg-input")).toHaveCount(2);
    await expect(page.locator("#configuration-args textarea.arg-input").nth(1)).toHaveValue("");
  } finally {
    await fixture.dispose();
  }
});

test("an env key named __proto__ round-trips through the form", async ({ page }) => {
  const fixture = await openManagement(page);
  try {
    await openEditor(page, "globalagent");
    await page.locator("#configuration-raw-toggle").click();
    // A raw JSON string: an object literal's __proto__ key would set the
    // prototype instead of creating the own property under test.
    await page.locator("#configuration-raw").fill('{"name":"globalagent","command":"/bin/proto","env":{"__proto__":"kept"}}');
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "applied");
    await expect(page.locator("#configuration-env .env-row [data-role='configuration-env-key']")).toHaveValue("__proto__");
    await page.locator("#configuration-save").click();
    await saved(page);
    const stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { env?: Record<string, string> }>;
    const env = stored.globalagent.env!;
    expect(Object.prototype.hasOwnProperty.call(env, "__proto__")).toBe(true);
    expect(Object.keys(env)).toContain("__proto__");
    expect(env["__proto__"]).toBe("kept");
  } finally {
    await fixture.dispose();
  }
});

test("the protocol selector saves an explicit value on global and project definitions", async ({ page }) => {
  const fixture = await openManagement(page);
  try {

    // A global entry defaults to v1 and saves the selected protocol.
    await openEditor(page, "globalagent");
    await expect(page.locator("#configuration-protocol")).toHaveValue("v1");
    await page.locator("#configuration-protocol").selectOption("auto");
    await page.locator("#configuration-save").click();
    await saved(page);
    await expect(row(page, "globalagent").locator(".configuration-summary")).toContainText("Auto");
    const globalStored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { protocol?: string }>;
    expect(globalStored.globalagent.protocol).toBe("auto");

    // A project override over the global demo-agent definition saves v2.
    await openEditor(page, "demo-agent");
    await expect(page.locator("#configuration-scope")).toHaveValue("global");
    await page.locator("#configuration-scope").selectOption("project");
    await expect(page.locator("#configuration-protocol")).toHaveValue("v1");
    await page.locator("#configuration-protocol").selectOption("v2");
    await page.locator("#configuration-save").click();
    await saved(page);
    await expect(row(page, "demo-agent").locator(".configuration-summary")).toContainText("ACP v2");

    // Reopening projects the stored protocol.
    await openEditor(page, "demo-agent");
    await expect(page.locator("#configuration-protocol")).toHaveValue("v2");
    await page.locator("#configuration-cancel").click();

    const projectStored = JSON.parse(await readFile(join(fixture.server.stateDir, "configuration.json"), "utf8")) as {
      records: Array<{ agentDefinitions: Record<string, { protocol?: string }> }>;
    };
    const record = projectStored.records.find(candidate => candidate.agentDefinitions["demo-agent"] !== undefined);
    expect(record?.agentDefinitions["demo-agent"]?.protocol).toBe("v2");
  } finally {
    await fixture.dispose();
  }
});

test("the scope selector preselects This project from a project view and Global from the welcome surface", async ({ page }) => {
  const fixture = await openManagement(page, { project: false, panel: true });
  const dir = fixture.dir;
  try {
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    // Welcome surface: no project, Global scope precedes any add.
    await expect(page.locator("#configuration-scope")).toHaveValue("global");
    // The project-less view lists the global entries.
    await expect(row(page, "globalagent")).toHaveCount(1);
    await expect(row(page, "demo-agent").locator("[data-role='configuration-scope-label']")).toHaveText("Global");

    await selectProject(page, dir);
    // R2-7 (F7): the successful open closes the Projects drawer; reopen the
    // management panel it hosted.
    await openPanel(page);
    // Project view: This project preselects.
    await expect(page.locator("#configuration-scope")).toHaveValue("project");
    await page.locator("#configuration-add").click();
    await expect(page.locator("#configuration-form")).toBeVisible();
    await expect(page.locator("#configuration-scope")).toHaveValue("project");
    await page.locator("#configuration-cancel").click();

    // Adding from the welcome surface itself still preselects Global.
    const second = await page.context().newPage();
    await openAuthorized(second, fixture.server.url);
    await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openPanel(second);
    await second.locator("#configuration-add").click();
    await expect(second.locator("#configuration-form")).toBeVisible();
    await expect(second.locator("#configuration-scope")).toHaveValue("global");
    await second.locator("#configuration-name").fill("welcome-global");
    await second.locator("#configuration-command").fill("/bin/welcome");
    await second.locator("#configuration-save").click();
    await saved(second);
    const stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { command: string }>;
    expect(stored["welcome-global"].command).toBe("/bin/welcome");
    await second.close();
  } finally {
    await fixture.dispose();
  }
});

test("an open add or edit draft hides the other agents until save or cancel", async ({ page }) => {
  const fixture = await openManagement(page);
  try {
    await expect(row(page, "globalagent")).toBeVisible();

    await page.locator("#configuration-add").click();
    await expect(page.locator("#configuration-form")).toBeVisible();
    await expect(page.locator("#configuration-agent-definitions")).toBeHidden();
    await page.locator("#configuration-cancel").click();
    await expect(page.locator("#configuration-agent-definitions")).toBeVisible();
    await expect(row(page, "globalagent")).toBeVisible();

    await openEditor(page, "globalagent");
    await expect(page.locator("#configuration-agent-definitions")).toBeHidden();
    await page.locator("#configuration-command").fill("/bin/edited");
    await page.locator("#configuration-save").click();
    await saved(page);
    await expect(page.locator("#configuration-agent-definitions")).toBeVisible();
    await expect(row(page, "globalagent")).toBeVisible();
  } finally {
    await fixture.dispose();
  }
});

test("the management panel surfaces a store error instead of an unexplained empty catalog", async ({ page }) => {
  const configDir = await tempDir("acp-config-broken-");
  const configPath = join(configDir, "agents.json");
  await writeFile(configPath, "{ not json", "utf8");
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const dir = await newProjectDir();
  try {
    await page.goto(server.url);
    await selectProject(page, dir);
    await openPanel(page);
    const notice = page.locator("#configuration-store-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toHaveAttribute("data-state", "error");
    await expect(notice).toContainText("could not be read");
    await expect(notice).toContainText("malformed JSON");
  } finally {
    await server.dispose();
  }
});

test("removing an environment row refreshes the save preview", async ({ page }) => {
  const fixture = await openManagement(page);
  try {
    await openEditor(page, "globalagent");
    const preview = page.locator("#configuration-preview");
    await expect(preview).toContainText("1 environment value(s)");
    await page.locator("#configuration-env [data-role='configuration-env-remove']").first().click();
    await expect(page.locator("#configuration-env .env-row")).toHaveCount(0);
    await expect(preview).not.toContainText("environment value(s)");
    await expect(preview).toContainText("1 argument(s)");
  } finally {
    await fixture.dispose();
  }
});

test("a scope chosen before Add agent is kept, and the result names where the agent was saved", async ({ page }) => {
  const fixture = await openManagement(page);
  const stored = async (): Promise<string[]> => Object.keys(JSON.parse(await readFile(fixture.configPath, "utf8")) as object);
  const scope = page.locator("#configuration-scope");
  const status = page.locator("#configuration-status");
  const add = async (name: string): Promise<void> => {
    await page.locator("#configuration-add").click();
    await page.locator("#configuration-name").fill(name);
    await page.locator("#configuration-command").fill("/bin/agent");
  };
  try {

    await scope.selectOption("global");
    await add("everywhere");
    await expect(scope).toHaveValue("global");
    await page.locator("#configuration-save").click();
    await expect(status).toHaveText("Saved everywhere for all projects.");
    expect(await stored()).toContain("everywhere");

    // The choice ends with the save: the next agent starts on this project again.
    await add("only-here");
    await expect(scope).toHaveValue("project");
    await page.locator("#configuration-save").click();
    await expect(status).toHaveText("Saved only-here for this project only.");
    expect(await stored()).not.toContain("only-here");

    // A global agent of the same name does not replace the project's own one.
    await scope.selectOption("global");
    await add("only-here");
    await page.locator("#configuration-save").click();
    await expect(status).toHaveText("Saved only-here for all projects. This project keeps its own only-here.");
    expect(await stored()).toContain("only-here");
  } finally {
    await fixture.dispose();
  }
});
