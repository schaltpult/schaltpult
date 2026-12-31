// 41-06: Forget in the Projects drawer — real server, real Chromium.
import { chooseUrl } from "./support/openChat";
import { expect } from "@playwright/test";
import { readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { startServer, startServerWith, test, tempDir } from "./support/serverHarness";
import { selectProject } from "./support/projectsFixture";

async function seedProject(stateDir: string, id: string, dir: string): Promise<void> {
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
}

test("an available row offers Forget, asks first, and disappears only after a successful write", async ({ page }) => {
  const stateDir = await tempDir("acp-state-");
  const dir = await realpath(await tempDir("acp-project-"));
  const id = "project-forgettable";
  await seedProject(stateDir, id, dir);
  const server = await startServerWith({ stateDir });
  try {
    await page.goto(chooseUrl(server.url));
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.locator("#projects-toggle").click();
    const row = page.locator(`#recents li[data-project-id="${id}"]`);
    await expect(row).toHaveCount(1);
    await expect(row.locator("span[data-badge='missing']")).toHaveCount(0);
    // An existing folder no longer blocks Forget.
    await expect(row.locator("[data-role='forget-project']")).toBeEnabled();
    // The question says what stays and what adding the folder again starts.
    await row.locator("[data-role='forget-project']").click();
    const question = page.locator("[data-role='confirm-dialog']");
    await expect(question).toContainText("folder");
    await expect(question).toContainText("agents' own sessions stay as they are");
    await expect(question).toContainText("API keys");
    for (const kept of ["agent definitions", "settings", "consents", "favourites", "permission rules", "fresh entry", "history, sessions and saved messages"]) {
      await expect(question).toContainText(kept);
    }
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    await expect(row).toHaveCount(1);
    await expect(row.locator("[data-role='forget-project']")).toBeFocused();
    await row.locator("[data-role='forget-project']").click();
    await question.getByRole("button", { name: "Forget project" }).click();
    await expect(row).toHaveCount(0);
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "forgotten");
    const listed = await page.evaluate(async () => (await fetch("/api/projects")).json()) as { projects: Array<{ id: string }> };
    expect(listed.projects.map(project => project.id)).not.toContain(id);
    expect((await stat(dir)).isDirectory()).toBe(true);
  } finally { await server.dispose(); }
});

test("a missing row still offers Forget and carries the missing badge", async ({ page }) => {
  const stateDir = await tempDir("acp-state-");
  const dir = await realpath(await tempDir("acp-project-"));
  const id = "project-missing";
  await seedProject(stateDir, id, dir);
  await rm(dir, { recursive: true, force: true });
  const server = await startServerWith({ stateDir });
  try {
    await page.goto(chooseUrl(server.url));
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.locator("#projects-toggle").click();
    const row = page.locator(`#recents li[data-project-id="${id}"]`);
    await expect(row).toHaveCount(1);
    await expect(row.locator("span[data-badge='missing']")).toHaveCount(1);
    await expect(row.locator("[data-role='forget-project']")).toBeEnabled();
  } finally { await server.dispose(); }
});

test("Forget on the current row is disabled with the in-use reason and the API refuses", async ({ page }) => {
  const server = await startServer();
  const dir = await tempDir("acp-project-");
  try {
    await page.goto(chooseUrl(server.url));
    const id = await selectProject(page, dir);
    await page.locator("#projects-toggle").click();
    const row = page.locator(`#recents li[data-project-id="${id}"]`);
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("data-current", "true");
    const forget = row.locator("[data-role='forget-project']");
    await expect(forget).toBeDisabled();
    await expect(forget).toHaveAttribute("title", "Project in use — stop its work first");
    await expect(forget).toHaveAttribute("aria-label", /Project in use — stop its work first/);
    const outcome = await page.evaluate(async projectId => {
      const response = await fetch("/api/projects/forget", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId }) });
      return { status: response.status, body: await response.json() as { error?: string } };
    }, id);
    expect(outcome.status).toBe(409);
    expect(outcome.body.error).toBe("project-in-use");
    await expect(row).toHaveCount(1);
  } finally { await server.dispose(); }
});

test("Forget refused by another live tab is shown on the message line and keeps the row", async ({ page, context }) => {
  const server = await startServer();
  const dir = await tempDir("acp-project-");
  const origin = new URL(server.url).origin;
  try {
    await page.goto(chooseUrl(server.url));
    const id = await selectProject(page, dir);
    const other = await context.newPage();
    await other.goto(chooseUrl(`${origin}/`));
    await expect(other.locator("#app")).toHaveAttribute("data-state", "authorized");
    await other.locator("#projects-toggle").click();
    const row = other.locator(`#recents li[data-project-id="${id}"]`);
    await expect(row).toHaveCount(1);
    await row.locator("[data-role='forget-project']").click();
    await other.locator("[data-role='confirm-dialog']").getByRole("button", { name: "Forget project" }).click();
    const message = other.locator("#project-message");
    await expect(message).toHaveAttribute("data-result", "project-in-use");
    await expect(message).toHaveText("Project in use — stop its work first");
    await expect(row).toHaveCount(1);
    expect(JSON.parse(await readFile(join(server.stateDir, "projects.json"), "utf8")).projects).toHaveLength(1);
  } finally { await server.dispose(); }
});
