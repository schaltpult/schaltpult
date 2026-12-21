// Zero configured agents is now the first-run state: the rail's Agents region
// states it and offers Add agent, which opens the Agent management drawer.
import { expect } from "@playwright/test";
import { agentServer } from "./support/agentServer";
import { openProject } from "./support/openChat";
import { test } from "./support/serverHarness";

test("empty agents.json shows the rail message, Add agent opens agent management, and the pre-project rail stays collapsed", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await agentServer({
    configPrefix: "acp-agents-empty-config-",
    projectPrefix: "acp-agents-empty-project-",
    agents: [],
    cleanup: true,
  });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    // No project open: the rail collapses the Agents region before any snapshot.
    await expect(page.locator("#agents-region .region-body")).toBeHidden();

    await openProject(page, ctx.server.url, ctx.project);
    const empty = page.locator("#agents-region .agents-empty");
    await expect(empty).toBeVisible();
    await expect(empty).toContainText("No agents configured.");
    const add = empty.getByRole("button", { name: "Add agent…", exact: true });
    await expect(add).toBeVisible();

    await add.click();
    const drawer = page.locator("#shell-drawer");
    await expect(drawer).toBeVisible();
    await expect(drawer).toHaveAttribute("aria-label", "Agent management");
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
