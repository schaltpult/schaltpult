// 41-05: the saved-project recents surface — real server, real Chromium.
// Every case drives an isolated SCHALTPULT_STATE_DIR created by the harness.
import { expect } from "@playwright/test";
import { launchAgent } from "./support/openChat";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, readFile, readdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { startServer, startServerWith, test } from "./support/serverHarness";
import { openProject } from "./support/openChat";
import { createMarkerReader } from "../../support/serverWaits.js";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

async function demoAgentServer(opts: { stateDir?: string } = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-config-"));
  const config = join(configDir, "agents.json");
  await writeFile(config, JSON.stringify({
    "demo-agent": { command: "demo-agent", args: ["--acp"] },
  }));
  return startServerWith({
    ...(opts.stateDir === undefined ? {} : { stateDir: opts.stateDir }),
    env: { SCHALTPULT_CONFIG: config },
  });
}

test("saved projects list newest first and reopen one without spawning", async ({ page }) => {
  const server = await demoAgentServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const one = await mkdtemp(join(tmpdir(), "acp-project-"));
  const two = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(server.url);
    const app = page.locator("#app");
    await expect(app).toHaveAttribute("data-state", "authorized");
    await openProject(page, server.url, one);
    const firstId = (await app.getAttribute("data-project"))!;
    const firstCanonical = await realpath(one);
    await openProject(page, server.url, two);
    const secondId = (await app.getAttribute("data-project"))!;
    const secondCanonical = await realpath(two);

    // R2-7 (F7): the successful opens closed the drawer; recents live there.
    await page.locator("#projects-toggle").click();
    const rows = page.locator("#recents li[data-project-id]");
    await expect(rows).toHaveCount(2);
    // lastOpenedAt descending; the later createdAt breaks a same-instant tie.
    await expect(rows.nth(0)).toHaveAttribute("data-project-id", secondId);
    await expect(rows.nth(1)).toHaveAttribute("data-project-id", firstId);
    await expect(rows.nth(0).locator(".recents-name")).toHaveText(basename(secondCanonical));
    await expect(rows.nth(0).locator(".recents-path")).toHaveText(secondCanonical);
    await expect(rows.nth(0).locator(".recents-last-opened")).not.toBeEmpty();
    // WR-01: a selected runtime with no live chat is not "Running".
    await expect(rows.nth(0).locator("span[data-badge='running']")).toHaveCount(0);
    await expect(rows.nth(0).locator("span[data-badge='missing']")).toHaveCount(0);
    // Per-row controls are class-based — no duplicate document ids.
    await expect(page.locator("#recents [id]")).toHaveCount(0);
    // R2-7 (F7): the open project's row says Current instead of offering a
    // second same-tab Open.
    await expect(page.locator("#recents .open-recent")).toHaveCount(1);
    await expect(rows.nth(0)).toHaveAttribute("data-current", "true");
    await expect(rows.nth(0).locator(".recents-current")).toHaveText("Current");
    await expect(rows.nth(1).locator(".open-recent")).toHaveCount(1);

    await page.locator(`#recents li[data-project-id="${firstId}"] .open-recent`).click();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await expect(page.locator("#canonical-dir")).toHaveText(firstCanonical);
    await expect(app).toHaveAttribute("data-project", firstId);
    await expect(page.locator("#directory")).toHaveValue("");
    await expect(page.locator("#directory")).toHaveAttribute("placeholder", "Absolute path, e.g. /home/you/code/my-project");
    await expect(page.locator("#launcher-agent option[value='demo-agent']")).toHaveCount(1);
    // reopening is a metadata operation: no agent, chat or session surface
    await expect(page.locator("[data-agent], [data-chat], [data-session]")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});

test("a malformed catalog surfaces an explicit error and keeps the form usable", async ({ page }) => {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-state-"));
  await writeFile(join(stateDir, "projects.json"), "{ this is not json");
  const server = await startServerWith({ stateDir });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.locator("#projects-toggle").click();
    const error = page.locator("#catalog-error");
    await expect(error).toBeVisible();
    await expect(error).toContainText("malformed JSON");
    // the absolute-path add flow stays available
    await expect(page.locator("#project-form")).toBeVisible();
    await expect(page.locator("#directory")).toBeEditable();
    await expect(page.locator("#select-project")).toBeEnabled();
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});

test("a caller-owned state root survives a server restart", async ({ page }) => {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-state-"));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  const first = await startServerWith({ stateDir });
  let projectId = "";
  try {
    await page.goto(first.url);
    await openProject(page, first.url, dir);
    projectId = (await page.locator("#app").getAttribute("data-project"))!;
  } finally { await first.dispose(); }

  const second = await startServerWith({ stateDir });
  try {
    await page.goto(second.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(page.locator(`#recents li[data-project-id="${projectId}"]`)).toHaveCount(1);
    // a fresh server token never auto-opens or spawns
    await expect(page.locator("[data-agent], [data-chat], [data-session]")).toHaveCount(0);
  } finally { await second.dispose(); }
});

test("a refresh restores the selected project and canonical path without spawning", async ({ page }) => {
  const server = await demoAgentServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(server.url);
    const app = page.locator("#app");
    await openProject(page, server.url, dir);
    const projectId = (await app.getAttribute("data-project"))!;
    const canonical = (await page.locator("#canonical-dir").textContent())!;
    // the project hint exists even though no chat was ever launched
    const hint = await page.evaluate(() => sessionStorage.getItem("schaltpult.lastProject"));
    expect(JSON.parse(hint ?? "{}").projectId).toBe(projectId);

    await page.reload();
    await expect(app).toHaveAttribute("data-state", "authorized");
    await expect(app).toHaveAttribute("data-project", projectId);
    await expect(page.locator("#canonical-dir")).toHaveText(canonical);
    await expect(page.locator("#directory")).toHaveValue("");
    await expect(page.locator("#launcher-agent option[value='demo-agent']")).toHaveCount(1);
    await expect(page.locator("[data-agent], [data-chat], [data-session]")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});

test("a saved directory removed after selection refuses on refresh and leaves the form usable", async ({ page }) => {
  const server = await startServer();
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(server.url);
    await openProject(page, server.url, dir);
    const { rm } = await import("node:fs/promises");
    await rm(dir, { recursive: true, force: true });

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.locator("#projects-toggle").click();
    const message = page.locator("#project-message");
    await expect(message).toHaveAttribute("data-result", "refused");
    await expect(message).not.toBeEmpty();
    await expect(page.locator("#project-form")).toBeVisible();
    await expect(page.locator("#directory")).toBeEditable();
    await expect(page.locator("[data-session]")).toHaveCount(0);
  } finally { await server.dispose(); }
});

test("a stale chat hint falls back to the launcher with no session", async ({ page }) => {
  const server = await demoAgentServer();
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(server.url);
    await openProject(page, server.url, dir);
    const projectId = (await page.locator("#app").getAttribute("data-project"))!;
    await page.evaluate(([id]) => {
      sessionStorage.setItem("schaltpult.lastChat", JSON.stringify({ projectId: id, chatId: "not-live-on-this-server" }));
    }, [projectId]);

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    // The tab's token is the resume authority: it restores the launcher
    // surface, and the fabricated chat hint is discarded. The project hint
    // survives and no session is created.
    await expect(page.locator("[data-role='chat-empty']")).toBeVisible();
    await expect(page.locator("[data-role='chat-empty']")).toHaveAttribute("data-kind", "no-selection");
    expect(await page.evaluate(() => sessionStorage.getItem("schaltpult.lastChat"))).toBeNull();
    await page.locator("#projects-toggle").click();
    await expect(page.locator("#project-form")).toBeVisible();
    await expect(page.locator("[data-session]")).toHaveCount(0);
  } finally { await server.dispose(); }
});

test("a markup display name renders literally and never becomes an element", async ({ page }) => {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-state-"));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const markup = "<img src=x onerror=alert(1)>";
  await writeFile(join(stateDir, "projects.json"), JSON.stringify({
    version: 1,
    projects: [{
      id: "project-markup",
      displayName: markup,
      chosenPath: dir,
      canonicalDir: dir,
      createdAt: "2026-11-13T00:00:00.000Z",
      lastOpenedAt: "2026-11-13T00:00:00.000Z",
    }],
  }));
  const server = await startServerWith({ stateDir });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const row = page.locator('#recents li[data-project-id="project-markup"]');
    await expect(row).toHaveCount(1);
    await expect(row.locator(".recents-name")).toHaveText(markup);
    await expect(page.locator("#recents img")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});

// 41-06: a project-specific URL is a catalog-validated display hint. It fills
// the launcher and highlights the row; it never creates a runtime or spawns.
test("a ?project= URL preselects a saved project with zero runtime", async ({ page, context }) => {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-state-"));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const id = "project-preselect";
  await writeFile(join(stateDir, "projects.json"), JSON.stringify({
    version: 1,
    projects: [{
      id,
      displayName: basename(dir),
      chosenPath: dir,
      canonicalDir: dir,
      createdAt: "2026-11-13T00:00:00.000Z",
      lastOpenedAt: "2026-11-13T00:00:00.000Z",
    }],
  }));
  const server = await demoAgentServer({ stateDir });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    // First page redeems the bootstrap token and carries the session cookie.
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(`${new URL(server.url).origin}/?project=${encodeURIComponent(id)}`);
    const app = second.locator("#app");
    await expect(app).toHaveAttribute("data-state", "authorized");
    // The hint lands on the visible no-conversation surface, not only inside
    // the drawer: the new tab shows the one explicit action that opens it.
    const empty = second.locator("[data-role='chat-empty']");
    await expect(empty).toHaveAttribute("data-kind", "preselected");
    await expect(empty.locator("h3")).toHaveText(`Open ${basename(dir)}?`);
    await expect(empty).toContainText(dir);
    const openHere = empty.locator("button[data-role='chat-empty-open']");
    await expect(openHere).toBeEnabled();
    await second.locator("#projects-toggle").click();
    // canonical path filled from the catalog record, row marked, hint removed
    await expect(second.locator("#canonical-dir")).toHaveText(dir);
    await expect(second.locator("#directory")).toHaveValue("");
    await expect(second.locator(`#recents li[data-project-id="${id}"]`)).toHaveAttribute("data-preselected", "true");
    await expect(second.locator("#project-message")).toHaveAttribute("data-result", "preselected");
    expect(await second.evaluate(() => location.search)).toBe("");
    // preselect renders no agent definitions and mounts no agent/chat/session surface
    await expect(second.locator("#launcher-agent option")).toHaveCount(0);
    await expect(second.locator("[data-agent], [data-chat], [data-session]")).toHaveCount(0);
    // the server never created a runtime for the preselect
    const listed = await second.evaluate(async () => (await fetch("/api/projects")).json()) as { projects: Array<{ id: string; selected: boolean; liveChats: number }> };
    const row = listed.projects.find(candidate => candidate.id === id);
    expect(row?.selected).toBe(false);
    expect(row?.liveChats).toBe(0);
    await second.waitForTimeout(200);
    expect(server.stderr().filter(line => /spawned agent/.test(line))).toEqual([]);
    // Only this explicit action opens the project; the URL created no runtime.
    await second.locator("#shell-drawer-close").click();
    await openHere.click();
    await expect(second.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await expect(app).toHaveAttribute("data-project", id);
    await expect(second.locator("#shell-project-name")).toHaveText(basename(dir));
    await expect(empty).toHaveAttribute("data-kind", "no-selection");
    await expect(second.locator("#launcher-agent option[value='demo-agent']")).toHaveCount(1);
    await expect(second.locator("[data-agent], [data-chat], [data-session]")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});

test("an unknown ?project= refuses explicitly and leaves the launcher usable", async ({ page, context }) => {
  const server = await startServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(`${new URL(server.url).origin}/?project=not-a-saved-project`);
    await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
    await second.locator("#projects-toggle").click();
    const message = second.locator("#project-message");
    await expect(message).toHaveAttribute("data-result", "refused");
    await expect(message).not.toBeEmpty();
    await expect(second.locator("#project-form")).toBeVisible();
    await expect(second.locator("#directory")).toBeEditable();
    await expect(second.locator("#select-project")).toBeEnabled();
    expect(await second.evaluate(() => location.search)).toBe("");
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});

test("a restarted server highlights the newest catalog project without auto-opening", async ({ page }) => {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-state-"));
  const olderDir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  // An older catalog record proves the highlight comes from the catalog's
  // newest lastOpenedAt, not from array order or sessionStorage.
  await writeFile(join(stateDir, "projects.json"), JSON.stringify({
    version: 1,
    projects: [{
      id: "project-older",
      displayName: basename(olderDir),
      chosenPath: olderDir,
      canonicalDir: olderDir,
      createdAt: "2026-01-01T00:00:00.000Z",
      lastOpenedAt: "2026-01-01T00:00:00.000Z",
    }],
  }));
  const first = await demoAgentServer({ stateDir });
  let id = "";
  const canonical = dir;
  try {
    await page.goto(first.url);
    await openProject(page, first.url, dir);
    id = (await page.locator("#app").getAttribute("data-project"))!;
  } finally { await first.dispose(); }

  const second = await demoAgentServer({ stateDir });
  try {
    await page.goto(second.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.locator("#projects-toggle").click();
    const row = page.locator(`#recents li[data-project-id="${id}"]`);
    await expect(row).toHaveAttribute("data-highlight", "true");
    await expect(row.locator(".recents-hint")).toContainText(/reopen/i);
    await expect(page.locator('#recents li[data-project-id="project-older"]')).not.toHaveAttribute("data-highlight", "true");
    // a fresh origin has no sessionStorage: the hint is durable catalog state
    expect(await page.evaluate(() => sessionStorage.getItem("schaltpult.lastProject"))).toBeNull();
    // no auto-open, no spawn
    await expect(page.locator("#canonical-dir")).toBeEmpty();
    await expect(page.locator("[data-agent], [data-chat], [data-session]")).toHaveCount(0);
    // reopening is explicit
    await row.locator(".open-recent").click();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await expect(page.locator("#canonical-dir")).toHaveText(canonical);
    await expect(page.locator("#launcher-agent option[value='demo-agent']")).toHaveCount(1);
    await expect(page.locator("[data-agent], [data-chat], [data-session]")).toHaveCount(0);
    expect(second.stderr().filter(line => /spawned agent/.test(line))).toEqual([]);
  } finally { await second.dispose(); }
});

// 41-06: one project per tab, explicit new-tab entry, and dead-row Forget.

async function smokeServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-launch-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  await writeFile(configPath, JSON.stringify({
    smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke Agent", env: { SMOKE_MARKER: markerPath } },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = createMarkerReader(markerPath);
  return { server, markerLines, dispose: () => server.dispose() };
}

async function selectProject(page: import("@playwright/test").Page, dir: string): Promise<string> {
  await openProject(page, page.url(), dir);
  return (await page.locator("#app").getAttribute("data-project"))!;
}

async function launchChat(page: import("@playwright/test").Page): Promise<void> {
  await launchAgent(page, "smoke");
  await page.locator("#app .consent .btn-primary").click();
  await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
  await expect(page.locator("#stop-chat")).toBeVisible();
}

function spawnCount(server: { stderr(): string[] }): number {
  return server.stderr().filter(line => /standalone ports: spawned agent/.test(line)).length;
}

/** Real children of the server process — the smoke agents it owns. */
function childPidsOf(pid: number): number[] {
  try {
    return execFileSync("ps", ["-o", "pid=", "--ppid", String(pid)], { encoding: "utf8" })
      .split("\n").map(line => line.trim()).filter(line => line.length > 0).map(Number);
  } catch { return []; }
}

const composerOf = (target: import("@playwright/test").Page) => target.locator("textarea[data-role='composer-input']");
async function sendPrompt(target: import("@playwright/test").Page, text: string): Promise<void> {
  await composerOf(target).fill(text);
  await composerOf(target).press("Enter");
}

test("a live chat locks same-tab open while new-tab entry stays available", async ({ page }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const one = await mkdtemp(join(tmpdir(), "acp-project-"));
  const two = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(ctx.server.url);
    await selectProject(page, one);
    await selectProject(page, two);
    await launchChat(page);
    await page.locator("#projects-toggle").click();
    // Every recent keeps a per-row new-tab action; same-tab Open is gone once
    // a chat is live. Per-row controls are class-based, not document ids.
    const rows = page.locator("#recents li[data-project-id]");
    await expect(rows).toHaveCount(2);
    for (let index = 0; index < 2; index += 1) {
      const row = rows.nth(index);
      await expect(row.locator(".open-in-new-tab")).toHaveCount(1);
      // Round 3: the new-tab action is a labelled external-link icon; the
      // tab's own project still says Current.
      await expect(row.locator(".open-in-new-tab")).toHaveAttribute("aria-label", /^Open .+ in new tab$/);
      const openRecent = row.locator(".open-recent");
      const count = await openRecent.count();
      if (count > 0) await expect(openRecent).toBeDisabled();
    }
    await expect(page.locator("#recents .recents-current")).toHaveCount(1);
    // R2-7 (F6/F7): one leading sentence, then the saved list; the directory
    // form is collapsed behind its disclosure instead of appearing active.
    const lock = page.locator("#project-form-lock");
    await expect(lock).toBeVisible();
    await expect(lock).toContainText("Open another project in a new tab");
    const lockBox = (await lock.boundingBox())!;
    const listBox = (await rows.first().boundingBox())!;
    expect(lockBox.y).toBeLessThan(listBox.y);
    const form = page.locator("#project-form");
    await expect(form).toBeHidden();
    const addToggle = page.locator("#project-form-toggle");
    await expect(addToggle).toBeVisible();
    await expect(addToggle).toHaveAttribute("aria-expanded", "false");
    await addToggle.click();
    await expect(addToggle).toHaveAttribute("aria-expanded", "true");
    await expect(form).toBeVisible();
    await expect(page.locator("#directory")).toBeDisabled();
    await expect(page.locator("#select-project")).toBeDisabled();
    await page.locator("#project-form").evaluate(form => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "locked");
    await expect(page.locator("#project-message")).toContainText("new tab");
    await expect(page.locator("#recents [id]")).toHaveCount(0);
    // The singleton shell Projects link opens `/` in a new tab.
    const link = page.locator("#projects-link");
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute("href", "/");
    await expect(link).toHaveAttribute("target", "_blank");

    const target = rows.first().getAttribute("data-project-id");
    const projectId = (await target)!;
    await page.evaluate(() => {
      (window as unknown as { __opened: Array<{ url: string; target: string }> }).__opened = [];
      window.open = (url?: string | URL, name?: string) => {
        (window as unknown as { __opened: Array<{ url: string; target: string }> }).__opened.push({ url: String(url), target: name ?? "" });
        return null;
      };
    });
    await rows.first().locator(".open-in-new-tab").click();
    const opened = await page.evaluate(() => (window as unknown as { __opened: Array<{ url: string; target: string }> }).__opened);
    expect(opened[0]?.url).toBe(`/?project=${encodeURIComponent(projectId)}`);
    expect(opened[0]?.target).toBe("_blank");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("two tabs on one project share its runtime while another project keeps its cwd", async ({ page, context }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const one = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const two = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const origin = new URL(ctx.server.url).origin;
  try {
    await page.goto(ctx.server.url);
    const firstId = await selectProject(page, one);
    await launchChat(page);
    await expect(page.locator("#app [data-role='banner-dir']")).toHaveAttribute("title", one);
    await expect(async () => expect(spawnCount(ctx.server)).toBe(1)).toPass();

    // A second tab on the SAME project preselects then reopens that one runtime.
    const sameProject = await context.newPage();
    sameProject.on("pageerror", error => errors.push(error.message));
    await sameProject.goto(`${origin}/?project=${encodeURIComponent(firstId)}`);
    await sameProject.locator("#projects-toggle").click();
    await sameProject.locator(`#recents li[data-project-id="${firstId}"] .open-recent`).click();
    await expect(sameProject.locator("#project-message")).toHaveAttribute("data-result", "selected");
    const listed = await sameProject.evaluate(async () => (await fetch("/api/projects")).json()) as { projects: Array<{ id: string; selected: boolean; liveChats: number }> };
    const shared = listed.projects.find(candidate => candidate.id === firstId);
    expect(shared?.selected).toBe(true);
    expect(shared?.liveChats).toBe(1);
    await sameProject.waitForTimeout(200);
    expect(spawnCount(ctx.server)).toBe(1);

    // A tab on another project gets its own runtime, process and cwd.
    const otherProject = await context.newPage();
    otherProject.on("pageerror", error => errors.push(error.message));
    await otherProject.goto(ctx.server.url);
    const secondId = await selectProject(otherProject, two);
    expect(secondId).not.toBe(firstId);
    await launchChat(otherProject);
    await expect(otherProject.locator("#app [data-role='banner-dir']")).toHaveAttribute("title", two);
    // the first tab's chat never changes project or cwd
    await expect(page.locator("#app [data-role='banner-dir']")).toHaveAttribute("title", one);
    await expect(page.locator("#app")).toHaveAttribute("data-project", firstId);
    await expect(async () => expect(spawnCount(ctx.server)).toBe(2)).toPass();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a missing row offers Forget and disappears only after a successful write", async ({ page }) => {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-state-"));
  const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const id = "project-forgettable";
  await writeFile(join(stateDir, "projects.json"), JSON.stringify({
    version: 1,
    projects: [{
      id,
      displayName: basename(dir),
      chosenPath: dir,
      canonicalDir: dir,
      createdAt: "2026-11-13T00:00:00.000Z",
      lastOpenedAt: "2026-11-13T00:00:00.000Z",
    }],
  }));
  const server = await startServerWith({ stateDir });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const { rm } = await import("node:fs/promises");
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const row = page.locator(`#recents li[data-project-id="${id}"]`);
    await expect(row).toHaveCount(1);
    // an available row never offers Forget
    await expect(row.locator(".forget-project")).toHaveCount(0);

    await rm(dir, { recursive: true, force: true });
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.locator("#projects-toggle").click();
    await expect(row.locator("span[data-badge='missing']")).toHaveCount(1);
    await row.locator(".forget-project").click();
    await expect(row).toHaveCount(0);
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "forgotten");
    const listed = await page.evaluate(async () => (await fetch("/api/projects")).json()) as { projects: Array<{ id: string }> };
    expect(listed.projects.map(project => project.id)).not.toContain(id);
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});

test("Forget on a selected row is refused as project-in-use and keeps the row", async ({ page }) => {
  const server = await startServer();
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(server.url);
    const id = await selectProject(page, dir);
    const row = page.locator(`#recents li[data-project-id="${id}"]`);
    await expect(row).toHaveCount(1);
    await expect(row.locator(".forget-project")).toHaveCount(0);
    const outcome = await page.evaluate(async projectId => {
      const response = await fetch("/api/projects/forget", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId }) });
      return { status: response.status, body: await response.json() as { error?: string } };
    }, id);
    expect(outcome.status).toBe(409);
    expect(outcome.body.error).toBe("project-in-use");
    await expect(row).toHaveCount(1);
  } finally { await server.dispose(); }
});

// 41-07: PROJ-03/PROJ-04 concurrency and isolation in real Chromium against
// the real server. The smoke fixture returns the SAME raw session id
// (`smoke-session`) for every spawn, so the two live sessions coincide by id;
// the evidence rests on two real-fs session-new markers and project-scoped
// transcripts, never on an unrendered shell id.
test("two projects run concurrently without crossing and shutdown retires both", async ({ page, context }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const one = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const two = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const beforeOne = await readdir(one);
  const beforeTwo = await readdir(two);
  try {
    // Tab A: save, reopen and launch its own chat.
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const firstId = await selectProject(page, one);
    await launchChat(page);
    await expect(page.locator("#app [data-role='banner-dir']")).toHaveAttribute("title", one);

    // Tab B joins the same browser context, so it inherits the session cookie
    // but owns its own project, runtime, process, consent and transcript.
    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(ctx.server.url);
    await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
    const secondId = await selectProject(second, two);
    expect(secondId).not.toBe(firstId);
    await launchChat(second);
    await expect(second.locator("#app [data-role='banner-dir']")).toHaveAttribute("title", two);

    // Both chats are live at the same time; neither tab retargeted the other.
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    await expect(second.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(second.locator("#stop-chat")).toBeVisible();
    await expect(page.locator("#app")).toHaveAttribute("data-project", firstId);
    await expect(second.locator("#app")).toHaveAttribute("data-project", secondId);
    await expect(page.locator("#app [data-role='banner-dir']")).toHaveAttribute("title", one);
    await expect(async () => expect(spawnCount(ctx.server)).toBe(2)).toPass();
    const hint = await second.evaluate(() => sessionStorage.getItem("schaltpult.lastChat"));
    const chatB = (JSON.parse(hint ?? "{}") as { chatId?: string }).chatId ?? "";
    expect(chatB).not.toBe("");

    // Distinct prompts prove each transcript only ever shows its own work even
    // though both ACP sessions carry the identical raw id `smoke-session`.
    await sendPrompt(page, "alpha");
    await sendPrompt(second, "beta");
    await expect(page.locator("#app .row.user", { hasText: "alpha" })).toHaveCount(1);
    await expect(second.locator("#app .row.user", { hasText: "beta" })).toHaveCount(1);
    await expect(page.locator("#app .row.user", { hasText: "beta" })).toHaveCount(0);
    await expect(second.locator("#app .row.user", { hasText: "alpha" })).toHaveCount(0);
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(1);
    await expect(second.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(1);
    await expect(async () => {
      const lines = await ctx.markerLines();
      expect(lines.filter(line => line === "session-new")).toHaveLength(2);
      expect(lines).toContain("prompt-start:alpha");
      expect(lines).toContain("prompt-start:beta");
    }).toPass();

    // A connection bound to A refuses a fully shaped command for B's chat: no
    // B transcript change and page 1 keeps addressing its own project/chat.
    await page.evaluate(async ({ projectA, projectB, chatId }: { projectA: string; projectB: string; chatId: string }) => {
      const socket = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/stream`);
      const received: Array<Record<string, unknown>> = [];
      socket.addEventListener("message", event => { received.push(JSON.parse(String(event.data)) as Record<string, unknown>); });
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener("open", () => resolve(), { once: true });
        socket.addEventListener("error", () => reject(new Error("stream refused")), { once: true });
      });
      // Bind exactly like a tab's own socket does on its first command — with
      // a read-only diagnostics projection of project A.
      socket.send(JSON.stringify({ command: "diagnostics/read", projectId: projectA }));
      await new Promise(resolve => setTimeout(resolve, 200));
      socket.send(JSON.stringify({ command: "chat/send", projectId: projectB, chatId, text: "cross-project" }));
      await new Promise(resolve => setTimeout(resolve, 400));
      socket.close();
      (window as unknown as { __crossProjectFrames?: Array<Record<string, unknown>> }).__crossProjectFrames = received;
    }, { projectA: firstId, projectB: secondId, chatId: chatB });
    const frames = await page.evaluate(() => (window as unknown as { __crossProjectFrames?: Array<Record<string, unknown>> }).__crossProjectFrames ?? []) as Array<Record<string, unknown>>;
    expect(frames.some(frame => frame.t === "diagnostics" && frame.projectId === firstId)).toBe(true);
    await expect(second.locator("#app .row.user", { hasText: "cross-project" })).toHaveCount(0);
    expect(await ctx.markerLines()).not.toContain("prompt-start:cross-project");
    await expect(async () => {
      expect(ctx.server.stderr().filter(line => /refused command \(connection bound to another project\)/.test(line)).length).toBeGreaterThan(0);
    }).toPass();
    await expect(page.locator("#app")).toHaveAttribute("data-project", firstId);
    await expect(second.locator("#app")).toHaveAttribute("data-project", secondId);

    // Closing page 1 drops only its lease: A's process stays owned and live.
    const agentPids = childPidsOf(ctx.server.pid);
    expect(agentPids).toHaveLength(2);
    await page.close();
    await second.waitForTimeout(400);
    expect(spawnCount(ctx.server)).toBe(2);
    expect(ctx.server.stderr().filter(line => /shutdown:|retired/.test(line))).toEqual([]);
    for (const pid of agentPids) expect(() => process.kill(pid, 0)).not.toThrow();
    await expect(second.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(second.locator("#stop-chat")).toBeVisible();

    // Server shutdown retires every owner for both projects — truthfully
    // confirmed — and no project directory gains a file.
    process.kill(ctx.server.pid, "SIGTERM");
    await ctx.server.exited;
    const shutdownLine = ctx.server.stderr().find(line => line.startsWith("shutdown:"));
    expect(shutdownLine).toBeDefined();
    expect((JSON.parse(shutdownLine!.slice("shutdown:".length)) as { confirmed?: boolean }).confirmed).toBe(true);
    for (const pid of agentPids) expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
    expect(await readdir(one)).toEqual(beforeOne);
    expect(await readdir(two)).toEqual(beforeTwo);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

// webapp-open-project-feedback: reopening a saved project must move every
// selection-owned surface at once. The header used to keep "No project
// selected" because only the directory form ran the shared welcome render.
test("reopening a recent updates the header and empty surface, not just the row", async ({ page, context }) => {
  const server = await demoAgentServer();
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(server.url);
    await openProject(page, server.url, dir);
    const projectId = (await page.locator("#app").getAttribute("data-project"))!;
    const canonical = await realpath(dir);

    // A second tab has no sessionStorage hint: it starts genuinely unselected.
    const tab = await context.newPage();
    tab.on("pageerror", error => errors.push(error.message));
    await tab.goto(server.url);
    await expect(tab.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(tab.locator("#shell-project-name")).toHaveText("No project selected");
    await tab.locator("#projects-toggle").click();
    const row = tab.locator(`#recents li[data-project-id="${projectId}"]`);
    await expect(row).toHaveCount(1);

    await row.locator(".open-recent").click();
    await expect(tab.locator("#app")).toHaveAttribute("data-project", projectId);
    await expect(tab.locator("#shell-project-name")).toHaveText(basename(canonical));
    await expect(tab.locator("#shell-project-path")).toHaveText(canonical);
    await expect(tab.locator("#shell-project-path")).toBeVisible();
    await expect(tab.locator("[data-role='chat-empty']")).toHaveAttribute("data-kind", "no-selection");
    await expect(tab.locator("[data-role='chat-empty'] h3")).toHaveText("No conversation selected");
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});

// The confirmation response is the selection authority. Catalog and recents are
// detail loads; failing them must not leave the surface claiming no project.
test("the selection surface appears even when catalog and recents detail fail", async ({ page, context }) => {
  const server = await startServer();
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(server.url);
    await openProject(page, server.url, dir);
    const projectId = (await page.locator("#app").getAttribute("data-project"))!;

    const tab = await context.newPage();
    tab.on("pageerror", error => errors.push(error.message));
    await tab.goto(server.url);
    await expect(tab.locator("#app")).toHaveAttribute("data-state", "authorized");
    await tab.locator("#projects-toggle").click();
    const row = tab.locator(`#recents li[data-project-id="${projectId}"]`);
    await expect(row).toHaveCount(1);
    // Fail every detail read from here on; the open POST still succeeds.
    await tab.route("**/api/projects**", route => {
      const url = new URL(route.request().url());
      const detail = route.request().method() === "GET"
        && (url.pathname === "/api/projects" || url.pathname.endsWith("/catalog"));
      return detail ? route.abort() : route.continue();
    });

    await row.locator(".open-recent").click();
    await expect(tab.locator("#app")).toHaveAttribute("data-project", projectId);
    await expect(tab.locator("#shell-project-name")).toHaveText(basename(dir));
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});

// A slow open must say so immediately instead of looking inert.
test("an open request shows progress before the server answers", async ({ page, context }) => {
  const server = await startServer();
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(server.url);
    await openProject(page, server.url, dir);
    const projectId = (await page.locator("#app").getAttribute("data-project"))!;

    const tab = await context.newPage();
    await tab.goto(server.url);
    await expect(tab.locator("#app")).toHaveAttribute("data-state", "authorized");
    await tab.locator("#projects-toggle").click();
    const row = tab.locator(`#recents li[data-project-id="${projectId}"]`);
    await expect(row).toHaveCount(1);
    await tab.route("**/api/projects/open", async route => {
      await new Promise(resolve => setTimeout(resolve, 1_500));
      await route.continue();
    });

    const open = row.locator(".open-recent");
    await open.click();
    await expect(tab.locator("#project-message")).toHaveAttribute("data-result", "opening");
    await expect(tab.locator("#project-message")).toHaveText("Opening project…");
    await expect(open).toBeDisabled();
    await expect(open).toHaveText("Opening…");
    await expect(tab.locator("#shell-project-name")).toHaveText(basename(dir));
  } finally { await server.dispose(); }
});

// WR-01 (phase 41 review): `selected` means a runtime exists in this server,
// not that work runs. Only an active/live-chat project may say "Running".
test("a merely selected project is not labelled Running", async ({ page }) => {
  const server = await startServer();
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(server.url);
    await openProject(page, server.url, dir);
    const projectId = (await page.locator("#app").getAttribute("data-project"))!;
    const row = page.locator(`#recents li[data-project-id="${projectId}"]`);
    await expect(row).toHaveCount(1);
    await expect(row.locator("span[data-badge='running']")).toHaveCount(0);
    const listed = await page.evaluate(async () => (await fetch("/api/projects")).json()) as { projects: Array<{ id: string; selected: boolean; active: boolean }> };
    const record = listed.projects.find(candidate => candidate.id === projectId);
    expect(record?.selected).toBe(true);
    expect(record?.active).toBe(false);
  } finally { await server.dispose(); }
});

// The directory form shares the same progress contract as a saved row.
test("the directory form reports progress before the server answers", async ({ page }) => {
  const server = await startServer();
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.locator("#projects-toggle").click();
    await page.locator("#directory").fill(dir);
    await page.route("**/api/projects/select", async route => {
      await new Promise(resolve => setTimeout(resolve, 1_500));
      await route.continue();
    });

    const submit = page.locator("#select-project");
    await submit.click();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "opening");
    await expect(page.locator("#project-message")).toHaveText("Opening project…");
    await expect(submit).toBeDisabled();
    await expect(page.locator("#shell-project-name")).not.toHaveText("No project selected");
  } finally { await server.dispose(); }
});
