// 41-06: a project-specific URL is a catalog-validated display hint. It fills
// the launcher and highlights the row; it never creates a runtime or spawns.
import { expect } from "@playwright/test";
import { writeFile, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { startServer, test, tempDir } from "./support/serverHarness";
import { demoAgentServer } from "./support/demoAgentServer";
import { openProject } from "./support/openChat";
import { settleWindow } from "../support/waits.js";

// 41-06: a project-specific URL is a catalog-validated display hint. It fills
// the launcher and highlights the row; it never creates a runtime or spawns.
test("a ?project= URL preselects a saved project with zero runtime", async ({ page, context }) => {
  const stateDir = await tempDir("acp-state-");
  const dir = await realpath(await tempDir("acp-project-"));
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
  try {
    // First page redeems the bootstrap token and carries the session cookie.
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const second = await context.newPage();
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
    await settleWindow(second, 200, "preselecting a project creates no runtime");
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
  } finally { await server.dispose(); }
});

test("an unknown ?project= refuses explicitly and leaves the launcher usable", async ({ page, context }) => {
  const server = await startServer();
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const second = await context.newPage();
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
  } finally { await server.dispose(); }
});

test("a restarted server highlights the newest catalog project without auto-opening", async ({ page }) => {
  const stateDir = await tempDir("acp-state-");
  const olderDir = await realpath(await tempDir("acp-project-"));
  const dir = await realpath(await tempDir("acp-project-"));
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
    await expect(row.locator("[data-role='recents-hint']")).toContainText(/reopen/i);
    await expect(page.locator('#recents li[data-project-id="project-older"]')).not.toHaveAttribute("data-highlight", "true");
    // a fresh origin has no sessionStorage: the hint is durable catalog state
    expect(await page.evaluate(() => sessionStorage.getItem("schaltpult.lastProject"))).toBeNull();
    // no auto-open, no spawn
    await expect(page.locator("#canonical-dir")).toBeEmpty();
    await expect(page.locator("[data-agent], [data-chat], [data-session]")).toHaveCount(0);
    // reopening is explicit
    await row.locator("[data-role='open-recent']").click();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await expect(page.locator("#canonical-dir")).toHaveText(canonical);
    await expect(page.locator("#launcher-agent option[value='demo-agent']")).toHaveCount(1);
    await expect(page.locator("[data-agent], [data-chat], [data-session]")).toHaveCount(0);
    expect(second.stderr().filter(line => /spawned agent/.test(line))).toEqual([]);
  } finally { await second.dispose(); }
});
