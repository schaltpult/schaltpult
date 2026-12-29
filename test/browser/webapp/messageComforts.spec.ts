// What other places put into the message box of the web app, with a real
// agent: files after an `@`, a quote, comments on changes, saved prompts; and
// a chat marked as unread, the count in the title and the sound.
import { expect, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { composer, send } from "./support/composer";
import { clickHeaderMenu } from "./support/headerMenu";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

const agent = (key: string, file: string, env: Record<string, string>) =>
  ({ key, displayName: key, args: ["--no-warnings", join(process.cwd(), "test/support", file)], protocol: "v2" as const, env });

async function viewMenu(page: Page, role: string): Promise<void> {
  await page.locator("[aria-controls='chat-view-menu']").first().click();
  await page.locator(`[data-role=${role}]`).click();
}

test("completes files, quotes a selection and keeps prompts", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-message-config-", projectPrefix: "acp-message-project-", cleanup: true,
    agents: [agent("echo", "echoAgent.ts", { ECHO_AGENT_DELAY_MS: "1" })],
  });
  try {
    await mkdir(join(ctx.project, "src"));
    await writeFile(join(ctx.project, "src", "main.ts"), "x\n");
    await openChat(page, ctx.server.url, ctx.project, "echo");

    // Just after opening, the box is disabled for a moment and takes no focus.
    await expect(composer(page)).toBeEnabled();
    await composer(page).pressSequentially("look at @sr");
    const files = page.locator("[data-role=file-popup]");
    await expect(files.locator("[role=option]")).toHaveText(["src/"]);
    if (process.env.FILES_SHOT) await page.screenshot({ path: process.env.FILES_SHOT });
    await page.keyboard.press("Enter");
    await expect(files.locator("[role=option]")).toHaveText(["main.ts"]);
    await page.keyboard.press("Tab");
    await expect(composer(page)).toHaveValue("look at @src/main.ts ");
    await expect(files).toHaveCount(0);

    await viewMenu(page, "saved-prompts");
    const prompts = page.locator("[data-role=saved-prompts][role=region]");
    await expect(prompts).toContainText("No prompt is saved yet");
    if (process.env.PROMPTS_SHOT) await page.screenshot({ path: process.env.PROMPTS_SHOT });
    await prompts.locator("[data-role=saved-prompt-name]").fill("Look");
    await prompts.getByRole("button", { name: "Save the message as a prompt" }).click();
    await expect(prompts.locator("[role=option]")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(prompts).toHaveCount(0);

    await send(page, "a quotable thing");
    const answer = page.locator("#app [data-role='row-md']").last();
    await expect(answer).toContainText("a quotable thing");
    await expect(page.locator("[data-role=composer-btn][data-action=send]")).toBeVisible();
    await answer.getByText("a quotable thing").selectText();
    const quote = page.locator("[data-role=quote-selection]");
    await expect(quote).toBeVisible();
    if (process.env.QUOTE_SHOT) await page.screenshot({ path: process.env.QUOTE_SHOT });
    await quote.click();
    await expect(composer(page)).toHaveValue("> a quotable thing\n\n");
    await expect(quote).toBeHidden();

    await viewMenu(page, "saved-prompts");
    await prompts.locator("[role=option]").click();
    await expect(composer(page)).toHaveValue("> a quotable thing\n\nlook at @src/main.ts ");
  } finally { await ctx.dispose(); }
});

test("comments on lines of the changes go into one message", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-comment-config-", projectPrefix: "acp-comment-project-", cleanup: true,
    agents: [agent("v2", "v2Agent.ts", { ACP_V2_AGENT_CHILD: "1" })],
  });
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please show diffs");
    await expect(page.locator("#app [data-role='row-tool']", { hasText: "+1" }).first()).toBeVisible();
    await viewMenu(page, "review-changes");
    const panel = page.locator("[data-role=review-panel]");
    const line = panel.locator(".diff-line[data-op='+']").first();
    await line.click();
    const form = panel.locator("[data-role=review-comment-form]");
    await expect(form.locator("textarea")).toBeFocused();
    await page.keyboard.type("rename this");
    if (process.env.COMMENT_SHOT) await page.screenshot({ path: process.env.COMMENT_SHOT });
    await form.getByRole("button", { name: "Add comment" }).click();
    await expect(panel.locator("[data-role=review-comment]")).toContainText("rename this");

    // Closing the panel keeps the comment.
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await viewMenu(page, "review-changes");
    await expect(panel.locator("[data-role=review-comment]")).toHaveCount(1);
    await panel.locator("[data-role=review-insert]").click();
    await expect(composer(page)).toHaveValue(/^@\S+ line \d+\n```diff\n\+[\s\S]*\n```\nrename this\n$/);
  } finally { await ctx.dispose(); }
});

test("a comment draft follows the selected lines and another file", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-comment-move-config-", projectPrefix: "acp-comment-move-project-", cleanup: true,
    agents: [agent("v2", "v2Agent.ts", { ACP_V2_AGENT_CHILD: "1" })],
  });
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please show diffs");
    await expect(page.locator("#app [data-role='row-tool']", { hasText: "+1" }).first()).toBeVisible();
    await viewMenu(page, "review-changes");
    const panel = page.locator("[data-role=review-panel]");
    const diff = panel.locator(".diff-unified").first();
    const form = panel.locator("[data-role=review-comment-form]");

    await diff.locator(".diff-line[data-op='+']").first().click();
    await expect(form.locator("textarea")).toBeFocused();
    await page.keyboard.type("keep this text");
    await page.keyboard.press("Shift+Tab");
    await expect(diff).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(diff).toBeFocused();
    await expect(form.locator("textarea")).toHaveValue("keep this text");
    await expect(diff.locator(".diff-line[data-selected]")).toHaveCount(1);

    // Escape and Cancel discard; an empty form closes with the arrows.
    await form.locator("textarea").click();
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    await expect(panel).toHaveCount(1);
    await diff.locator(".diff-line[data-op='+']").first().click();
    await expect(form.locator("textarea")).toBeFocused();
    await page.keyboard.type("discard me");
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    await diff.locator(".diff-line[data-op='+']").first().click();
    await expect(form.locator("textarea")).toHaveValue("");
    await page.keyboard.type("cancel me");
    await form.getByRole("button", { name: "Cancel" }).click();
    await expect(form).toHaveCount(0);
    await diff.locator(".diff-line[data-op='+']").first().click();
    await expect(form.locator("textarea")).toHaveValue("");
    await page.keyboard.press("Shift+Tab");
    await expect(diff).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(form).toHaveCount(0);
  } finally { await ctx.dispose(); }
});

test("a comment draft moves to a line of another file", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-comment-file-config-", projectPrefix: "acp-comment-file-project-", cleanup: true,
    agents: [agent("v2", "v2Agent.ts", { ACP_V2_AGENT_CHILD: "1" })],
  });
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please show diffs in two files");
    await expect(page.locator("#app [data-role='row-tool']", { hasText: "+2" }).first()).toBeVisible();
    await viewMenu(page, "review-changes");
    const panel = page.locator("[data-role=review-panel]");
    await expect(panel.locator(".review-file")).toHaveCount(2);
    const files = panel.locator(".review-file");
    const form = panel.locator("[data-role=review-comment-form]");
    await files.nth(0).locator(".diff-line[data-op='+']").first().click();
    await expect(form.locator("textarea")).toBeFocused();
    await page.keyboard.type("carry this over");
    await files.nth(1).locator(".diff-line[data-op='+']").first().click();
    await expect(files.nth(0).locator("[data-role=review-comment-form]")).toHaveCount(0);
    await expect(files.nth(1).locator("[data-role=review-comment-form] textarea")).toHaveValue("carry this over");
    await files.nth(1).locator("[data-role=review-comment-form]").getByRole("button", { name: "Cancel" }).click();
    await files.nth(1).locator(".diff-line[data-op='+']").first().click();
    await expect(form.locator("textarea")).toHaveValue("");
  } finally { await ctx.dispose(); }
});

test("a chat stays unread until it is opened, and the sound follows the switch", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-unread-config-", projectPrefix: "acp-unread-project-", cleanup: true,
    agents: [agent("echo", "echoAgent.ts", { ECHO_AGENT_DELAY_MS: "1" })],
  });
  try {
    await page.addInitScript(() => {
      const played: number[] = [];
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (this: OscillatorNode, when?: number) { played.push(this.frequency.value); start.call(this, when); };
      Object.assign(window, { playedTones: played });
    });
    const tones = (): Promise<number> => page.evaluate(() => (window as unknown as { playedTones: number[] }).playedTones.length);
    await openChat(page, ctx.server.url, ctx.project, "echo");
    await page.evaluate(() => {
      const button = document.querySelector("[data-role='overview-mark-read']")!;
      const offered: boolean[] = [];
      new MutationObserver(() => offered.push(!button.hasAttribute("hidden"))).observe(button, { attributes: true });
      Object.assign(window, { offered });
    });
    await send(page, "hello");
    await expect(page.locator("[data-role=composer-btn][data-action=send]")).toBeVisible();
    const card = page.locator("#running-region [data-role='running-card']").first();
    // The rail shows it as a bold title.
    const unread = card.locator("[data-role='card-status'] > [data-role='unread-dot']:not([hidden])");
    // The messages of the open chat were read as they came: the button did not blink.
    expect(await page.evaluate(() => (window as unknown as { offered: boolean[] }).offered.includes(true))).toBe(false);
    await card.hover();
    await card.locator("button[aria-haspopup='true']").first().click();
    await page.getByRole("menuitem", { name: "Mark as unread" }).click();
    await expect(unread).toHaveCount(1);
    await composer(page).fill("typing is no opening");
    await expect(unread).toHaveCount(1);
    await card.click();
    await expect(unread).toHaveCount(0);

    const markAll = page.getByRole("button", { name: "Mark all read" });
    await expect(markAll).toBeHidden();
    await card.hover();
    await card.locator("button[aria-haspopup='true']").first().click();
    await page.getByRole("menuitem", { name: "Mark as unread" }).click();
    await expect(unread).toHaveCount(1);
    await markAll.focus();
    await page.keyboard.press("Enter");
    await expect(unread).toHaveCount(0);
    await expect(markAll).toBeHidden();
    await expect(card.locator(".card-main")).toBeFocused();

    await clickHeaderMenu(page, "Settings");
    const sound = page.locator("#notifications-sound");
    await expect(sound).not.toBeChecked();
    await sound.check();
    await expect.poll(tones).toBe(2);
    await sound.scrollIntoViewIfNeeded();
    if (process.env.SOUND_SHOT) await page.screenshot({ path: process.env.SOUND_SHOT });
    await page.keyboard.press("Escape");
    await page.evaluate(() => { document.hasFocus = () => false; });
    await send(page, "again");
    await expect.poll(tones).toBe(4);
    await clickHeaderMenu(page, "Settings");
    await sound.uncheck();
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.notificationSound"))).toBeNull();
  } finally { await ctx.dispose(); }
});
