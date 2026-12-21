// Round 3 item 13: the start page centres its block, leads with recent
// projects, submits the inline open-folder form through the shared path, and
// collapses the empty rail regions while no project is open.
import { expect } from "@playwright/test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test, startServerWith } from "./support/serverHarness";

async function seededServer() {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-start-state-"));
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-start-project-")));
  await writeFile(join(stateDir, "projects.json"), JSON.stringify({
    version: 1,
    projects: [{
      id: "saved-one",
      displayName: basename(project),
      chosenPath: project,
      canonicalDir: project,
      createdAt: "2026-11-13T00:00:00.000Z",
      lastOpenedAt: "2026-11-13T00:00:00.000Z",
    }],
  }));
  const configDir = await mkdtemp(join(tmpdir(), "acp-start-config-"));
  const configPath = join(configDir, "agents.json");
  await writeFile(configPath, JSON.stringify({ "demo-agent": { command: "demo-agent", args: ["--acp"] } }));
  const server = await startServerWith({ stateDir, env: { SCHALTPULT_CONFIG: configPath } });
  return { server, stateDir, project, dispose: async () => {
    await server.dispose();
    await rm(stateDir, { recursive: true, force: true });
    await rm(configDir, { recursive: true, force: true });
  } };
}

test("start page centres recent projects, opens one, and collapses the empty rail", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await seededServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const empty = page.locator("[data-role='chat-empty']");
    await expect(empty).toHaveAttribute("data-kind", "no-project");

    const recent = empty.locator("[data-role='chat-empty-recent']");
    await expect(recent).toHaveCount(1);
    expect(await recent.evaluate(el => el.tagName)).toBe("BUTTON");
    await expect(recent.locator(".acp-empty-recent-name")).toHaveText(basename(ctx.project));
    await expect(recent.locator(".acp-empty-recent-path")).toHaveText(ctx.project);
    await expect(recent.locator(".acp-empty-recent-meta")).not.toBeEmpty();

    // The block is centred horizontally (max-width ~640) about a third down.
    const layout = await page.evaluate(() => {
      const region = document.querySelector("[data-role='chat-empty']")!.getBoundingClientRect();
      const block = document.querySelector("[data-role='chat-empty'] .acp-empty")!.getBoundingClientRect();
      return {
        centerDelta: Math.abs((region.left + region.right) / 2 - (block.left + block.right) / 2),
        width: block.width,
        topRatio: (block.top - region.top) / region.height,
      };
    });
    expect(layout.centerDelta).toBeLessThanOrEqual(2);
    expect(layout.width).toBeLessThanOrEqual(650);
    expect(layout.width).toBeGreaterThan(560);
    expect(layout.topRatio).toBeGreaterThan(0.22);
    expect(layout.topRatio).toBeLessThan(0.45);

    // No old Choose a project button; the small Manage projects opens the drawer.
    await expect(empty.getByRole("button", { name: "Choose a project", exact: true })).toHaveCount(0);
    await expect(page.locator("#rail-split")).toBeHidden();
    await page.waitForFunction(() =>
      (document.querySelector("#running-region .overview-empty")?.textContent ?? "").trim().length > 0);
    await expect(page.locator("#running-region .overview-empty")).toBeHidden();
    const runningHeight = await page.locator("#running-region").evaluate(el => el.getBoundingClientRect().height);
    const headingHeight = await page.locator("#running-heading").evaluate(el => {
      const head = el.closest(".region-head")!;
      return head.getBoundingClientRect().height;
    });
    expect(runningHeight).toBeLessThanOrEqual(headingHeight + 2);

    await empty.getByRole("button", { name: "Manage projects", exact: true }).click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await expect(page.locator("#shell-drawer")).toHaveAttribute("aria-label", "Projects");
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#shell-drawer")).toBeHidden();

    // One click on a recent row opens that project.
    await recent.click();
    await expect(page.locator("#app")).toHaveAttribute("data-project", "saved-one");
    await expect(page.locator("#shell-project-name")).toHaveText(basename(ctx.project));
    await expect(page.locator("[data-role='chat-empty']")).toHaveAttribute("data-kind", "no-selection");
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("start page inline open-folder form submits through the shared directory path", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await seededServer();
  const project2 = await realpath(await mkdtemp(join(tmpdir(), "acp-start-new-")));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const empty = page.locator("[data-role='chat-empty']");
    await expect(empty).toHaveAttribute("data-kind", "no-project");
    const form = empty.locator("[data-role='chat-empty-open-form']");
    const input = form.locator("input");
    await expect(input).toHaveAttribute("placeholder", "Absolute path, e.g. /home/you/code/my-project");
    await expect(input).toHaveValue("");
    const open = form.getByRole("button", { name: "Open", exact: true });
    const status = form.locator("[role='status']");

    await input.fill("/definitely/not/a/project/directory");
    await open.click();
    await expect(status).toHaveAttribute("data-result", "refused");
    await expect(status).toContainText("Refused:");
    await expect(open).toBeEnabled();

    await input.fill(project2);
    await open.click();
    await expect(page.locator("#app")).toHaveAttribute("data-project", /.+/);
    await expect(page.locator("#shell-project-name")).toHaveText(basename(project2));
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await rm(project2, { recursive: true, force: true });
    await ctx.dispose();
  }
});
