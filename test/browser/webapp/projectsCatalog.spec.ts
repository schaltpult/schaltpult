// 41-05: the saved-project catalog surface — real server, real Chromium.
// Every case drives an isolated SCHALTPULT_STATE_DIR created by the harness.
import { expect } from "@playwright/test";
import { writeFile, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { startServer, startServerWith, test, tempDir } from "./support/serverHarness";
import { demoAgentServer } from "./support/demoAgentServer";
import { openProject } from "./support/openChat";

test("saved projects list newest first and reopen one without spawning", async ({ page }) => {
  const server = await demoAgentServer();
  const one = await tempDir("acp-project-");
  const two = await tempDir("acp-project-");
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
    await expect(rows.nth(0).locator("[data-role='recents-name']")).toHaveText(basename(secondCanonical));
    await expect(rows.nth(0).locator("[data-role='recents-path']")).toHaveText(secondCanonical);
    await expect(rows.nth(0).locator("[data-role='recents-last-opened']")).not.toBeEmpty();
    // WR-01: a selected runtime with no live chat is not "Running".
    await expect(rows.nth(0).locator("span[data-badge='running']")).toHaveCount(0);
    await expect(rows.nth(0).locator("span[data-badge='missing']")).toHaveCount(0);
    // Per-row controls are class-based — no duplicate document ids.
    await expect(page.locator("#recents [id]")).toHaveCount(0);
    // R2-7 (F7): the open project's row says Current instead of offering a
    // second same-tab Open.
    await expect(page.locator("#recents [data-role='open-recent']")).toHaveCount(1);
    await expect(rows.nth(0)).toHaveAttribute("data-current", "true");
    await expect(rows.nth(0).locator("[data-role='recents-current']")).toHaveText("Current");
    await expect(rows.nth(1).locator("[data-role='open-recent']")).toHaveCount(1);

    await page.locator(`#recents li[data-project-id="${firstId}"] [data-role='open-recent']`).click();
    await expect(app).toHaveAttribute("data-project", firstId);
    await expect(page.locator("#canonical-dir")).toHaveText(firstCanonical);
    await expect(page.locator("#directory")).toHaveValue("");
    await expect(page.locator("#directory")).toHaveAttribute("placeholder", "Absolute path, e.g. /home/you/code/my-project");
    await expect(page.locator("#launcher-agent option[value='demo-agent']")).toHaveCount(1);
    // reopening is a metadata operation: no agent, chat or session surface
    await expect(page.locator("[data-agent], [data-chat], [data-session]")).toHaveCount(0);
  } finally { await server.dispose(); }
});

test("a malformed catalog surfaces an explicit error and keeps the form usable", async ({ page }) => {
  const stateDir = await tempDir("acp-state-");
  await writeFile(join(stateDir, "projects.json"), "{ this is not json");
  const server = await startServerWith({ stateDir });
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
  } finally { await server.dispose(); }
});

test("a refresh restores the selected project and canonical path without spawning", async ({ page }) => {
  const server = await demoAgentServer();
  const dir = await tempDir("acp-project-");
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
  } finally { await server.dispose(); }
});

test("a saved directory removed after selection refuses on refresh and leaves the form usable", async ({ page }) => {
  const server = await startServer();
  const dir = await tempDir("acp-project-");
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
  const dir = await tempDir("acp-project-");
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
  const stateDir = await tempDir("acp-state-");
  const dir = await realpath(await tempDir("acp-project-"));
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
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const row = page.locator('#recents li[data-project-id="project-markup"]');
    await expect(row).toHaveCount(1);
    await expect(row.locator("[data-role='recents-name']")).toHaveText(markup);
    await expect(page.locator("#recents img")).toHaveCount(0);
  } finally { await server.dispose(); }
});
