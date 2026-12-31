// Website demo video: the extension inside real VS Code (pinned
// VSCODE_VERSION, downloaded by @vscode/test-electron) at 1920x1080, recorded
// once in Default Dark Modern and once in Default Light Modern. The current build is packaged as a VSIX and installed
// into a throwaway profile; the paced scripted demo agent drives every state.
// Playwright records the screencast to WebM; captions, pointer and end card
// are drawn by the video helper.
// Run: npm run videos:vscode (needs `npm run build:vscode`).
import { expect, type Page } from "@playwright/test";
import { COMMAND_COPY, SHARED_TERMS } from "../../src/presentation/commandCopy.js";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "../../test/browser/webapp/support/serverHarness";
import { FIRST_PROMPT, PROJECT_NAME, SECOND_PROMPT, scrollRowToTop, scrollToLatest, writeDemoProject } from "../screenshots/shared";
import { frameByTitle, installVsix, launchWorkbench, openVsCodeFixture, paneHeader, writeUserSettings, type VsCodeFixture } from "../screenshots/vscodeHarness";
import { vscodeCommand } from "../lib/vscodeCommands.mjs";
import { installScrubber } from "./scrubber";
import { withVideo, type Video } from "./video";

const START_CHAT = COMMAND_COPY["chat.new"].start;
const DEMO_PACE_MS = "460";
const SIDEBAR_WIDTH = 760;
const OPEN_IN_EDITOR = vscodeCommand("schaltpult.openChatInEditor").title;
const MOVE_TO_SIDEBAR = vscodeCommand("schaltpult.moveChatToSidebar").title;

let fixture: VsCodeFixture;

test.beforeAll(async () => {
  test.setTimeout(600_000);
  fixture = await openVsCodeFixture({ syncMarketplaceOnDispose: true });
});

test.afterAll(async () => {
  await fixture.dispose();
});

/** Keep generated paths cosmetic in the workbench and every chat webview. */
async function scrubFrames(page: Page, root: string): Promise<void> {
  await installScrubber(page, root).catch(() => {});
  for (const frame of page.frames()) {
    if (frame.url().includes("fake.html")) await installScrubber(frame, root).catch(() => {});
  }
}

/** Drag the primary side bar's sash so the chat has room. */
async function widenSidebar(page: Page, video: Video, width: number): Promise<void> {
  const box = await page.locator(".part.sidebar").boundingBox();
  if (!box) throw new Error("no side bar");
  const edge = box.x + box.width;
  await video.drag({ x: edge, y: 600 }, { x: box.x + width, y: 600 });
  // Leave the sash through the side bar: a webview swallows the mouse-out and keeps it highlighted.
  await page.mouse.move(box.x + width / 2, 800, { steps: 4 });
  await page.waitForTimeout(400);
}

/** Give the Chat pane most of the side bar: drag the pane sashes up. */
async function layoutPanes(page: Page, video: Video, targets: readonly number[]): Promise<void> {
  for (let index = 0; index < targets.length; index++) {
    const sashes = await page.locator(".part.sidebar .monaco-pane-view .monaco-sash.horizontal").evaluateAll(els =>
      els.map(el => el.getBoundingClientRect()).filter(r => r.width > 0).map(r => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })).sort((a, b) => a.y - b.y));
    const sash = sashes[index];
    if (!sash) throw new Error(`no pane sash ${index}`);
    await video.drag({ x: sash.x, y: sash.y }, { x: sash.x, y: targets[index] });
  }
  await page.waitForTimeout(200);
}

for (const scheme of ["dark", "light"] as const) test(`vscode video (${scheme})`, async () => {
  test.setTimeout(600_000);
  const root = await realpath(await mkdtemp(join(tmpdir(), "schaltpult-vscode-")));
  const project = join(root, PROJECT_NAME);
  const userDataDir = join(root, "profile");
  const extensionsDir = join(root, "extensions");
  await writeDemoProject(project);
  await writeUserSettings(userDataDir, scheme, { DEMO_PACE_MS });
  installVsix(fixture.executable, fixture.vsix, extensionsDir, userDataDir);
  const { app, page } = await launchWorkbench(fixture.executable, { userDataDir, extensionsDir, folder: project });
  try {
    // The edited file open in the editor before the recording starts.
    await page.keyboard.press("Control+P");
    await page.locator(".quick-input-widget input").fill("client.ts");
    await expect(page.locator(".quick-input-list .monaco-list-row").first()).toContainText("client.ts", { timeout: 15_000 });
    await page.keyboard.press("Enter");
    await expect(page.locator(".editor-instance .monaco-editor")).toBeVisible();

    await scrubFrames(page, root);
    const { clip: result } = await withVideo(page, "vscode", scheme, async video => {
      // 1 — Activity Bar opens the Schaltpult views; make room for the chat.
      await video.caption("Schaltpult lives in the VS Code Activity Bar.", { side: "right" });
      await video.pause(650);
      await video.click(page.locator('.activitybar [aria-label^="Schaltpult"]').first());
      await expect(paneHeader(page, SHARED_TERMS.panels.chat)).toBeVisible();
      await widenSidebar(page, video, SIDEBAR_WIDTH);
      await layoutPanes(page, video, [170, 330]);
      const chat = await frameByTitle(page, "Schaltpult Chat");
      await scrubFrames(page, root);
      await video.pause(300);

      // 2 — Start chat and first-run consent.
      await video.caption("Before an agent runs, you see the exact command and approve it.", { side: "right" });
      await video.click(chat.locator("button.btn-primary", { hasText: START_CHAT }));
      const accept = chat.locator("button.btn-primary", { hasText: "Accept" });
      await expect(accept).toBeVisible();
      await scrubFrames(page, root);
      await video.pause(1300);
      await video.click(accept);
      const composer = chat.locator("textarea").first();
      await expect(composer).toBeEditable();
      await video.pause(450);

      // 3 — One full turn streams next to the code.
      await video.caption("A full agent turn streams next to your code.", { side: "right" });
      await video.click(composer);
      await composer.pressSequentially(FIRST_PROMPT, { delay: 26 });
      await video.pause(180);
      await composer.press("Enter");
      await expect(chat.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 30_000 });
      await scrubFrames(page, root);
      await scrollRowToTop(chat, ".row.user", { smooth: true });
      await video.pause(850);

      // 4 — Review diff opens the native diff editor.
      await video.caption("Review edits in the native VS Code diff editor.", { side: "right" });
      await video.click(chat.locator(".tool-run-summary").first());
      const edit = chat.locator(".row.tool[data-tool-call-id='demo-edit']");
      await expect(edit.locator(".tool-toggle")).toBeVisible();
      await video.click(edit.locator(".tool-toggle"));
      const review = edit.getByRole("button", { name: "Review diff" });
      await expect(review).toBeVisible();
      await scrollRowToTop(chat, ".row.tool[data-tool-call-id='demo-edit']", { smooth: true });
      await video.pause(350);
      await video.click(review);
      await expect(page.locator(".monaco-diff-editor").first()).toBeVisible();
      await video.pause(1500);

      // 5 — Permission request; answer inline.
      await video.caption(`Agents ask before acting; ${SHARED_TERMS.panels.chats} flags any chat that needs input.`, { side: "right" });
      await video.click(composer);
      await composer.pressSequentially(SECOND_PROMPT, { delay: 28 });
      await video.pause(180);
      await composer.press("Enter");
      await expect(chat.locator(".permission-card").first()).toBeVisible({ timeout: 30_000 });
      await scrubFrames(page, root);
      await scrollToLatest(chat, { smooth: true });
      await video.pause(1300);
      await video.click(chat.locator(".permission-card button").first());
      await expect(chat.getByText("Updating the test now.", { exact: false })).toBeVisible();
      await video.pause(800);

      // 6 — Switch the chat from the sidebar into an editor tab via the Chat pane title action.
      await video.caption("Switch the chat from the sidebar into an editor tab.", { side: "left" });
      await video.click(page.locator(`.part.sidebar a.action-label[aria-label=${JSON.stringify(OPEN_IN_EDITOR)}]`));
      await expect(page.locator(".part.editor .tab", { hasText: "Schaltpult Chat" })).toBeVisible();
      await expect(paneHeader(page, SHARED_TERMS.panels.chat)).toHaveCount(0);
      await widenSidebar(page, video, 420);
      const tab = await frameByTitle(page, "Schaltpult Chat");
      await scrubFrames(page, root);
      await expect(tab.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 20_000 });
      await scrollToLatest(tab, { smooth: true });
      await video.pause(700);

      // Another turn in the editor tab.
      await video.caption("Keep chatting in the editor tab — send another prompt.", { side: "right" });
      const editorComposer = tab.locator("textarea").first();
      await video.click(editorComposer);
      await editorComposer.pressSequentially("Run the tests again", { delay: 26 });
      await video.pause(180);
      await editorComposer.press("Enter");
      await expect(tab.getByText("All 42 tests pass", { exact: false })).toBeVisible({ timeout: 20_000 });
      await scrubFrames(page, root);
      await scrollToLatest(tab, { smooth: true });
      await video.pause(900);

      // 7 — Switch the chat back to the sidebar via the editor tab title action.
      await video.caption("Switch the chat back to the sidebar — the same conversation follows.", { side: "right" });
      await video.click(page.locator(`.part.editor a.action-label[aria-label=${JSON.stringify(MOVE_TO_SIDEBAR)}]`));
      await expect(page.locator(".part.editor .tab", { hasText: "Schaltpult Chat" })).toHaveCount(0);
      await expect(paneHeader(page, SHARED_TERMS.panels.chat)).toBeVisible();
      await widenSidebar(page, video, SIDEBAR_WIDTH);
      const back = await frameByTitle(page, "Schaltpult Chat");
      await scrubFrames(page, root);
      await expect(back.getByText("All 42 tests pass", { exact: false })).toBeVisible({ timeout: 20_000 });
      await scrollToLatest(back, { smooth: true });
      await video.pause(700);

      await video.endCard({
        title: "Schaltpult",
        tagline: "AI coding agents as chat, in VS Code or your browser.",
      }, 3200);
    });
    console.log(`[videos] vscode/${scheme}: ${result.path} (${Math.round(result.bytes / 1024)} KiB)`);
  } finally {
    await app.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
