// Website demo video: the extension inside real VS Code (pinned
// VSCODE_VERSION, downloaded by @vscode/test-electron) at 1920x1080, recorded
// once in Default Dark Modern and once in Default Light Modern. The current build is packaged as a VSIX and installed
// into a throwaway profile; the paced scripted demo agent drives every state.
// Playwright records the screencast to WebM; captions, pointer and end card
// are drawn by the video helper.
// Run: npm run videos:vscode (needs `npm run build:vscode`).
import { expect, type Frame, type Page } from "@playwright/test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "../../test/browser/webapp/support/serverHarness";
import { syncMarketplace } from "../screenshots/marketplace.mjs";
import { FIRST_PROMPT, PROJECT_NAME, SECOND_PROMPT, writeDemoProject } from "../screenshots/shared";
import { downloadVsCode, frameByTitle, installVsix, launchWorkbench, packageVsix, writeUserSettings } from "../screenshots/vscodeHarness";
import { installScrubber } from "./scrubber";
import { startVideo, type Video } from "./video";

const DEMO_PACE_MS = "460";
const SIDEBAR_WIDTH = 760;

let vscodeExecutable = "";
let vsix = "";
let buildDir = "";

test.beforeAll(async () => {
  test.setTimeout(600_000);
  vscodeExecutable = await downloadVsCode();
  buildDir = await mkdtemp(join(tmpdir(), "schaltpult-vsix-"));
  vsix = packageVsix(buildDir);
});

test.afterAll(async () => {
  if (buildDir) await rm(buildDir, { recursive: true, force: true });
  const missing = await syncMarketplace();
  if (missing.length > 0) console.log(`[marketplace] missing generated assets: ${missing.join(", ")}`);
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

async function scrollToLatest(chat: Frame): Promise<void> {
  await chat.locator("[data-role='timeline']").first().evaluate(async el => {
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    await new Promise(resolve => setTimeout(resolve, 350));
  });
}

async function scrollRowToTop(chat: Frame, rowSelector: string): Promise<void> {
  await chat.locator(rowSelector).first().evaluate(async row => {
    const scroller = row.closest("[data-role='timeline']") as HTMLElement | null;
    if (scroller === null) return;
    const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTo({ top: Math.max(0, top - 8), behavior: "smooth" });
    await new Promise(resolve => setTimeout(resolve, 450));
  });
}

for (const scheme of ["dark", "light"] as const) test(`vscode video (${scheme})`, async () => {
  test.setTimeout(600_000);
  const root = await realpath(await mkdtemp(join(tmpdir(), "schaltpult-vscode-")));
  const project = join(root, PROJECT_NAME);
  const userDataDir = join(root, "profile");
  const extensionsDir = join(root, "extensions");
  await writeDemoProject(project);
  await writeUserSettings(userDataDir, scheme, { DEMO_PACE_MS });
  installVsix(vscodeExecutable, vsix, extensionsDir, userDataDir);
  const { app, page } = await launchWorkbench(vscodeExecutable, { userDataDir, extensionsDir, folder: project });
  try {
    // The edited file open in the editor before the recording starts.
    await page.keyboard.press("Control+P");
    await page.locator(".quick-input-widget input").fill("client.ts");
    await expect(page.locator(".quick-input-list .monaco-list-row").first()).toContainText("client.ts");
    await page.keyboard.press("Enter");
    await expect(page.locator(".editor-instance .monaco-editor")).toBeVisible();

    await scrubFrames(page, root);
    const video = await startVideo(page, "vscode", scheme);
    let stopped = false;
    try {
      // 1 — Activity Bar opens the Schaltpult views; make room for the chat.
      await video.caption("Schaltpult lives in the VS Code Activity Bar.", { side: "right" });
      await video.pause(650);
      await video.click(page.locator('.activitybar [aria-label^="Schaltpult"]').first());
      await expect(page.locator(".part.sidebar .pane-header", { hasText: "Chat" })).toBeVisible();
      await widenSidebar(page, video, SIDEBAR_WIDTH);
      await layoutPanes(page, video, [170, 330]);
      const chat = await frameByTitle(page, "Schaltpult Chat");
      await scrubFrames(page, root);
      await video.pause(300);

      // 2 — Start conversation and first-run consent.
      await video.caption("Before an agent runs, you see the exact command and approve it.", { side: "right" });
      await video.click(chat.locator("button.btn-primary", { hasText: "Start conversation" }));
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
      await scrollRowToTop(chat, ".row.user");
      await video.pause(850);

      // 4 — Review diff opens the native diff editor.
      await video.caption("Review edits in the native VS Code diff editor.", { side: "right" });
      await video.click(chat.locator(".tool-run-summary").first());
      const edit = chat.locator(".row.tool[data-tool-call-id='demo-edit']");
      await expect(edit.locator(".tool-toggle")).toBeVisible();
      await video.click(edit.locator(".tool-toggle"));
      const review = edit.getByRole("button", { name: "Review diff" });
      await expect(review).toBeVisible();
      await scrollRowToTop(chat, ".row.tool[data-tool-call-id='demo-edit']");
      await video.pause(350);
      await video.click(review);
      await expect(page.locator(".monaco-diff-editor").first()).toBeVisible();
      await video.pause(1500);

      // 5 — Permission request; answer inline.
      await video.caption("Agents ask before acting; Running agents flags chats that need input.", { side: "right" });
      await video.click(composer);
      await composer.pressSequentially(SECOND_PROMPT, { delay: 28 });
      await video.pause(180);
      await composer.press("Enter");
      await expect(chat.locator(".permission-card").first()).toBeVisible({ timeout: 30_000 });
      await scrubFrames(page, root);
      await scrollToLatest(chat);
      await video.pause(1300);
      await video.click(chat.locator(".permission-card button").first());
      await expect(chat.getByText("Updating the test now.", { exact: false })).toBeVisible();
      await video.pause(800);

      // 6 — Switch the chat from the sidebar into an editor tab via the Chat pane title action.
      await video.caption("Switch the chat from the sidebar into an editor tab.", { side: "left" });
      await video.click(page.locator('.part.sidebar a.action-label[aria-label="Schaltpult: Open Chat in Editor"]'));
      await expect(page.locator(".part.editor .tab", { hasText: "Schaltpult Chat" })).toBeVisible();
      await expect(page.locator(".part.sidebar .pane-header", { hasText: /^\s*Chat/ })).toHaveCount(0);
      await widenSidebar(page, video, 420);
      const tab = await frameByTitle(page, "Schaltpult Chat");
      await scrubFrames(page, root);
      await expect(tab.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 20_000 });
      await scrollToLatest(tab);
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
      await scrollToLatest(tab);
      await video.pause(900);

      // 7 — Switch the chat back to the sidebar via the editor tab title action.
      await video.caption("Switch the chat back to the sidebar — the same conversation follows.", { side: "right" });
      await video.click(page.locator('.part.editor a.action-label[aria-label="Schaltpult: Move Chat to Sidebar"]'));
      await expect(page.locator(".part.editor .tab", { hasText: "Schaltpult Chat" })).toHaveCount(0);
      await expect(page.locator(".part.sidebar .pane-header", { hasText: /^\s*Chat/ })).toBeVisible();
      await widenSidebar(page, video, SIDEBAR_WIDTH);
      const back = await frameByTitle(page, "Schaltpult Chat");
      await scrubFrames(page, root);
      await expect(back.getByText("All 42 tests pass", { exact: false })).toBeVisible({ timeout: 20_000 });
      await scrollToLatest(back);
      await video.pause(700);

      await video.endCard({
        title: "Schaltpult",
        tagline: "AI coding agents as chat, in VS Code or your browser.",
      }, 3200);
      const result = await video.stop();
      stopped = true;
      console.log(`[videos] vscode/${scheme}: ${result.path} (${Math.round(result.bytes / 1024)} KiB)`);
    } finally {
      if (!stopped) await video.stop().catch(() => {});
    }
  } finally {
    await app.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
