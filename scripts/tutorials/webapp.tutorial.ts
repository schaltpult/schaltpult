// Website tutorial: the standalone web app step by step at 1920x1080,
// Catppuccin Mocha (dark) and Latte (light). Real server, real Chromium,
// scripted demo agent. Run: npm run tutorials:webapp (needs `npm run build:webapp`).
import { expect, type Locator, type Page } from "@playwright/test";
import { clickHeaderMenu } from "../../test/browser/webapp/support/headerMenu";
import { launchAgent, openProject } from "../../test/browser/webapp/support/openChat";
import { test } from "../../test/browser/webapp/support/serverHarness";
import { FIRST_PROMPT, SECOND_PROMPT, VIEWPORT, saveShot, scrubText, type Scheme } from "../screenshots/shared";
import { goToOtherProject, openWebappGallery, startOtherProject } from "../screenshots/webappSession";
import { TUTORIALS } from "./content.mjs";

const STEP_IDS = TUTORIALS.webapp.steps.map((step: { id: string }) => step.id);

async function capture(page: Page, scheme: Scheme, id: string, root: string, captured: string[], focus: readonly Locator[] = [], keepFocus = false): Promise<void> {
  await page.mouse.move(2, 2);
  await page.evaluate(async blur => {
    if (blur && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await document.fonts.ready;
  }, !keepFocus);
  await scrubText(page, root);
  await saveShot(page, "webapp", scheme, id, "tutorials", focus);
  captured.push(id);
}

async function scrollToLatest(page: Page): Promise<void> {
  await page.locator("[data-role='timeline']").first().evaluate(el => { el.scrollTop = el.scrollHeight; });
}

/** Put a transcript row at the top of the scroller. */
async function scrollRowToTop(page: Page, rowSelector: string): Promise<void> {
  await page.locator(rowSelector).first().evaluate(row => {
    const scroller = row.closest("[data-role='timeline']") as HTMLElement;
    const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTop = Math.max(0, top - 8);
  });
}

for (const scheme of ["dark", "light"] as const) {
  test(`webapp tutorial ${scheme}`, async ({ browser }) => {
    test.setTimeout(240_000);
    const session = await openWebappGallery(browser, {
      scheme,
      viewport: VIEWPORT,
      demoEnv: { DEMO_HISTORY: "1", DEMO_CAPABILITIES: "1" },
    });
    const { page, project, root, url } = session;
    const captured: string[] = [];
    try {
      // 1 — Start page.
      await capture(page, scheme, "01-start", root, captured, [page.locator(".acp-empty")]);

      // 2 — Projects drawer.
      await openProject(page, url, project);
      await page.locator("#projects-toggle").click();
      await expect(page.locator("#shell-drawer")).toBeVisible();
      await expect(page.locator("#recents [data-project-id]")).toHaveCount(1);
      await capture(page, scheme, "02-projects", root, captured, [page.locator("#projects-heading"), page.locator("#recents"), page.locator("#project-form-toggle")]);
      await page.locator("#shell-drawer-close").click();
      await expect(page.locator("#shell-drawer")).toBeHidden();

      // 3 — Launcher with an agent and directory chosen.
      await page.locator("#new-conversation").click();
      await expect(page.locator("[data-role='launcher']")).toBeVisible();
      await page.locator("#launcher-agent").selectOption("demo");
      await expect(page.locator("[data-role='launcher-directory-chip']")).toBeVisible();
      await capture(page, scheme, "03-launcher", root, captured, [page.locator("[data-role='launcher']")]);

      // 4 — First-run consent card.
      await launchAgent(page, "demo");
      const consent = page.locator("#app .consent .btn-primary");
      await expect(consent).toBeVisible({ timeout: 15_000 });
      await capture(page, scheme, "04-consent", root, captured, [page.locator("#app .consent")]);
      await consent.click();
      const composer = page.locator("textarea[data-role='composer-input']");
      await expect(composer).toBeEditable({ timeout: 15_000 });

      // 5 — One full turn streams into the timeline.
      await composer.fill(FIRST_PROMPT);
      await composer.press("Enter");
      await expect(page.locator(".composer [data-role='composer-btn'][data-action='send']")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText("One test still fails", { exact: false })).toBeVisible();
      await scrollRowToTop(page, ".row.user");
      await capture(page, scheme, "05-chat", root, captured, [page.locator(".row.plan .plan-status >> nth=0"), page.locator(".row.tool .tool-target >> nth=0"), page.locator(".row.tool .tool-target >> nth=-1")]);

      // 6 — Expand the edit row into an inline unified diff.
      // Finished tool calls fold into one summary row; expand it to reach the edit.
      await page.locator(".tool-run-summary").first().click();
      const edit = page.locator(".row.tool[data-tool-call-id='demo-edit']");
      await edit.locator(".tool-toggle").click();
      await expect(edit.locator(".diff-unified")).toBeVisible();
      await scrollRowToTop(page, ".row.tool[data-tool-call-id='demo-edit']");
      await capture(page, scheme, "06-diff", root, captured, [edit]);
      await edit.locator(".tool-toggle").click();
      await expect(edit.locator(".diff-unified")).toBeHidden();

      // 7 — Follow-up asks for permission; answer from the inline card.
      await composer.fill(SECOND_PROMPT);
      await composer.press("Enter");
      const permission = page.locator("#app .permission-card").first();
      await expect(permission).toBeVisible({ timeout: 30_000 });
      await permission.scrollIntoViewIfNeeded();
      await capture(page, scheme, "07-permission", root, captured, [permission.locator(".permission-head .mono"), permission.locator(".opts button >> nth=0"), permission.locator(".opts button >> nth=-1")]);
      await permission.locator(".opts button.opt-allow").first().click();
      await expect(page.locator("#app .permission-card.frozen[data-outcome='allowed']")).toBeVisible({ timeout: 20_000 });

      // 8 — Read-only project files.
      await page.locator("#files-toggle").click();
      await expect(page.locator("#files-region")).toBeVisible();
      await expect(page.locator("#files-tree [role='treeitem']").first()).toBeVisible();
      await page.locator("#files-tree [role='treeitem']", { hasText: "README.md" }).click();
      await expect(page.locator("#files-content")).toContainText("A tiny HTTP client with retries");
      await capture(page, scheme, "08-files", root, captured, [page.locator("#files-region")]);
      await page.locator("#files-toggle").click();
      await expect(page.locator("#files-region")).toBeHidden();

      // 9 — Command palette.
      await page.locator("#command-palette").click();
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await expect(palette).toBeVisible();
      await page.locator("#palette-input").fill("theme");
      await expect(page.locator("#palette-listbox .palette-option").first()).toBeVisible();
      await capture(page, scheme, "09-palette", root, captured, [page.locator("#palette-input"), page.locator("#palette-listbox")], true);
      await page.keyboard.press("Escape");
      await expect(palette).toBeHidden();

      // 10 — Settings and appearance.
      await clickHeaderMenu(page, "Settings");
      await expect(page.locator("#settings-panel")).toBeVisible();
      await expect(page.locator("#appearance-panel")).toBeVisible();
      await capture(page, scheme, "10-settings", root, captured, [page.locator("#settings-panel")]);
      await page.locator("#shell-drawer-close").click();
      await expect(page.locator("#shell-drawer")).toBeHidden();

      // 11 — Attachments in the composer.
      await page.locator("[data-role='composer-file-input']").setInputFiles([
        { name: "retry-notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Retry notes\n\n- Cap the delay at 30 seconds\n- Honour Retry-After\n") },
        { name: "failing-test.log", mimeType: "text/plain", buffer: Buffer.from("41 passing, 1 failing: retries > caps delay at 30s\n") },
      ]);
      const chips = page.locator("[data-role='attachment-row'] .attachment-chip");
      await expect(chips).toHaveCount(2, { timeout: 15_000 });
      await expect(page.locator("[data-role='attachment-row'] .attach-pending")).toHaveCount(0);
      await composer.fill("Read the attached notes and update the retry test.");
      await capture(page, scheme, "11-attachments", root, captured, [page.locator("[data-role='attachment-row']"), page.locator("textarea[data-role='composer-input']")]);
      await chips.first().locator(".attachment-remove").click();
      await expect(chips).toHaveCount(1);
      await chips.first().locator(".attachment-remove").click();
      await expect(chips).toHaveCount(0);
      await composer.fill("");

      // 12 — Queue, Stop and the paused queue.
      await composer.fill("Run the full test suite after the retry change");
      await composer.press("Enter");
      await expect(page.locator(".row.tool", { hasText: "Run the full test suite" })).toBeVisible({ timeout: 15_000 });
      const stopAction = page.locator("[data-role='composer-btn']");
      await expect(stopAction).toHaveText(/Stop/);
      await composer.fill("Send the coverage summary when the tests finish");
      await composer.press("Enter");
      await expect(page.locator("[data-role='queue-preview'] .queue-item", { hasText: "coverage summary" })).toHaveCount(1);
      await composer.fill("Then update the CHANGELOG");
      await composer.press("Enter");
      await expect(page.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(2);
      await stopAction.click();
      await expect(stopAction).toHaveText(/Send/, { timeout: 15_000 });
      const queueStrip = page.locator("[data-role='queue-preview']");
      await expect(queueStrip.locator(".queue-preview-title")).toHaveText("Queued · paused");
      await expect(queueStrip.locator(".queue-resume")).toHaveText("Send queued");
      await expect(queueStrip.locator(".queue-discard")).toHaveText("Discard");
      await scrollToLatest(page);
      await capture(page, scheme, "12-busy-controls", root, captured, [queueStrip, page.locator("[data-role='composer-btn']")]);
      await queueStrip.locator(".queue-discard").click();
      await expect(page.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(0);

      // 13 — A second conversation beside the first.
      await page.locator("#new-conversation").click();
      await expect(page.locator("[data-role='launcher']")).toBeVisible();
      await page.locator("#launcher-agent").selectOption("demo");
      await expect(page.locator("#launcher-start")).toBeEnabled();
      await page.locator("#launcher-start").click();
      await expect(composer).toBeEditable({ timeout: 15_000 });
      await composer.fill(FIRST_PROMPT);
      await composer.press("Enter");
      await expect(page.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 30_000 });
      await composer.fill(SECOND_PROMPT);
      await composer.press("Enter");
      await expect(page.locator("#app .permission-card").first()).toBeVisible({ timeout: 30_000 });
      await expect(page.locator("#running-region .card")).toHaveCount(2);
      await scrollToLatest(page);
      await capture(page, scheme, "13-multiple-conversations", root, captured, [page.locator("#running-region")]);

      // 14 — Expand the agent history and reopen a saved session.
      const agentRow = page.locator("#agents-region .agents-row.agents-agent", { hasText: "Demo Agent" }).first();
      if ((await agentRow.getAttribute("aria-expanded")) !== "true") await agentRow.click();
      const sessions = page.locator("#agents-region .agents-row.agents-session");
      await expect(sessions).toHaveCount(2, { timeout: 20_000 });
      const historyRow = sessions.filter({ hasText: "Harden the retry loop in the http client" }).first();
      await expect(historyRow).toBeVisible();
      await historyRow.click();
      await expect(page.locator("#agents-region .agents-row.agents-session", { hasText: /Harden the retry loop in the http client \(open in Chat\)/ })).toHaveCount(1, { timeout: 30_000 });
      await expect(page.locator("#app [data-role='timeline']")).toContainText("I hardened the retry loop", { timeout: 20_000 });
      await scrollToLatest(page);
      await capture(page, scheme, "14-history", root, captured, [page.locator("#agents-region")]);

      // 15 — Search what was sent before.
      await page.locator("[aria-controls='chat-view-menu']").first().click();
      await page.locator("[data-role='search-prompts']").click();
      const search = page.locator("[data-role='prompt-search']");
      await expect(search.locator("[role='option']").first()).toBeVisible();
      await capture(page, scheme, "15-earlier", root, captured, [search]);
      await search.locator("[data-role='prompt-search-back']").click();
      await expect(search).toBeHidden();

      // 16 — A second project whose agent waits for an answer.
      const waiting = await startOtherProject(browser, session, { scheme, viewport: VIEWPORT });
      await expect(waiting).toBeVisible();
      await capture(page, scheme, "16-all-projects", root, captured, [page.locator("#running-region")]);

      // 17 — Go there.
      await goToOtherProject(session, () => waiting.click());
      await expect(page.locator("#app .permission-card").first()).toBeVisible();
      await scrollToLatest(page);
      await capture(page, scheme, "17-switch-project", root, captured, [page.locator("#shell-project-name"), page.locator("#shell-project-branch")]);

      // 18 — Agent management and overrides.
      await clickHeaderMenu(page, "Agent management");
      await expect(page.locator("#configuration-panel")).toBeVisible();
      await page.locator("#configuration-add").click();
      await expect(page.locator("#configuration-form")).toBeVisible();
      await page.locator("#configuration-name").fill("local-agent");
      await page.locator("#configuration-display-name").fill("Local Agent");
      await page.locator("#configuration-command").fill("local-agent");
      await page.locator("#configuration-protocol").selectOption("auto");
      await page.locator("#configuration-args [data-role='agent-args-add']").click();
      await page.locator("#configuration-args textarea.arg-input").first().fill("--acp");
      await capture(page, scheme, "18-agent-management", root, captured, [page.locator("#configuration-panel")]);

      expect(captured).toEqual(STEP_IDS);
    } finally {
      await session.dispose();
    }
  });
}
