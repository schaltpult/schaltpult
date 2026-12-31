// The git state in the web app: counts in the header, "Uncommitted changes" in
// the View menu and the marks in the Files tree, with a real repository.
import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SHORT } from "./support/timeouts";

test.describe.configure({ timeout: SHORT });

test("shows the counts, the changes of the project and new ones after reading again", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-git-config-", projectPrefix: "acp-git-project-", cleanup: true,
    agents: [{ key: "v2", displayName: "V2 Agent", args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")], protocol: "v2", env: { ACP_V2_AGENT_CHILD: "1" } }],
  });
  const git = (...args: string[]): void => { execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", ctx.project, ...args], { stdio: "ignore" }); };
  try {
    git("init", "-q", "-b", "trunk");
    await writeFile(join(ctx.project, "a.txt"), "one\ntwo\n");
    git("add", ".");
    git("commit", "-qm", "first");
    await writeFile(join(ctx.project, "a.txt"), "one\n2\n");
    await page.setViewportSize({ width: 1280, height: 720 }); // wide enough for "This chat" to be open
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const branch = page.locator("#shell-project-branch");
    await expect(branch).toHaveText("trunk · 1 changed", { timeout: 15_000 });
    await expect(branch).toHaveAttribute("title", "Git branch: trunk, 1 changed file");
    await page.locator("[aria-controls='chat-view-menu']").first().click();
    await page.locator("[data-role=uncommitted-changes]").click();
    const panel = page.locator("[data-role='review-panel'][aria-label='Uncommitted changes']");
    await expect(panel.locator(".review-file")).toHaveCount(1);
    await expect(panel.locator("[data-role=review-summary]")).toHaveText("1 file +1 -1");
    await expect(panel.locator(".diff-line[data-op='+']")).toHaveText(/2/);
    await expect(panel.locator("[data-role=review-back]")).toBeFocused();
    await writeFile(join(ctx.project, "b.txt"), "new\n");
    await panel.locator("[data-role=review-refresh]").click();
    await expect(panel.locator(".review-file")).toHaveCount(2);
    if (process.env.REVIEW_SHOT) await page.screenshot({ path: process.env.REVIEW_SHOT });
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    const section = page.locator("#chat-sidebar [data-section='changes']");
    await expect(section.locator("li")).toHaveCount(2, { timeout: 15_000 });
    git("add", ".");
    git("commit", "-qm", "second");
    await expect(section.locator(".chat-sidebar-bare")).toHaveText("Uncommitted changesnone", { timeout: 15_000 });
    if (process.env.NONE_SHOT) await page.screenshot({ path: process.env.NONE_SHOT });
    await writeFile(join(ctx.project, "b.txt"), "newer\n");
    await expect(section.locator("li")).toHaveCount(1, { timeout: 15_000 });
    await page.locator("#files-toggle").click();
    await expect(page.locator(".files-row-badge[title='Not committed: modified']")).toHaveText("M");
  } finally { await ctx.dispose(); }
});

test("a project without git shows neither counts nor the page", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-nogit-config-", projectPrefix: "acp-nogit-project-", cleanup: true,
    agents: [{ key: "v2", displayName: "V2 Agent", args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")], protocol: "v2", env: { ACP_V2_AGENT_CHILD: "1" } }],
  });
  try {
    const answered = page.waitForResponse(response => response.url().endsWith("/git"));
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await answered;
    await page.locator("[aria-controls='chat-view-menu']").first().click();
    await expect(page.locator("[data-role=review-changes]")).toBeVisible();
    await expect(page.locator("[data-role=uncommitted-changes]")).toHaveCount(0);
    await expect(page.locator("#shell-project-branch")).toBeHidden();
  } finally { await ctx.dispose(); }
});

test("the right column lists the changed files and leads to one of them", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-gitside-config-", projectPrefix: "acp-gitside-project-", cleanup: true,
    agents: [{ key: "v2", displayName: "V2 Agent", args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")], protocol: "v2", env: { ACP_V2_AGENT_CHILD: "1" } }],
  });
  try {
    execFileSync("git", ["-C", ctx.project, "init", "-q", "-b", "trunk"], { stdio: "ignore" });
    // More files than the page unfolds by itself, and more than the list shows.
    for (let at = 10; at < 22; at++) await writeFile(join(ctx.project, `f${at}.txt`), `${"line\n".repeat(30)}end ${at}\n`);
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const section = page.locator("#chat-sidebar [data-section='changes']");
    await expect(section.locator("li")).toHaveCount(11, { timeout: 15_000 });
    await expect(section.locator("h3")).toContainText("12 changed");
    await section.getByRole("button", { name: /^f18\.txt/ }).click();
    const panel = page.locator("[data-role='review-panel'][aria-label='Uncommitted changes']");
    const file = panel.locator(".review-file[data-path='f18.txt']");
    await expect(file.locator(".review-file-toggle")).toBeFocused();
    await expect(file.locator(".review-file-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(file).toBeInViewport();
    await expect(panel.locator(".review-file-toggle[aria-expanded='true']")).toHaveCount(1);
    // Another one while the page is open.
    await section.getByRole("button", { name: /^f11\.txt/ }).click();
    await expect(panel.locator(".review-file[data-path='f11.txt'] .review-file-toggle")).toBeFocused();
    if (process.env.SIDEBAR_SHOT) await page.screenshot({ path: process.env.SIDEBAR_SHOT });
    await page.keyboard.press("Escape");
    await section.getByRole("button", { name: "2 more files" }).click();
    await expect(panel.locator(".review-file")).toHaveCount(12);
    await page.keyboard.press("Escape");

    // In a narrow window the column is a drawer, which makes way for the page.
    await page.keyboard.press("Alt+i");
    await expect(section).toBeHidden();
    await page.setViewportSize({ width: 420, height: 800 });
    await page.keyboard.press("Alt+i");
    await expect(section).toBeVisible();
    await section.getByRole("button", { name: /^f12\.txt/ }).click();
    await expect(section).toBeHidden();
    await expect(panel.locator(".review-file[data-path='f12.txt'] .review-file-toggle")).toBeFocused();
  } finally { await ctx.dispose(); }
});
