// A tool call that names another session opens that conversation, and a plan
// shows the file it is kept in.
import { expect } from "@playwright/test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";

const AGENT = join(process.cwd(), "test/browser/webapp/support/subagentSmokeAgent.ts");

test("a named session opens its conversation, and a plan names its file", async ({ page }) => {
  test.setTimeout(90_000);
  const configDir = await mkdtemp(join(tmpdir(), "acp-reference-"));
  const configPath = join(configDir, "agents.json");
  const project = await mkdtemp(join(tmpdir(), "acp-reference-project-"));
  await writeFile(configPath, JSON.stringify({ smoke: { command: process.execPath, args: [AGENT], displayName: "Subagent Agent" } }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  try {
    await openChat(page, server.url, project);
    const composer = page.locator("textarea[data-role='composer-input']");
    await composer.fill("child:reference");
    await composer.press("Enter");

    await expect(page.locator(".plan-path")).toHaveText("docs/plans/ship-it.md", { timeout: 30_000 });
    await expect(page.locator(".plan-markdown")).toContainText("Ship it");
    const row = page.locator(".row.tool", { hasText: "Ask the researcher" });

    const link = page.getByRole("button", { name: "Open conversation — Researcher" });
    if (!await link.isVisible()) await row.getByRole("button", { name: "Toggle tool output" }).click();
    await expect(page.getByText("Session elsewhere")).toBeVisible();
    await expect(page.locator(".session-link")).toHaveCount(1);
    if (process.env.SHOT !== undefined) await page.screenshot({ path: `${process.env.SHOT}-root.png` });
    await link.click();
    await expect(page.getByText("child stream one")).toBeVisible();
    if (process.env.SHOT !== undefined) await page.screenshot({ path: `${process.env.SHOT}-child.png` });
  } finally {
    await server.dispose();
  }
});
