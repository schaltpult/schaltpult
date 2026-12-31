// Website gallery: the standalone web app at 1920x1080, Catppuccin Mocha
// (dark) and Latte (light). Real server, real Chromium, scripted demo agent.
// Run: npm run screenshots:webapp (needs `npm run build:webapp`).
import { expect, type Page } from "@playwright/test";
import { COMMAND_COPY, SHARED_TERMS } from "../../src/presentation/commandCopy.js";
import { openProject, startAgent } from "../../test/browser/webapp/support/openChat";
import { clickHeaderMenu } from "../../test/browser/webapp/support/headerMenu";
import { test } from "../../test/browser/webapp/support/serverHarness";
import { DEMO_GIT_COUNTS, FIRST_PROMPT, SECOND_PROMPT, SIDEBAR_PROMPT, SIDEBAR_QUEUED, VIEWPORT, capturePage, scrollRowToTop, wantsShot, writeDemoChanges, writeManifest, type Scheme, type Shot } from "./shared";
import { openWebappGallery, startOtherProject } from "./webappSession";

const SHOTS: readonly Shot[] = [
  { id: "01-start", title: "Start page", caption: "The empty state lists recent projects, ready to reopen.", focus: [".acp-empty"] },
  { id: "02-projects", title: "Projects drawer", caption: "Open any directory as a project; recent projects stay one click away.", focus: ["#projects-heading", "#recents", "#project-form-toggle"] },
  { id: "03-launcher", title: "Agent launcher", caption: "Pick a configured ACP agent and the directory it runs in.", focus: ["[data-role='launcher']"] },
  { id: "04-chat", title: "Chat turn", caption: "Thoughts, plan, tool calls and the Markdown answer stream into one timeline.", focus: [".row.plan .plan-status >> nth=0", ".row.tool .tool-target >> nth=0", ".row.tool .tool-target >> nth=-1"] },
  { id: "15-extra-dense", title: "Extra dense", caption: "Settings, Appearance: the same chat without boxes and with the least space.", focus: [".row.plan .plan-status >> nth=0", ".row.tool .tool-target >> nth=0", ".row.tool .tool-target >> nth=-1"] },
  { id: "13-dense", title: "Dense", caption: "The same chat with little space and a plain look.", focus: [".row.plan .plan-status >> nth=0", ".row.tool .tool-target >> nth=0", ".row.tool .tool-target >> nth=-1"] },
  { id: "14-comfortable", title: "Comfortable", caption: "The same chat with more space on every surface. Compact, between Dense and Comfortable, is the default.", focus: [".row.plan .plan-status >> nth=0", ".row.tool .tool-target >> nth=0", ".row.tool .tool-target >> nth=-1"] },
  { id: "05-diff", title: "Edit diff", caption: "File edits expand into a unified diff right in the transcript.", focus: [".row.tool[data-tool-call-id='demo-edit']"] },
  { id: "16-uncommitted", title: COMMAND_COPY["transcript.uncommittedChanges"].label, caption: "Every file of the project that differs from the last commit, whoever changed it.", focus: ["[data-role='review-panel']"] },
  { id: "06-files", title: COMMAND_COPY["panel.files"].label, caption: "Browse the project tree and read files beside the conversation.", focus: ["#files-region"] },
  { id: "07-permission", title: "Permission request", caption: "Agents ask before acting; answer from the inline permission card.", focus: ["#app .permission-card .permission-head .mono", "#app .permission-card .opts button >> nth=0", "#app .permission-card .opts button >> nth=-1"] },
  { id: "08-palette", title: "Command palette", caption: "Ctrl+K reaches every command, theme and project.", focus: ["#palette-input", "#palette-listbox"] },
  { id: "09-settings", title: SHARED_TERMS.panels.settings, caption: "Settings with their scope and effective value.", focus: ["#settings-panel"] },
  { id: "10-all-projects", title: "Several projects", caption: `${SHARED_TERMS.panels.chats} of every project, and which of them waits for you.`, focus: ["#running-region"] },
  { id: "11-this-chat", title: SHARED_TERMS.thisChat, caption: "Context use, the account's usage limits and the plan stay in view beside the conversation.", focus: ["#chat-sidebar"] },
  { id: "12-this-chat-busy", title: "This chat: queued and running", caption: "Usage limits, queued messages, the plan and running work stay in view in the sidebar.", focus: ["#chat-sidebar"] },
];

test.beforeAll(async () => { await writeManifest("webapp", SHOTS); });

async function capture(page: Page, scheme: Scheme, id: string, root: string, keepFocus = false): Promise<void> {
  if (!wantsShot(id)) return;
  const focus = (SHOTS.find(shot => shot.id === id)?.focus ?? []).map(selector => page.locator(selector));
  return capturePage(page, "webapp", scheme, id, { root, keepFocus, focus });
}

/** Through Settings, as a user does it. */
async function chooseDensity(page: Page, density: "Extra dense" | "Dense" | "Compact" | "Comfortable"): Promise<void> {
  await clickHeaderMenu(page, SHARED_TERMS.panels.settings);
  await page.locator("#appearance-density").getByRole("radio", { name: new RegExp(`^${density}`) }).click();
  await expect(page.locator("#app")).toHaveAttribute("data-density", density.toLowerCase().replace(" ", "-"));
  await page.locator("#shell-drawer-close").click();
  await expect(page.locator("#shell-drawer")).toBeHidden();
}

for (const scheme of ["dark", "light"] as const) {
  test(`webapp screenshots ${scheme}`, async ({ browser }) => {
    test.setTimeout(180_000);
    const session = await openWebappGallery(browser, { scheme, viewport: VIEWPORT });
    const { page, project, root, url } = session;
    try {
      await capture(page, scheme, "01-start", root);

      await openProject(page, url, project);
      await page.locator("#projects-toggle").click();
      await expect(page.locator("#shell-drawer")).toBeVisible();
      await expect(page.locator("#recents [data-project-id]")).toHaveCount(1);
      await capture(page, scheme, "02-projects", root);

      await page.locator("#shell-drawer-close").click();
      await page.locator("#new-conversation").click();
      await expect(page.locator("[data-role='launcher']")).toBeVisible();
      await page.locator("#launcher-agent").selectOption("demo");
      await expect(page.locator("[data-role='launcher-directory-chip']")).toBeVisible();
      await capture(page, scheme, "03-launcher", root);

      await startAgent(page, "demo");
      const composer = page.locator("textarea[data-role='composer-input']");
      await composer.fill(FIRST_PROMPT);
      await composer.press("Enter");
      await expect(page.locator(".composer [data-role='composer-btn'][data-action='send']")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText("One test still fails", { exact: false })).toBeVisible();
      await writeDemoChanges(project);
      await expect(async () => {
        await page.clock.runFor(5_100); // the header asks every five seconds
        await expect(page.locator("#shell-project-branch")).toHaveText(`main ${DEMO_GIT_COUNTS}`, { timeout: 500 });
      }).toPass({ timeout: 20_000 });
      await page.clock.runFor(100); // the sidebar render is a rAF under the frozen clock
      await scrollRowToTop(page, ".row.user");
      const sidebar = page.locator("#chat-sidebar");
      if (await sidebar.isVisible()) await page.locator("#chat-sidebar-toggle").click();
      await expect(sidebar).toBeHidden();
      await capture(page, scheme, "04-chat", root);
      for (const [density, id] of [["Extra dense", "15-extra-dense"], ["Dense", "13-dense"], ["Comfortable", "14-comfortable"], ["Compact", undefined]] as const) {
        await chooseDensity(page, density);
        await scrollRowToTop(page, ".row.user");
        if (id !== undefined) await capture(page, scheme, id, root);
      }

      if (!(await sidebar.isVisible())) await page.locator("#chat-sidebar-toggle").click();
      await expect(sidebar).toBeVisible();
      await expect(sidebar.locator("[data-section='plan']")).toContainText("Run unit tests");
      await capture(page, scheme, "11-this-chat", root);
      await page.locator("#chat-sidebar-toggle").click();
      await expect(sidebar).toBeHidden();

      // Finished tool calls fold into one summary row; expand it to reach the edit.
      await page.locator(".tool-run-summary").first().click();
      const edit = page.locator(".row.tool[data-tool-call-id='demo-edit']");
      await edit.locator(".tool-toggle").click();
      await expect(edit.locator(".diff-unified")).toBeVisible();
      await scrollRowToTop(page, ".row.tool[data-tool-call-id='demo-edit']");
      await capture(page, scheme, "05-diff", root);

      await page.locator("[aria-controls='chat-view-menu']").first().click();
      await page.locator("[data-role=uncommitted-changes]").click();
      const uncommitted = page.locator("[data-role=review-panel]");
      await expect(async () => {
        await page.clock.runFor(300); // the page draws at most every 250 ms
        await expect(uncommitted.locator(".review-file")).toHaveCount(2, { timeout: 100 });
      }).toPass({ timeout: 10_000 });
      await capture(page, scheme, "16-uncommitted", root);
      await page.locator("[data-role=review-back]").click();
      await expect(uncommitted).toHaveCount(0);

      await page.locator("#files-toggle").click();
      await expect(page.locator("#files-region")).toBeVisible();
      await expect(page.locator("#files-tree [role='treeitem']").first()).toBeVisible();
      await page.locator("#files-tree [role='treeitem']", { hasText: "README.md" }).click();
      await expect(page.locator("#files-content")).toContainText("A tiny HTTP client with retries");
      await capture(page, scheme, "06-files", root);
      await page.locator("#files-toggle").click();
      await edit.locator(".tool-toggle").click();
      await expect(edit.locator(".diff-unified")).toBeHidden();

      await composer.fill(SECOND_PROMPT);
      await composer.press("Enter");
      await expect(page.locator("#app .permission-card").first()).toBeVisible({ timeout: 30_000 });
      await capture(page, scheme, "07-permission", root);

      await page.locator("#command-palette").click();
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await expect(palette).toBeVisible();
      await page.locator("#palette-input").fill("theme");
      await expect(page.locator("#palette-listbox .palette-option").first()).toBeVisible();
      await capture(page, scheme, "08-palette", root, true);
      await page.keyboard.press("Escape");
      await expect(palette).toBeHidden();

      await clickHeaderMenu(page, SHARED_TERMS.panels.settings);
      await expect(page.locator("#settings-panel")).toBeVisible();
      await expect(page.locator("#appearance-panel")).toBeVisible();
      await capture(page, scheme, "09-settings", root);
      await page.locator("#shell-drawer-close").click();
      await expect(page.locator("#shell-drawer")).toBeHidden();

      await page.locator("#app .permission-card .opts button.opt-allow").first().click();
      await expect(page.getByText("Updating the test now.", { exact: false })).toBeVisible({ timeout: 20_000 });
      await startOtherProject(browser, session, { scheme, viewport: VIEWPORT });
      await capture(page, scheme, "10-all-projects", root);

      // Everything the sidebar can show: usage limits, a waiting queue, the plan and a running subagent.
      await composer.fill(SIDEBAR_PROMPT);
      await composer.press("Enter");
      await expect(page.locator(".row.tool", { hasText: "Run the release build" })).toBeVisible({ timeout: 30_000 });
      for (const queued of SIDEBAR_QUEUED) {
        await composer.fill(queued);
        await composer.press("Enter");
        await expect(page.locator("[data-role='queue-preview']")).toContainText(queued);
      }
      await page.clock.runFor(100);
      if (!(await sidebar.isVisible())) await page.locator("#chat-sidebar-toggle").click();
      const busySidebar = sidebar;
      await expect(busySidebar).toBeVisible();
      await expect(busySidebar.locator("[data-section='quota']")).toContainText(SHARED_TERMS.sidebar.planUsage);
      await expect(busySidebar.locator("[data-section='queue']")).toContainText(SIDEBAR_QUEUED[0]);
      await expect(busySidebar.locator("[data-section='running']")).toContainText("Reviewer");
      await capture(page, scheme, "12-this-chat-busy", root);
    } finally {
      await session.dispose();
    }
  });
}
