// 41-06: dead-row Forget in the Projects drawer — real server, real Chromium.
import { expect } from "@playwright/test";
import { writeFile, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { startServer, startServerWith, test, tempDir } from "./support/serverHarness";
import { selectProject } from "./support/projectsFixture";

test("a missing row offers Forget and disappears only after a successful write", async ({ page }) => {
  const stateDir = await tempDir("acp-state-");
  const dir = await realpath(await tempDir("acp-project-"));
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
  const { rm } = await import("node:fs/promises");
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const row = page.locator(`#recents li[data-project-id="${id}"]`);
    await expect(row).toHaveCount(1);
    // an available row never offers Forget
    await expect(row.locator("[data-role='forget-project']")).toHaveCount(0);

    await rm(dir, { recursive: true, force: true });
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.locator("#projects-toggle").click();
    await expect(row.locator("span[data-badge='missing']")).toHaveCount(1);
    // The question says what stays; "no" changes nothing.
    await row.locator("[data-role='forget-project']").click();
    const question = page.locator("[data-role='confirm-dialog']");
    await expect(question).toContainText("API keys");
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
  } finally { await server.dispose(); }
});

test("Forget on a selected row is refused as project-in-use and keeps the row", async ({ page }) => {
  const server = await startServer();
  const dir = await tempDir("acp-project-");
  try {
    await page.goto(server.url);
    const id = await selectProject(page, dir);
    const row = page.locator(`#recents li[data-project-id="${id}"]`);
    await expect(row).toHaveCount(1);
    await expect(row.locator("[data-role='forget-project']")).toHaveCount(0);
    const outcome = await page.evaluate(async projectId => {
      const response = await fetch("/api/projects/forget", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId }) });
      return { status: response.status, body: await response.json() as { error?: string } };
    }, id);
    expect(outcome.status).toBe(409);
    expect(outcome.body.error).toBe("project-in-use");
    await expect(row).toHaveCount(1);
  } finally { await server.dispose(); }
});
