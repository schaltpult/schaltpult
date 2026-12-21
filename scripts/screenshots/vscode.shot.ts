// Website gallery: the extension inside real VS Code (pinned VSCODE_VERSION, downloaded by
// @vscode/test-electron) at 1920x1080, Default Dark Modern / Light Modern.
// The current build is packaged as a VSIX and installed into a throwaway
// profile; the scripted demo agent drives every state.
// Run: npm run screenshots:vscode (needs `npm run build:vscode`).
import { expect, type Frame, type Locator, type Page } from "@playwright/test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "../../test/browser/webapp/support/serverHarness";
import { syncMarketplace } from "./marketplace.mjs";
import { FIRST_PROMPT, PROJECT_NAME, SECOND_PROMPT, saveShot, scrubText, writeDemoProject, writeManifest, type Scheme, type Shot } from "./shared";
import { downloadVsCode, frameByTitle, installVsix, launchWorkbench, layoutPanes, packageVsix, runCommand, widenSidebar, writeUserSettings } from "./vscodeHarness";

// Gallery order; the ids number the capture files, not the position.
const SHOTS: readonly Shot[] = [
  { id: "01-chat", title: "Chat in the sidebar", caption: "A full agent turn (plan, tool calls, answer) next to your code.", focus: ["chat:.row.plan", "chat:.row.tool >> nth=-1"] },
  { id: "07-editor-split", title: "Chat beside your code", caption: "The chat tab splits and moves like any other editor; the sidebar keeps your agents and running chats." },
  { id: "06-editor-tab", title: "Chat in an editor tab", caption: "Open Chat in Editor moves the chat out of the sidebar and into a full-width tab.", focus: ["chat:[data-role='timeline']"] },
  { id: "02-consent", title: "First-run consent", caption: "Before an agent runs for the first time, Schaltpult shows the exact command and asks.", focus: ["chat:.consent"] },
  { id: "03-diff", title: "Review diff", caption: "Edits show inline; Review diff opens them in the native VS Code diff editor.", focus: ["page:.monaco-diff-editor"] },
  { id: "04-permission", title: "Permission request", caption: "Tool permissions are answered inline; Running Agents flags chats that need input.", focus: ["chat:.permission-card"] },
  { id: "05-commands", title: "Commands", caption: "Every Schaltpult action is in the Command Palette.", focus: ["page:.quick-input-widget"] },
];

const SIDEBAR_WIDTH = 760;

let vscodeExecutable = "";
let vsix = "";
let buildDir = "";

test.beforeAll(async () => {
  test.setTimeout(600_000);
  await writeManifest("vscode", SHOTS);
  vscodeExecutable = await downloadVsCode();
  buildDir = await mkdtemp(join(tmpdir(), "schaltpult-vsix-"));
  vsix = packageVsix(buildDir);
});

test.afterAll(async () => {
  if (buildDir) await rm(buildDir, { recursive: true, force: true });
  const missing = await syncMarketplace();
  if (missing.length > 0) console.log(`[marketplace] missing generated assets: ${missing.join(", ")}`);
});

/** Fold a side bar pane (the Agents tree) so the chat gets the height. */
async function collapsePane(page: Page, title: RegExp): Promise<void> {
  const header = page.locator(".part.sidebar .pane-header").filter({ hasText: title }).first();
  if ((await header.getAttribute("aria-expanded")) === "true") await header.click();
}

/** Wait out the transient "message was accepted" banner so it cannot sit over the composer footer. */
async function waitForQuietMessages(chat: Frame): Promise<void> {
  await expect(chat.locator(".mbar-quiet:visible").first()).toBeVisible({ timeout: 20_000 });
}

/** Scroll the transcript to its newest row (what a user looking at the live turn sees). */
async function scrollToLatest(chat: Frame): Promise<void> {
  await chat.locator("[data-role='timeline']").first().evaluate(el => { el.scrollTop = el.scrollHeight; });
}

/** Focus selectors: `page:` resolves in the workbench, `chat:` in the Schaltpult Chat webview. */
async function focusLocators(page: Page, id: string): Promise<Locator[]> {
  const selectors = SHOTS.find(shot => shot.id === id)?.focus ?? [];
  const chat = selectors.some(selector => selector.startsWith("chat:")) ? await frameByTitle(page, "Schaltpult Chat") : null;
  return selectors.map(selector => selector.startsWith("chat:") ? chat!.locator(selector.slice(5)) : page.locator(selector.replace(/^page:/, "")));
}

async function capture(page: Page, scheme: Scheme, id: string, root: string): Promise<void> {
  await page.mouse.move(1700, 950);
  await scrubText(page, root);
  for (const frame of page.frames()) {
    if (frame.url().includes("fake.html")) await scrubText(frame, root).catch(() => {});
  }
  await page.waitForTimeout(300);
  await saveShot(page, "vscode", scheme, id, "screenshots", await focusLocators(page, id));
}

/** Put a transcript row at the top of the chat's scroller. */
async function scrollRowToTop(chat: Frame, rowSelector: string): Promise<void> {
  await chat.locator(rowSelector).first().evaluate(row => {
    const scroller = row.closest("[data-role='timeline']") as HTMLElement;
    const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTop = Math.max(0, top - 8);
  });
}

for (const scheme of ["dark", "light"] as const) {
  test(`vscode screenshots ${scheme}`, async () => {
    test.setTimeout(300_000);
    const root = await realpath(await mkdtemp(join(tmpdir(), "schaltpult-vscode-")));
    const project = join(root, PROJECT_NAME);
    const userDataDir = join(root, "profile");
    const extensionsDir = join(root, "extensions");
    await writeDemoProject(project);
    await writeUserSettings(userDataDir, scheme);
    installVsix(vscodeExecutable, vsix, extensionsDir, userDataDir);
    const { app, page } = await launchWorkbench(vscodeExecutable, { userDataDir, extensionsDir, folder: project });
    try {
      // The edited file open in the editor, the Schaltpult container in a wide side bar.
      await page.keyboard.press("Control+P");
      await page.locator(".quick-input-widget input").fill("client.ts");
      await expect(page.locator(".quick-input-list .monaco-list-row").first()).toContainText("client.ts");
      await page.keyboard.press("Enter");
      await expect(page.locator(".editor-instance .monaco-editor")).toBeVisible();
      await page.locator('.activitybar [aria-label^="Schaltpult"]').first().click();
      await expect(page.locator(".part.sidebar .pane-header", { hasText: "Chat" })).toBeVisible();
      await widenSidebar(page, SIDEBAR_WIDTH);
      await layoutPanes(page, [170, 330]);

      const chat = await frameByTitle(page, "Schaltpult Chat");
      await chat.locator("button.btn-primary", { hasText: "Start conversation" }).click();
      const accept = chat.locator("button.btn-primary", { hasText: "Accept" });
      await expect(accept).toBeVisible();
      await capture(page, scheme, "02-consent", root);

      await accept.click();
      const composer = chat.locator("textarea").first();
      await expect(composer).toBeEditable();
      await composer.fill(FIRST_PROMPT);
      await composer.press("Enter");
      await expect(chat.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 30_000 });
      await collapsePane(page, /^\s*Agents/);
      await page.waitForTimeout(500);
      await layoutPanes(page, [97, 275]); // room for the needs-input card in Running Agents
      await waitForQuietMessages(chat);
      await scrollRowToTop(chat, ".row.user");
      await capture(page, scheme, "01-chat", root);

      // Finished tool calls fold into one summary row; expand it to reach the edit.
      await chat.locator(".tool-run-summary").first().click();
      const edit = chat.locator(".row.tool[data-tool-call-id='demo-edit']");
      await edit.locator(".tool-toggle").click();
      const review = edit.getByRole("button", { name: "Review diff" });
      await expect(review).toBeVisible();
      await scrollRowToTop(chat, ".row.tool[data-tool-call-id='demo-edit']");
      // The native diff editor opens beside the chat.
      await review.click();
      await expect(page.locator(".monaco-diff-editor").first()).toBeVisible();
      await page.waitForTimeout(800);
      await capture(page, scheme, "03-diff", root);

      await composer.fill(SECOND_PROMPT);
      await composer.press("Enter");
      await expect(chat.locator(".permission-card").first()).toBeVisible({ timeout: 30_000 });
      await scrollToLatest(chat);
      await capture(page, scheme, "04-permission", root);

      await page.keyboard.press("F1");
      await page.locator(".quick-input-widget input").fill(">Schaltpult: ");
      await expect(page.locator(".quick-input-list .monaco-list-row").first()).toContainText("Schaltpult");
      await capture(page, scheme, "05-commands", root);

      // The same conversation, moved from the side bar into an editor tab. The palette is
      // still open, so the command runs from it.
      await page.locator(".quick-input-widget input").fill(">Schaltpult: Open Chat in Editor");
      await expect(page.locator(".quick-input-list .monaco-list-row").first()).toContainText("Open Chat in Editor");
      await page.keyboard.press("Enter");
      await expect(page.locator(".part.editor .tab", { hasText: "Schaltpult Chat" })).toBeVisible();
      await expect(page.locator(".part.sidebar .pane-header", { hasText: /^\s*Chat/ })).toHaveCount(0);
      await widenSidebar(page, 420);
      const tab = await frameByTitle(page, "Schaltpult Chat");
      await expect(tab.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 20_000 });
      // The pending request moved along and is answered in the tab.
      await tab.locator(".permission-card button").first().click();
      await expect(tab.getByText("Updating the test now.", { exact: false })).toBeVisible();
      await waitForQuietMessages(tab);
      await scrollToLatest(tab);
      await capture(page, scheme, "06-editor-tab", root);

      // Beside the code: the tab moves to its own editor group.
      await runCommand(page, "View: Move Editor into Right Group");
      await expect(page.locator(".part.editor .editor-group-container")).toHaveCount(2);
      await page.locator(".part.editor .tab", { hasText: "client.ts" }).first().click();
      const split = await frameByTitle(page, "Schaltpult Chat");
      await expect(split.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 20_000 });
      await waitForQuietMessages(split);
      await scrollToLatest(split);
      await capture(page, scheme, "07-editor-split", root);

      // And back: the side bar shows the same conversation again.
      await runCommand(page, "Schaltpult: Move Chat to Sidebar");
      await expect(page.locator(".part.editor .tab", { hasText: "Schaltpult Chat" })).toHaveCount(0);
      await expect(page.locator(".part.sidebar .pane-header", { hasText: /^\s*Chat/ })).toBeVisible();
      const back = await frameByTitle(page, "Schaltpult Chat");
      await expect(back.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 20_000 });
    } finally {
      await app.close().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
}
