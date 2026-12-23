// 42-03 (CONF-01/CONF-02/CONF-05/CONF-07): the authorized management surface
// against the real server and real Chromium. Every case drives its own temp
// state root/config file through the shared harness.

import { expect, type Page } from "@playwright/test";
import { mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { openChat as openChatShared, openProject, launchAgent } from "./support/openChat";
import { createMarkerReader } from "../../support/serverWaits.js";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu, openHeaderDrawer } from "./support/headerMenu";

type Fixture = { server: Awaited<ReturnType<typeof startServerWith>>; configPath: string };

async function managementServer(global: Record<string, unknown> = {
  globalagent: { command: "/bin/global", args: ["--g"], env: { GLOBAL_KEY: "old" } },
  "demo-agent": { command: "demo-agent", args: ["--acp"] },
}): Promise<Fixture> {
  const configDir = await mkdtemp(join(tmpdir(), "acp-config-"));
  const configPath = join(configDir, "agents.json");
  await writeFile(configPath, JSON.stringify(global, null, 2), "utf8");
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, configPath };
}

async function selectProject(page: Page, dir: string): Promise<string> {
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await openProject(page, page.url(), dir);
  return (await page.locator("#app").getAttribute("data-project"))!;
}

async function openPanel(page: Page): Promise<void> {
  const drawer = page.locator("#shell-drawer");
  if (await drawer.isHidden() || (await drawer.getAttribute("aria-label")) !== "Agent management") {
    await openHeaderDrawer(page, "Agent management");
  }
  await expect(page.locator("#configuration-panel")).toBeVisible();
}

function row(page: Page, name: string) {
  return page.locator(`#configuration-agent-definitions li.configuration-row[data-agent-definition="${name}"]`);
}

async function openEditor(page: Page, name: string): Promise<void> {
  await row(page, name).locator("[data-role='configuration-edit']").click();
  await expect(page.locator("#configuration-form")).toBeVisible();
  await expect(page.locator("#configuration-name")).toHaveValue(name);
}

async function saved(page: Page): Promise<void> {
  await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "saved");
}

test("edits a global agent definition and creates a project override with visible scope labels", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);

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
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("env values round-trip and args keep an empty argument distinct", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);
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
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("an env key named __proto__ round-trips through the form", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);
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
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("the protocol selector saves an explicit value on global and project definitions", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);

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
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("raw JSON applies a protocol value and refuses an unknown one", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);
    await openEditor(page, "globalagent");

    await page.locator("#configuration-raw-toggle").click();
    await page.locator("#configuration-raw").fill(JSON.stringify({
      name: "globalagent",
      command: "/bin/global",
      args: ["--g"],
      protocol: "v2",
    }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "applied");
    await expect(page.locator("#configuration-protocol")).toHaveValue("v2");
    await page.locator("#configuration-save").click();
    await saved(page);
    const stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { protocol?: string }>;
    expect(stored.globalagent.protocol).toBe("v2");

    await openEditor(page, "globalagent");
    await page.locator("#configuration-raw-toggle").click();
    await page.locator("#configuration-raw").fill(JSON.stringify({ name: "globalagent", command: "/bin/global", protocol: "v3" }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-raw-refusal")).toContainText("Protocol must be");
    const unchanged = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { protocol?: string }>;
    expect(unchanged.globalagent.protocol).toBe("v2");
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("an irrepresentable raw agent definition is visibly refused until the literal rules pass", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);
    await openEditor(page, "globalagent");

    await page.locator("#configuration-raw-toggle").click();
    await expect(page.locator("#configuration-raw")).toBeVisible();
    // A non-string argv element is irrepresentable: refuse it, write nothing.
    await page.locator("#configuration-raw").fill(JSON.stringify({ name: "globalagent", command: "/bin/raw", args: [1] }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-raw-refusal")).toBeVisible();
    await expect(page.locator("#configuration-raw-refusal")).toContainText("Arguments must be an array of strings");
    await expect(page.locator("#configuration-status")).not.toHaveAttribute("data-result", "saved");
    const unchanged = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { command: string }>;
    expect(unchanged.globalagent.command).toBe("/bin/global");

    // The same literal rules accept a valid raw vector; only then can it save.
    await page.locator("#configuration-raw").fill(JSON.stringify({ name: "globalagent", command: "/bin/raw-ok", args: [""], env: {} }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "applied");
    await page.locator("#configuration-save").click();
    await saved(page);
    const stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { command: string; args: string[] }>;
    expect(stored.globalagent.command).toBe("/bin/raw-ok");
    expect(stored.globalagent.args).toEqual([""]);
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("raw JSON refuses a wrong-typed field instead of defaulting it", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);
    await openEditor(page, "globalagent");

    await page.locator("#configuration-raw-toggle").click();
    // A string where the argv belongs is never dropped to an empty argv.
    await page.locator("#configuration-raw").fill(JSON.stringify({ name: "globalagent", command: "/bin/raw", args: "--verbose" }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-raw-refusal")).toContainText("Arguments must be an array of strings");
    // A string where the env map belongs is never dropped to an empty env.
    await page.locator("#configuration-raw").fill(JSON.stringify({ name: "globalagent", command: "/bin/raw", env: "TOKEN=1" }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-raw-refusal")).toContainText("Environment must be a key/value map");
    // null is a value, not "absent".
    await page.locator("#configuration-raw").fill(JSON.stringify({ name: "globalagent", command: "/bin/raw", displayName: null }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-raw-refusal")).toContainText("Display name must be a string");

    // Neither the structured form nor the stored file moved.
    await expect(page.locator("#configuration-command")).toHaveValue("/bin/global");
    await expect(page.locator("#configuration-status")).not.toHaveAttribute("data-result", "applied");
    const unchanged = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { args: string[]; env: Record<string, string> }>;
    expect(unchanged.globalagent.args).toEqual(["--g"]);
    expect(unchanged.globalagent.env).toEqual({ GLOBAL_KEY: "old" });
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("raw JSON cannot rename the definition being edited", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);
    await openEditor(page, "globalagent");

    await page.locator("#configuration-raw-toggle").click();
    await expect(page.locator("#configuration-raw")).toHaveValue(/"name": "globalagent"/);
    await page.locator("#configuration-raw").fill(JSON.stringify({ name: "otheragent", command: "/bin/raw" }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-raw-refusal")).toContainText('Name cannot change while editing "globalagent"');
    await expect(page.locator("#configuration-name")).toHaveValue("globalagent");
    await expect(page.locator("#configuration-command")).toHaveValue("/bin/global");

    // The same name applies as before.
    await page.locator("#configuration-raw").fill(JSON.stringify({ name: "globalagent", command: "/bin/raw" }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-command")).toHaveValue("/bin/raw");
    // So does an absent one: the edited definition keeps its name.
    await page.locator("#configuration-raw-toggle").click();
    await page.locator("#configuration-raw").fill(JSON.stringify({ command: "/bin/raw-again" }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-command")).toHaveValue("/bin/raw-again");
    await expect(page.locator("#configuration-name")).toHaveValue("globalagent");
    await page.locator("#configuration-save").click();
    await saved(page);

    const stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { command: string }>;
    expect(stored.globalagent.command).toBe("/bin/raw-again");
    expect(stored.otheragent).toBeUndefined();
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("the row's Raw JSON button opens the editor on the raw view; a reopen keeps the typed text", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);
    await expect(row(page, "globalagent")).toHaveCount(1);

    await row(page, "globalagent").locator("[data-role='configuration-edit-raw']").click();
    await expect(page.locator("#configuration-form")).toBeVisible();
    await expect(page.locator("#configuration-name")).toHaveValue("globalagent");
    await expect(page.locator("#configuration-raw")).toBeVisible();
    await expect(page.locator("#configuration-raw")).toHaveValue(/"command": "\/bin\/global"/);
    await expect(page.locator("#configuration-raw-toggle")).toHaveText("Hide raw JSON");
    await expect(page.locator("#configuration-raw-toggle")).toHaveAttribute("aria-expanded", "true");

    // Hide and reopen: the typed text survives the round trip.
    await page.locator("#configuration-raw").fill('{"name":"globalagent","command":"/bin/typed"}');
    await page.locator("#configuration-raw-toggle").click();
    await expect(page.locator("#configuration-raw")).toBeHidden();
    await expect(page.locator("#configuration-raw-toggle")).toHaveText("Edit as raw JSON");
    await expect(page.locator("#configuration-raw-toggle")).toHaveAttribute("aria-expanded", "false");
    await page.locator("#configuration-raw-toggle").click();
    await expect(page.locator("#configuration-raw")).toHaveValue('{"name":"globalagent","command":"/bin/typed"}');

    // A new draft never inherits the previous draft's text.
    await page.locator("#configuration-cancel").click();
    await openEditor(page, "globalagent");
    await page.locator("#configuration-raw-toggle").click();
    await expect(page.locator("#configuration-raw")).toHaveValue(/"command": "\/bin\/global"/);
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("the scope selector preselects This project from a project view and Global from the welcome surface", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(fixture.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    // Welcome surface: no project, Global scope precedes any add.
    await openPanel(page);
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
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(fixture.server.url);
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
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("an open add or edit draft hides the other agents until save or cancel", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);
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
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("the management panel surfaces a store error instead of an unexplained empty catalog", async ({ page }) => {
  const configDir = await mkdtemp(join(tmpdir(), "acp-config-broken-"));
  const configPath = join(configDir, "agents.json");
  await writeFile(configPath, "{ not json", "utf8");
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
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

// ---------------------------------------------------------------------------
// CONF-07: cross-tab facts without draft loss, and CONF-05: stale-save review.
// ---------------------------------------------------------------------------

test("a second tab's save updates facts but never overwrites a half-entered draft", async ({ page, context }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);
    await openEditor(page, "globalagent");
    const draftArg = page.locator("#configuration-args textarea.arg-input").first();
    await draftArg.fill("--half-entered");

    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(fixture.server.url);
    await second.locator("#projects-toggle").click();
    await second.locator(`#recents li .open-recent`).first().click();
    await expect(second.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await openPanel(second);
    await openEditor(second, "globalagent");
    await second.locator("#configuration-command").fill("/bin/from-second-tab");
    await second.locator("#configuration-save").click();
    await saved(second);

    // Tab A keeps its typed draft, sees the notice, yet its list reflects the
    // other tab's accepted change (live cross-tab agreement).
    await expect(page.locator("#configuration-notice")).toBeVisible();
    await expect(page.locator("#configuration-notice")).toContainText("Configuration changed in another tab");
    await expect(draftArg).toHaveValue("--half-entered");
    await expect(row(page, "globalagent").locator(".configuration-summary")).toContainText("/bin/from-second-tab");

    // Use current is the explicit draft-discard action.
    await page.locator("[data-role='configuration-notice-use-current']").click();
    await expect(page.locator("#configuration-command")).toHaveValue("/bin/from-second-tab");
    await expect(page.locator("#configuration-notice")).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("a broadcast never erases env: editing after another tab's save keeps the stored env", async ({ page, context }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);

    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(fixture.server.url);
    await second.locator("#projects-toggle").click();
    await second.locator(`#recents li .open-recent`).first().click();
    await expect(second.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await openPanel(second);

    // Tab B saves an env-free broadcast first; tab A then opens the editor.
    await openEditor(second, "globalagent");
    await second.locator("#configuration-command").fill("/bin/from-second-tab");
    await second.locator("#configuration-save").click();
    await saved(second);

    // WR-06: the bound tab's ordinary catalog follows the broadcast.
    await expect(page.locator("#launcher-agent option[value='globalagent']")).toHaveAttribute("title", /from-second-tab/);

    await openEditor(page, "globalagent");
    await expect(page.locator("#configuration-env .env-row [data-role='configuration-env-value']")).toHaveValue("old");
    await page.locator("#configuration-command").fill("/bin/from-first-tab");
    await page.locator("#configuration-save").click();
    await saved(page);
    await expect(page.locator("#launcher-agent option[value='globalagent']")).toHaveAttribute("title", /from-first-tab/);

    let stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { command: string; env?: Record<string, string> }>;
    expect(stored.globalagent.command).toBe("/bin/from-first-tab");
    expect(stored.globalagent.env).toEqual({ GLOBAL_KEY: "old" });

    // The notice's "Use current" must also re-read the env-bearing projection.
    await openEditor(page, "globalagent");
    await page.locator("#configuration-command").fill("/bin/a-dirty-draft");
    await openEditor(second, "globalagent");
    await second.locator("#configuration-command").fill("/bin/from-second-tab-2");
    await second.locator("#configuration-save").click();
    await saved(second);
    await expect(page.locator("#configuration-notice")).toBeVisible();
    await page.locator("[data-role='configuration-notice-use-current']").click();
    await expect(page.locator("#configuration-command")).toHaveValue("/bin/from-second-tab-2");
    await expect(page.locator("#configuration-env .env-row [data-role='configuration-env-value']")).toHaveValue("old");
    await page.locator("#configuration-save").click();
    await saved(page);
    stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { env?: Record<string, string> }>;
    expect(stored.globalagent.env).toEqual({ GLOBAL_KEY: "old" });
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("a stale save keeps mine beside the current value and resolves only through explicit actions", async ({ page, context }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);
    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(fixture.server.url);
    await second.locator("#projects-toggle").click();
    await second.locator(`#recents li .open-recent`).first().click();
    await expect(second.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await openPanel(second);

    // Both tabs edit from the same revision; the first save wins.
    await openEditor(page, "globalagent");
    await openEditor(second, "globalagent");
    await page.locator("#configuration-command").fill("/bin/a-mine");
    await page.locator("#configuration-save").click();
    await saved(page);

    await second.locator("#configuration-command").fill("/bin/b-late");
    await second.locator("#configuration-save").click();
    await expect(second.locator("#configuration-status")).toHaveAttribute("data-result", "stale");
    await expect(second.locator("#configuration-conflict")).toBeVisible();
    await expect(second.locator("[data-role='configuration-current']")).toContainText("/bin/a-mine");
    // The user's values stay in the form; nothing was written.
    await expect(second.locator("#configuration-command")).toHaveValue("/bin/b-late");
    let stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { command: string }>;
    expect(stored.globalagent.command).toBe("/bin/a-mine");

    // Explicit apply-with-current-revision re-submits mine.
    await second.locator("[data-role='configuration-apply-mine']").click();
    await saved(second);
    stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { command: string }>;
    expect(stored.globalagent.command).toBe("/bin/b-late");

    // A second race: Use current adopts the returned value and writes nothing.
    await openEditor(page, "globalagent");
    await openEditor(second, "globalagent");
    await page.locator("#configuration-command").fill("/bin/a-second");
    await page.locator("#configuration-save").click();
    await saved(page);
    await second.locator("#configuration-command").fill("/bin/b-second");
    await second.locator("#configuration-save").click();
    await expect(second.locator("#configuration-status")).toHaveAttribute("data-result", "stale");
    await second.locator("[data-role='configuration-use-current']").click();
    await expect(second.locator("#configuration-command")).toHaveValue("/bin/a-second");
    stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { command: string }>;
    expect(stored.globalagent.command).toBe("/bin/a-second");
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("Use current on a stale save adopts every field including the protocol", async ({ page, context }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);
    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(fixture.server.url);
    await second.locator("#projects-toggle").click();
    await second.locator(`#recents li .open-recent`).first().click();
    await expect(second.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await openPanel(second);

    await openEditor(page, "globalagent");
    await openEditor(second, "globalagent");
    await page.locator("#configuration-display-name").fill("Global Two");
    await page.locator("#configuration-command").fill("/bin/current");
    await page.locator("#configuration-protocol").selectOption("v2");
    await page.locator("#configuration-args [data-role='agent-args-add']").click();
    await page.locator("#configuration-args textarea.arg-input").last().fill("--current");
    await page.locator("#configuration-env .env-row [data-role='configuration-env-value']").fill("fresh");
    await page.locator("#configuration-save").click();
    await saved(page);

    // The second tab's stale save shows the conflict with the current value.
    await second.locator("#configuration-command").fill("/bin/mine");
    await second.locator("#configuration-save").click();
    await expect(second.locator("#configuration-status")).toHaveAttribute("data-result", "stale");
    await expect(second.locator("#configuration-conflict")).toBeVisible();

    await second.locator("[data-role='configuration-use-current']").click();
    await expect(second.locator("#configuration-display-name")).toHaveValue("Global Two");
    await expect(second.locator("#configuration-command")).toHaveValue("/bin/current");
    await expect(second.locator("#configuration-protocol")).toHaveValue("v2");
    await expect(second.locator("#configuration-args textarea.arg-input").last()).toHaveValue("--current");
    await expect(second.locator("#configuration-env .env-row [data-role='configuration-env-value']")).toHaveValue("fresh");
    await expect(second.locator("#configuration-preview")).toContainText("ACP v2");
    await second.locator("#configuration-save").click();
    await saved(second);

    const stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, {
      command: string;
      displayName?: string;
      protocol?: string;
      args?: string[];
      env?: Record<string, string>;
    }>;
    expect(stored.globalagent.command).toBe("/bin/current");
    expect(stored.globalagent.displayName).toBe("Global Two");
    expect(stored.globalagent.protocol).toBe("v2");
    expect(stored.globalagent.args).toEqual(["--g", "--current"]);
    expect(stored.globalagent.env).toEqual({ GLOBAL_KEY: "fresh" });
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("removing an environment row refreshes the save preview", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, dir);
    await openPanel(page);
    await openEditor(page, "globalagent");
    const preview = page.locator("#configuration-preview");
    await expect(preview).toContainText("1 environment value(s)");
    await page.locator("#configuration-env [data-role='configuration-env-remove']").first().click();
    await expect(page.locator("#configuration-env .env-row")).toHaveCount(0);
    await expect(preview).not.toContainText("environment value(s)");
    await expect(preview).toContainText("1 argument(s)");
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("one project's save leaves another project's rows and open form untouched", async ({ page, context }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const one = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const two = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, one);
    await openPanel(page);

    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(fixture.server.url);
    const secondId = await selectProject(second, two);
    await openPanel(second);
    await second.locator("#configuration-add").click();
    await expect(second.locator("#configuration-form")).toBeVisible();
    await second.locator("#configuration-name").fill("second-only");
    await second.locator("#configuration-command").fill("/bin/second");
    await second.locator("#configuration-args [data-role='agent-args-add']").click();
    await second.locator("#configuration-args textarea.arg-input").first().fill("--second-draft");

    // Save into the FIRST project while the second tab holds a dirty draft.
    await page.locator("#configuration-add").click();
    await page.locator("#configuration-name").fill("first-only");
    await page.locator("#configuration-command").fill("/bin/first");
    await page.locator("#configuration-save").click();
    await saved(page);
    await expect(row(page, "first-only")).toHaveCount(1);
    await expect(row(page, "second-only")).toHaveCount(0);

    // The other project's form and rows are untouched by a foreign project's
    // broadcast: no cross-project rewrite, no draft replacement.
    await expect(second.locator("#configuration-name")).toHaveValue("second-only");
    await expect(second.locator("#configuration-args textarea.arg-input").first()).toHaveValue("--second-draft");
    await expect(row(second, "second-only")).toHaveCount(0);
    await expect(row(second, "first-only")).toHaveCount(0);
    expect(secondId).not.toBe(await page.locator("#app").getAttribute("data-project"));
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("a stale override removal shows the current value and retries explicitly", async ({ page }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  try {
    await page.goto(fixture.server.url);
    const projectId = await selectProject(page, dir);
    await openPanel(page);
    await openEditor(page, "globalagent");
    await page.locator("#configuration-scope").selectOption("project");
    await page.locator("#configuration-command").fill("/bin/override");
    await page.locator("#configuration-save").click();
    await saved(page);
    await expect(row(page, "globalagent").locator("[data-role='configuration-scope-label']")).toHaveText("This project");

    // A hand edit changes the stored revision while the tab still holds the old one.
    const path = join(fixture.server.stateDir, "configuration.json");
    const raw = JSON.parse(await readFile(path, "utf8")) as {
      records: Array<{ projectId: string; agentDefinitions: Record<string, { command: string }> }>;
    };
    raw.records.find(record => record.projectId === projectId)!.agentDefinitions.globalagent.command = "/bin/hand-edit";
    await writeFile(path, `${JSON.stringify(raw, null, 2)}\n`, "utf8");

    await row(page, "globalagent").locator("[data-role='configuration-remove-override']").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "stale");
    await expect(page.locator("#configuration-status")).toContainText("Not removed");
    await expect(page.locator("#configuration-removal")).toBeVisible();
    await expect(page.locator("[data-role='configuration-current']")).toContainText("/bin/hand-edit");
    await expect(page.locator("[data-role='configuration-retry-remove']")).toBeVisible();
    // The fact refresh shows the hand-edited value, not the stale row.
    await expect(row(page, "globalagent").locator(".configuration-summary")).toContainText("/bin/hand-edit");

    await page.locator("[data-role='configuration-retry-remove']").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "removed");
    await expect(row(page, "globalagent").locator("[data-role='configuration-scope-label']")).toHaveText("Global");
    const after = JSON.parse(await readFile(path, "utf8")) as {
      records: Array<{ projectId: string; agentDefinitions: Record<string, unknown> }>;
    };
    expect(after.records.find(record => record.projectId === projectId)?.agentDefinitions.globalagent).toBeUndefined();
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

// ---------------------------------------------------------------------------
// 42-04 (CONF-04, PAR-003/PAR-004): scoped removal and live-process
// preservation against the real server and a real stdio smoke agent.
// ---------------------------------------------------------------------------


async function liveServer(): Promise<{
  server: Awaited<ReturnType<typeof startServerWith>>;
  configPath: string;
  markerLines(): Promise<string[]>;
}> {
  const configDir = await mkdtemp(join(tmpdir(), "acp-removal-web-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "removal-marker.log");
  await writeFile(configPath, JSON.stringify({
    shared: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Shared Agent",
      env: { SMOKE_MARKER: markerPath },
    },
  }), "utf8");
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return {
    server,
    configPath,
    markerLines: async () => {
      try { return (await readFile(markerPath, "utf8")).split("\n").filter(line => line.length > 0); } catch { return []; }
    },
  };
}

async function openLiveChat(page: Page, dir: string): Promise<void> {
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await openChatShared(page, page.url(), dir, "shared");
}

async function sendMessage(page: Page, text: string): Promise<void> {
  const composer = page.locator("textarea[data-role='composer-input']");
  await expect(composer).toBeEnabled();
  await composer.fill(text);
  await composer.press("Enter");
  await expect(page.locator("#app .row.user", { hasText: text })).toHaveCount(1);
  // The smoke agent settles every turn; a busy refusal is not this test's subject.
  await expect(page.locator(".composer-reason")).toHaveText("");
  await expect(page.locator("[data-role='composer-btn']")).toBeEnabled();
}

async function settleTurn(page: Page): Promise<void> {
  await expect(page.locator(".composer-reason")).toHaveText("");
  await expect(page.locator("[data-role='composer-btn']")).toBeEnabled();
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

test("a live chat survives a global agent definition edit and an override removal with one process", async ({ page }) => {
  const fixture = await liveServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const marker = await markerPathOf(fixture);
  try {
    await page.goto(fixture.server.url);
    await openLiveChat(page, dir);
    await sendMessage(page, "before edit");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(1);

    // An agent definition edit never touches the captured live process.
    await openPanel(page);
    await openEditor(page, "shared");
    await page.locator("#configuration-command").fill("/bin/shared-edited");
    await page.locator("#configuration-save").click();
    await saved(page);
    await sendMessage(page, "after edit");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(2);

    // Remove override: only the project entry disappears; the chat keeps running.
    await saveSharedOverride(page, process.execPath, marker);
    await sendMessage(page, "after override created");
    await row(page, "shared").locator("[data-role='configuration-remove-override']").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "removed");
    await expect(page.locator("#configuration-status")).toContainText("Global is effective again");
    await expect(row(page, "shared").locator("[data-role='configuration-scope-label']")).toHaveText("Global");
    await sendMessage(page, "after override removed");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(4);
    await expect(page.locator("#stop-ended")).toBeHidden();

    // One agent process, one lazy session across the whole sequence.
    await expect(async () => {
      const lines = await fixture.markerLines();
      expect(lines.filter(line => line === "agent-started")).toHaveLength(1);
      expect(lines.filter(line => line === "session-new")).toHaveLength(1);
      expect(lines.filter(line => line.startsWith("prompt-start:"))).toHaveLength(4);
    }).toPass({ timeout: 15_000 });
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("global removal stops only the inheriting project's chat while an override project keeps running", async ({ page, context }) => {
  const fixture = await liveServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const inheriting = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const overriding = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const marker = await markerPathOf(fixture);
  try {
    await page.goto(fixture.server.url);
    await openLiveChat(page, inheriting);
    await sendMessage(page, "inheriting turn");

    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(fixture.server.url);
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
    await expect(page.locator("#app .row.user", { hasText: "inheriting turn" })).toHaveCount(0);

    // The override project's chat still streams on the same process.
    await sendMessage(second, "override still live");
    await expect(second.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(2);
    await expect(second.locator("#stop-ended")).toBeHidden();
    await expect(row(second, "shared").locator("[data-role='configuration-scope-label']")).toHaveText("This project");
    const globalAfter = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, unknown>;
    expect(globalAfter.shared).toBeUndefined();
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("a chat started after the plan re-presents the renewed set before any teardown", async ({ page, context }) => {
  const fixture = await liveServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const first = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const second = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  try {
    await page.goto(fixture.server.url);
    await openLiveChat(page, first);
    await sendMessage(page, "first turn");

    // A second runtime exists before the plan but has no chat yet.
    const other = await context.newPage();
    other.on("pageerror", error => errors.push(error.message));
    await other.goto(fixture.server.url);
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
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

// ---------------------------------------------------------------------------
// 42-05 (CONF-06, PAR-001/PAR-002/PAR-058): restart durability, literal argv,
// env visibility, two-project isolation and the missing-agent definition notice.
// ---------------------------------------------------------------------------

test("configuration and consent survive a real server restart over one state root", async ({ page }) => {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-durable-state-"));
  const configDir = await mkdtemp(join(tmpdir(), "acp-durable-config-"));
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
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));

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
    await page.goto(second.url);
    await page.locator("#projects-toggle").click();
    await expect(page.locator(`#recents li[data-project-id="${projectId}"]`)).toHaveCount(1);
    await page.locator(`#recents li[data-project-id="${projectId}"] .open-recent`).click();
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
    expect(errors).toEqual([]);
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
  const configDir = await mkdtemp(join(tmpdir(), "acp-literal-"));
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
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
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
    expect(errors).toEqual([]);
  } finally {
    await server.dispose();
  }
});

test("env values are editable in the management surface and absent from every ordinary surface", async ({ page }) => {
  const secret = "hidden-env-secret-42";
  const rotated = "rotated-env-value-42";
  const configDir = await mkdtemp(join(tmpdir(), "acp-hidden-"));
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
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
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
    expect(errors).toEqual([]);
  } finally {
    await server.dispose();
  }
});

test("two projects keep independent overrides while each display updates live", async ({ page, context }) => {
  const fixture = await managementServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const one = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const two = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, one);
    await openPanel(page);
    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(fixture.server.url);
    await selectProject(second, two);
    await openPanel(second);

    // Project one overrides the global demo-agent entry; project two overrides
    // the global globalagent entry.
    await openEditor(page, "demo-agent");
    await expect(page.locator("#configuration-scope")).toHaveValue("global");
    await page.locator("#configuration-scope").selectOption("project");
    await page.locator("#configuration-command").fill("/bin/one-demo-agent");
    await page.locator("#configuration-save").click();
    await saved(page);
    await expect(row(page, "demo-agent").locator("[data-role='configuration-scope-label']")).toHaveText("This project");

    await openEditor(second, "globalagent");
    await second.locator("#configuration-scope").selectOption("project");
    await second.locator("#configuration-command").fill("/bin/two-global");
    await second.locator("#configuration-save").click();
    await saved(second);
    await expect(row(second, "globalagent").locator("[data-role='configuration-scope-label']")).toHaveText("This project");

    // Each view keeps its own scope attribution.
    await expect(row(page, "globalagent").locator("[data-role='configuration-scope-label']")).toHaveText("Global");
    await expect(row(second, "demo-agent").locator("[data-role='configuration-scope-label']")).toHaveText("Global");
    await expect(row(page, "demo-agent").locator(".configuration-summary")).toContainText("/bin/one-demo-agent");
    await expect(row(second, "globalagent").locator(".configuration-summary")).toContainText("/bin/two-global");

    // Removing one project's override reveals the Global entry in that tab only.
    await row(page, "demo-agent").locator("[data-role='configuration-remove-override']").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "removed");
    await expect(row(page, "demo-agent").locator("[data-role='configuration-scope-label']")).toHaveText("Global");
    await expect(row(second, "demo-agent").locator("[data-role='configuration-scope-label']")).toHaveText("Global");
    await expect(row(second, "globalagent").locator("[data-role='configuration-scope-label']")).toHaveText("This project");
    await expect(row(second, "globalagent").locator(".configuration-summary")).toContainText("/bin/two-global");
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});

test("a stale start of a removed agent definition shows an actionable notice and spawns nothing", async ({ page, context }) => {
  const fixture = await liveServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const one = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  // A second project with no live chat keeps the pre-removal agent definition list.
  const two = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  try {
    await page.goto(fixture.server.url);
    await openLiveChat(page, one);
    await sendMessage(page, "before removal");

    // The second project's launcher still lists the global agent definition.
    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(fixture.server.url);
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
    await expect(second.locator("#project-message")).toContainText("management surface");
    await expect(second.locator("#app .consent")).toHaveCount(0);
    await expect(second.locator("#app [data-role='timeline']")).toHaveCount(0);
    await expect(async () => {
      const lines = await fixture.markerLines();
      expect(lines.filter(line => line === "agent-started")).toHaveLength(1);
    }).toPass({ timeout: 15_000 });
    expect(errors).toEqual([]);
  } finally {
    await fixture.server.dispose();
  }
});
