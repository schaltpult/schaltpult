// 42-03/42-04 (CONF-07/CONF-05): cross-tab convergence, stale saves, explicit
// conflict resolution and per-project isolation on the management surface.

import { expect } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "./support/serverHarness";
import { newProjectDir, openEditor, openManagement, openPanel, row, saved, selectProject } from "./support/configurationPage";
import { openAuthorized } from "./support/openChat";

test("a second tab's save updates facts but never overwrites a half-entered draft", async ({ page, context }) => {
  const fixture = await openManagement(page);
  try {
    await openEditor(page, "globalagent");
    const draftArg = page.locator("#configuration-args textarea.arg-input").first();
    await draftArg.fill("--half-entered");

    const second = await context.newPage();
    await openAuthorized(second, fixture.server.url);
    await second.locator("#projects-toggle").click();
    await second.locator(`#recents li [data-role='open-recent']`).first().click();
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
  } finally {
    await fixture.dispose();
  }
});

test("a broadcast never erases env: editing after another tab's save keeps the stored env", async ({ page, context }) => {
  const fixture = await openManagement(page);
  try {

    const second = await context.newPage();
    await openAuthorized(second, fixture.server.url);
    await second.locator("#projects-toggle").click();
    await second.locator(`#recents li [data-role='open-recent']`).first().click();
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
    stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { command: string; env?: Record<string, string> }>;
    expect(stored.globalagent.env).toEqual({ GLOBAL_KEY: "old" });
  } finally {
    await fixture.dispose();
  }
});

test("a stale save keeps mine beside the current value and resolves only through explicit actions", async ({ page, context }) => {
  const fixture = await openManagement(page);
  try {
    const second = await context.newPage();
    await openAuthorized(second, fixture.server.url);
    await second.locator("#projects-toggle").click();
    await second.locator(`#recents li [data-role='open-recent']`).first().click();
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
  } finally {
    await fixture.dispose();
  }
});

test("Use current on a stale save adopts every field including the protocol", async ({ page, context }) => {
  const fixture = await openManagement(page);
  try {
    const second = await context.newPage();
    await openAuthorized(second, fixture.server.url);
    await second.locator("#projects-toggle").click();
    await second.locator(`#recents li [data-role='open-recent']`).first().click();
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
  } finally {
    await fixture.dispose();
  }
});

test("one project's save leaves another project's rows and open form untouched", async ({ page, context }) => {
  const fixture = await openManagement(page);
  const two = await newProjectDir();
  try {

    const second = await context.newPage();
    await openAuthorized(second, fixture.server.url);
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
  } finally {
    await fixture.dispose();
  }
});

test("a stale override removal shows the current value and retries explicitly", async ({ page }) => {
  const fixture = await openManagement(page);
  const projectId = fixture.projectId;
  try {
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
  } finally {
    await fixture.dispose();
  }
});

test("two projects keep independent overrides while each display updates live", async ({ page, context }) => {
  const fixture = await openManagement(page);
  const two = await newProjectDir();
  try {
    const second = await context.newPage();
    await openAuthorized(second, fixture.server.url);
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
  } finally {
    await fixture.dispose();
  }
});
