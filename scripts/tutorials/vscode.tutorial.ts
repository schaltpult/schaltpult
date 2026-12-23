// Website tutorial: the extension inside real VS Code (pinned VSCODE_VERSION,
// downloaded by @vscode/test-electron) at 1920x1080, Default Dark Modern /
// Light Modern. The current build is packaged as a VSIX and installed into a
// throwaway profile; the scripted demo agent drives every state.
// Run: npm run tutorials:vscode (needs `npm run build:vscode`).
import { expect, type Frame, type Locator, type Page } from "@playwright/test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "../../test/browser/webapp/support/serverHarness";
import { FIRST_PROMPT, PROJECT_NAME, SECOND_PROMPT, saveShot, scrubText, writeDemoProject, type Scheme } from "../screenshots/shared";
import {
  downloadVsCode, frameByTitle, installVsix, layoutPanes, launchWorkbench, packageVsix, runCommand, widenSidebar, writeUserSettings,
} from "../screenshots/vscodeHarness";
import { TUTORIALS } from "./content.mjs";

const STEP_IDS = TUTORIALS.vscode.steps.map((step: { id: string }) => step.id);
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

test.afterAll(async () => { if (buildDir) await rm(buildDir, { recursive: true, force: true }); });

/** Fold a side bar pane (the Agents tree) so the chat gets the height. */
async function collapsePane(page: Page, title: RegExp): Promise<void> {
  const header = page.locator(".part.sidebar .pane-header").filter({ hasText: title }).first();
  if ((await header.getAttribute("aria-expanded")) === "true") await header.click();
}

/** Expand a folded side bar pane. */
async function expandPane(page: Page, title: RegExp): Promise<void> {
  const header = page.locator(".part.sidebar .pane-header").filter({ hasText: title }).first();
  if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
}

/** Wait out the transient "message was accepted" banner so it cannot sit over the composer footer. */
async function waitForQuietMessages(chat: Frame): Promise<void> {
  await expect(chat.locator(".mbar-quiet:visible").first()).toBeVisible({ timeout: 20_000 });
}

async function scrollToLatest(chat: Frame): Promise<void> {
  await chat.locator("[data-role='timeline']").first().evaluate(el => { el.scrollTop = el.scrollHeight; });
}

/** Put a transcript row at the top of the chat's scroller. */
async function scrollRowToTop(chat: Frame, rowSelector: string): Promise<void> {
  await chat.locator(rowSelector).first().evaluate(row => {
    const scroller = row.closest("[data-role='timeline']") as HTMLElement;
    const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTop = Math.max(0, top - 8);
  });
}

async function capture(page: Page, scheme: Scheme, id: string, root: string, captured: string[], focus: readonly Locator[] = []): Promise<void> {
  await page.mouse.move(1700, 950);
  await scrubText(page, root);
  for (const frame of page.frames()) {
    if (frame.url().includes("fake.html")) await scrubText(frame, root).catch(() => {});
  }
  await page.waitForTimeout(300);
  await saveShot(page, "vscode", scheme, id, "tutorials", focus);
  captured.push(id);
}

for (const scheme of ["dark", "light"] as const) {
  test(`vscode tutorial ${scheme}`, async () => {
    test.setTimeout(420_000);
    const root = await realpath(await mkdtemp(join(tmpdir(), "schaltpult-vscode-")));
    const project = join(root, PROJECT_NAME);
    const userDataDir = join(root, "profile");
    const extensionsDir = join(root, "extensions");
    await writeDemoProject(project);
    await writeUserSettings(userDataDir, scheme, { DEMO_HISTORY: "1", DEMO_CAPABILITIES: "1" });
    installVsix(vscodeExecutable, vsix, extensionsDir, userDataDir);
    const { app, page } = await launchWorkbench(vscodeExecutable, { userDataDir, extensionsDir, folder: project });
    const captured: string[] = [];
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

      // 1 — The Activity Bar views and the empty Chat view.
      const chat = await frameByTitle(page, "Schaltpult Chat");
      const start = chat.locator("button.btn-primary", { hasText: "Start conversation" });
      await expect(start).toBeVisible();
      await capture(page, scheme, "01-activity-bar", root, captured);

      // 2 — Start conversation and first-run consent.
      await start.click();
      const accept = chat.locator("button.btn-primary", { hasText: "Accept" });
      await expect(accept).toBeVisible();
      await capture(page, scheme, "02-consent", root, captured, [chat.locator(".consent")]);
      await accept.click();
      const composer = chat.locator("textarea").first();
      await expect(composer).toBeEditable();

      // 3 — One full turn streams next to the code.
      await composer.fill(FIRST_PROMPT);
      await composer.press("Enter");
      await expect(chat.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 30_000 });
      await collapsePane(page, /^\s*Agents/);
      await page.waitForTimeout(500);
      await layoutPanes(page, [97, 275]);
      await waitForQuietMessages(chat);
      await scrollRowToTop(chat, ".row.user");
      await capture(page, scheme, "03-chat", root, captured, [chat.locator(".row.plan"), chat.locator(".row.tool >> nth=-1")]);

      // 4 — Review diff opens the native diff editor.
      // Finished tool calls fold into one summary row; expand it to reach the edit.
      await chat.locator(".tool-run-summary").first().click();
      const edit = chat.locator(".row.tool[data-tool-call-id='demo-edit']");
      await edit.locator(".tool-toggle").click();
      const review = edit.getByRole("button", { name: "Review diff" });
      await expect(review).toBeVisible();
      await scrollRowToTop(chat, ".row.tool[data-tool-call-id='demo-edit']");
      await review.click();
      await expect(page.locator(".monaco-diff-editor").first()).toBeVisible();
      await page.waitForTimeout(800);
      await capture(page, scheme, "04-diff", root, captured, [page.locator(".monaco-diff-editor")]);

      // 5 — Permission request inline; answer it.
      await composer.fill(SECOND_PROMPT);
      await composer.press("Enter");
      await expect(chat.locator(".permission-card").first()).toBeVisible({ timeout: 30_000 });
      await scrollToLatest(chat);
      await capture(page, scheme, "05-permission", root, captured, [chat.locator(".permission-card")]);
      await chat.locator(".permission-card button").first().click();
      await expect(chat.locator(".permission-card.frozen[data-outcome='allowed']")).toBeVisible({ timeout: 15_000 });

      // 6 — Every action in the Command Palette.
      await page.keyboard.press("F1");
      await page.locator(".quick-input-widget input").fill(">Schaltpult: ");
      await expect(page.locator(".quick-input-list .monaco-list-row").first()).toContainText("Schaltpult");
      await capture(page, scheme, "06-commands", root, captured, [page.locator(".quick-input-widget")]);

      // 7 — Schaltpult: Settings, filtered to the busy-send setting.
      await page.locator(".quick-input-widget input").fill(">Schaltpult: Settings");
      const settingsCommand = page.locator(".quick-input-list .monaco-list-row").filter({ hasText: /^Schaltpult: Settings$/ }).first();
      await expect(settingsCommand).toBeVisible();
      await settingsCommand.click();
      const settingsDialog = page.getByRole("dialog", { name: "Settings" });
      await expect(settingsDialog).toBeVisible({ timeout: 20_000 });
      await page.keyboard.press("Control+A");
      await page.keyboard.type("@id:schaltpult.busySendMode");
      const busySetting = settingsDialog.getByRole("treeitem", { name: /Busy Send Mode/i }).first();
      await expect(busySetting).toBeVisible({ timeout: 15_000 });
      await capture(page, scheme, "07-settings", root, captured, [settingsDialog]);
      await page.keyboard.press("Escape");
      await expect(settingsDialog).toBeHidden();
      await page.waitForTimeout(400);

      // 8 — Open Chat in Editor moves the same conversation into an editor tab.
      await runCommand(page, "Schaltpult: Open Chat in Editor");
      await expect(page.locator(".part.editor .tab", { hasText: "Schaltpult Chat" })).toBeVisible();
      await expect(page.locator(".part.sidebar .pane-header", { hasText: /^\s*Chat/ })).toHaveCount(0);
      await widenSidebar(page, 420);
      const tab = await frameByTitle(page, "Schaltpult Chat");
      await expect(tab.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 20_000 });
      await waitForQuietMessages(tab);
      await scrollToLatest(tab);
      await capture(page, scheme, "08-editor-tab", root, captured);

      // 9 — The tab splits and moves like any other editor.
      await runCommand(page, "View: Move Editor into Right Group");
      await expect(page.locator(".part.editor .editor-group-container")).toHaveCount(2);
      await page.locator(".part.editor .tab", { hasText: "client.ts" }).first().click();
      const split = await frameByTitle(page, "Schaltpult Chat");
      await expect(split.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 20_000 });
      await waitForQuietMessages(split);
      await scrollToLatest(split);
      await capture(page, scheme, "09-editor-split", root, captured);

      // Back to the side bar for the remaining surfaces.
      await runCommand(page, "Schaltpult: Move Chat to Sidebar");
      await expect(page.locator(".part.editor .tab", { hasText: "Schaltpult Chat" })).toHaveCount(0);
      await expect(page.locator(".part.sidebar .pane-header", { hasText: /^\s*Chat/ })).toBeVisible();
      await widenSidebar(page, SIDEBAR_WIDTH);
      await layoutPanes(page, [150, 310]);
      const sidebarChat = await frameByTitle(page, "Schaltpult Chat");
      await expect(sidebarChat.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 20_000 });
      const sidebarComposer = sidebarChat.locator("textarea").first();

      // 10 — Attachments in the composer.
      await sidebarChat.locator("[data-role='composer-file-input']").setInputFiles([
        { name: "retry-notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Retry notes\n\n- Cap the delay at 30 seconds\n- Honour Retry-After\n") },
        { name: "failing-test.log", mimeType: "text/plain", buffer: Buffer.from("41 passing, 1 failing: retries > caps delay at 30s\n") },
      ]);
      const chips = sidebarChat.locator("[data-role='attachment-row'] .attachment-chip");
      await expect(chips).toHaveCount(2, { timeout: 15_000 });
      await expect(sidebarChat.locator("[data-role='attachment-row'] .attach-pending")).toHaveCount(0);
      await sidebarComposer.fill("Read the attached notes and update the retry test.");
      await capture(page, scheme, "10-attachments", root, captured, [sidebarChat.locator("[data-role='attachment-row']"), sidebarComposer]);
      await chips.first().locator(".attachment-remove").click();
      await expect(chips).toHaveCount(1);
      await chips.first().locator(".attachment-remove").click();
      await expect(chips).toHaveCount(0);
      await sidebarComposer.fill("");

      // 11 — Queue, Stop and the paused queue.
      await sidebarComposer.fill("Run the full test suite after the retry change");
      await sidebarComposer.press("Enter");
      await expect(sidebarChat.locator(".row.tool", { hasText: "Run the full test suite" })).toBeVisible({ timeout: 15_000 });
      const stopAction = sidebarChat.locator("[data-role='composer-btn']");
      await expect(stopAction).toHaveText(/Stop/);
      await sidebarComposer.fill("Send the coverage summary when the tests finish");
      await sidebarComposer.press("Enter");
      await expect(sidebarChat.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(1);
      await sidebarComposer.fill("Then update the CHANGELOG");
      await sidebarComposer.press("Enter");
      await expect(sidebarChat.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(2);
      await stopAction.click();
      await expect(stopAction).toHaveText(/Send/, { timeout: 15_000 });
      const queueStrip = sidebarChat.locator("[data-role='queue-preview']");
      await expect(queueStrip.locator(".queue-preview-title")).toHaveText("Queued · paused");
      await expect(queueStrip.locator(".queue-resume")).toHaveText("Send queued");
      await expect(queueStrip.locator(".queue-discard")).toHaveText("Discard");
      await scrollToLatest(sidebarChat);
      await capture(page, scheme, "11-busy-controls", root, captured, [queueStrip, stopAction]);
      await queueStrip.locator(".queue-discard").click();
      await expect(sidebarChat.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(0);

      // 12 — A second conversation beside the first.
      await runCommand(page, "Schaltpult: New Conversation");
      await expect(sidebarChat.locator("[data-role='welcome-agent']")).toBeVisible({ timeout: 15_000 });
      await sidebarChat.locator("[data-role='welcome-agent']").selectOption("demo");
      await sidebarChat.getByRole("button", { name: "Start conversation" }).click();
      const chat2Composer = sidebarChat.locator("textarea").first();
      await expect(chat2Composer).toBeEditable({ timeout: 15_000 });
      await layoutPanes(page, [120, 360]);
      await chat2Composer.fill(FIRST_PROMPT);
      await chat2Composer.press("Enter");
      await expect(sidebarChat.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 30_000 });
      await chat2Composer.fill(SECOND_PROMPT);
      await chat2Composer.press("Enter");
      await expect(sidebarChat.locator(".permission-card").first()).toBeVisible({ timeout: 30_000 });
      await scrollToLatest(sidebarChat);
      await capture(page, scheme, "12-multiple-conversations", root, captured, [sidebarChat.locator(".permission-card")]);

      // 13 — Expand the Agents view and reopen a saved session.
      await expandPane(page, /^\s*Agents/);
      await layoutPanes(page, [180, 420]);
      const agentsFrame = await frameByTitle(page, "Agents");
      const demoRow = agentsFrame.locator(".agents-row.agents-agent", { hasText: "Demo Agent" }).first();
      await expect(demoRow).toBeVisible({ timeout: 15_000 });
      if ((await demoRow.getAttribute("aria-expanded")) !== "true") await demoRow.click();
      const sessionRows = agentsFrame.locator(".agents-row.agents-session");
      await expect(sessionRows).toHaveCount(2, { timeout: 20_000 });
      const historyRow = sessionRows.filter({ hasText: "Harden the retry loop in the http client" }).first();
      await expect(historyRow).toBeVisible();
      await historyRow.click();
      await expect(agentsFrame.locator(".agents-row.agents-session", { hasText: /Harden the retry loop in the http client \(open in Chat\)/ })).toHaveCount(1, { timeout: 30_000 });
      const historyChat = await frameByTitle(page, "Schaltpult Chat");
      await expect(historyChat.locator(".tool-run-summary").first()).toBeVisible({ timeout: 20_000 });
      await scrollToLatest(historyChat);
      await capture(page, scheme, "13-history", root, captured);

      // 14 — Search what was sent before.
      await historyChat.locator("[data-role='view-menu-toggle']").click();
      await historyChat.locator("[data-role='search-prompts']").click();
      const search = historyChat.locator("[data-role='prompt-search']");
      await expect(search.locator("[role='option']").first()).toBeVisible();
      await capture(page, scheme, "14-earlier", root, captured, [search]);
      await search.locator("[data-role='prompt-search-back']").click();
      await expect(search).toBeHidden();

      // 15 — Add or edit an agent from the form.
      await runCommand(page, "Schaltpult: Add Agent Configuration");
      const formChat = await frameByTitle(page, "Schaltpult Chat");
      await expect(formChat.locator("[data-role='agent-form-protocol']")).toBeVisible({ timeout: 15_000 });
      await formChat.getByPlaceholder("my-agent").fill("local-agent");
      await formChat.getByPlaceholder("My Agent").fill("Local Agent");
      await formChat.getByPlaceholder("npx").fill("local-agent");
      await formChat.locator("[data-role='agent-form-protocol']").selectOption("auto");
      await formChat.locator("[data-role='agent-args-add']").click();
      await formChat.locator("textarea.arg-input").first().fill("--acp");
      await capture(page, scheme, "15-agent-management", root, captured, [formChat.locator("[data-role='agent-form-protocol']"), formChat.locator("textarea.arg-input")]);

      expect(captured).toEqual(STEP_IDS);
    } finally {
      await app.close().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
}
