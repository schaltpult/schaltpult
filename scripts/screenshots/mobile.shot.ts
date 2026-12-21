// Website gallery: the standalone web app at phone size, Catppuccin Mocha
// (dark) and Latte (light). A 360x640 CSS viewport at 3x renders 1080x1920
// screenshots, with mobile + touch emulation like a phone. Real server, real
// Chromium, scripted demo agent.
// Run: npm run screenshots:mobile (needs `npm run build:webapp`).
import { expect, type Page } from "@playwright/test";
import { openProject, startAgent } from "../../test/browser/webapp/support/openChat";
import { test } from "../../test/browser/webapp/support/serverHarness";
import { FIRST_PROMPT, MOBILE_CSS_VIEWPORT, MOBILE_SCALE, MOBILE_VIEWPORT, SECOND_PROMPT, saveShot, scrubText, writeManifest, type Scheme, type Shot } from "./shared";
import { openWebappGallery } from "./webappSession";

const SHOTS: readonly Shot[] = [
  { id: "01-start", title: "Start page", caption: "The phone layout opens on recent projects with the rail collapsed to an icon strip." },
  { id: "02-projects", title: "Projects drawer", caption: "Open any directory as a project; the Projects panel opens in a drawer over the chat." },
  { id: "03-launcher", title: "Agent launcher", caption: "Pick a configured ACP agent and the directory it runs in." },
  { id: "04-chat", title: "Chat turn", caption: "Thoughts, plan, tool calls and the Markdown answer stack into one column." },
  { id: "05-diff", title: "Edit diff", caption: "File edits expand into a unified diff right in the transcript." },
  { id: "06-files", title: "Files drawer", caption: "The read-only file browser fills the drawer, with the project tree above the file." },
  { id: "07-permission", title: "Permission request", caption: "Agents ask before acting; answer from the inline permission card." },
  { id: "08-palette", title: "Command palette", caption: "Search reaches every command, theme and project on a phone too." },
  { id: "09-settings", title: "Settings drawer", caption: "Settings show each key's scope and effective value in the drawer." },
];

test.beforeAll(async () => { await writeManifest("mobile", SHOTS, MOBILE_VIEWPORT); });

async function capture(page: Page, scheme: Scheme, id: string, root: string, keepFocus = false): Promise<void> {
  await page.mouse.move(2, 2);
  await page.evaluate(async blur => {
    if (blur && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await document.fonts.ready;
  }, !keepFocus);
  await scrubText(page, root);
  await saveShot(page, "mobile", scheme, id);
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
  test(`mobile screenshots ${scheme}`, async ({ browser }) => {
    test.setTimeout(180_000);
    const session = await openWebappGallery(browser, {
      scheme,
      viewport: MOBILE_CSS_VIEWPORT,
      deviceScaleFactor: MOBILE_SCALE,
      isMobile: true,
      hasTouch: true,
    });
    const { page, project, root, url } = session;
    try {
      await capture(page, scheme, "01-start", root);

      await openProject(page, url, project);
      await page.locator("#projects-toggle").click();
      await expect(page.locator("#shell-drawer")).toBeVisible();
      await expect(page.locator("#recents [data-project-id]")).toHaveCount(1);
      await capture(page, scheme, "02-projects", root);

      await page.locator("#shell-drawer-close").click();
      await expect(page.locator("#shell-drawer")).toBeHidden();
      await page.locator("#chat-head-more").click();
      await page.getByRole("menuitem", { name: "New", exact: true }).click();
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
      await scrollRowToTop(page, ".row.user");
      await capture(page, scheme, "04-chat", root);

      // Finished tool calls fold into one summary row; expand it to reach the edit.
      await page.locator(".tool-run-summary").first().click();
      const edit = page.locator(".row.tool[data-tool-call-id='demo-edit']");
      await edit.locator(".tool-toggle").click();
      await expect(edit.locator(".diff-unified")).toBeVisible();
      await scrollRowToTop(page, ".row.tool[data-tool-call-id='demo-edit']");
      await capture(page, scheme, "05-diff", root);

      // At ≤600px the header Files control is replaced by the rail strip icon.
      await page.locator("#strip-files").click();
      await expect(page.locator("#shell-drawer")).toBeVisible();
      await expect(page.locator("#files-region")).toBeVisible();
      await expect(page.locator("#files-tree [role='treeitem']").first()).toBeVisible();
      await page.locator("#files-tree [role='treeitem']", { hasText: "README.md" }).click();
      await expect(page.locator("#files-content")).toContainText("A tiny HTTP client with retries");
      await capture(page, scheme, "06-files", root);
      await page.locator("#shell-drawer-close").click();
      await expect(page.locator("#shell-drawer")).toBeHidden();
      await edit.locator(".tool-toggle").click();
      await expect(edit.locator(".diff-unified")).toBeHidden();

      await composer.fill(SECOND_PROMPT);
      await composer.press("Enter");
      const permission = page.locator("#app .permission-card").first();
      await expect(permission).toBeVisible({ timeout: 30_000 });
      await permission.scrollIntoViewIfNeeded();
      await capture(page, scheme, "07-permission", root);

      await page.locator("#command-palette").click();
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await expect(palette).toBeVisible();
      await page.locator("#palette-input").fill("theme");
      await expect(page.locator("#palette-listbox .palette-option").first()).toBeVisible();
      await capture(page, scheme, "08-palette", root, true);
      await page.keyboard.press("Escape");
      await expect(palette).toBeHidden();

      await page.locator("#strip-more").click();
      await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
      await expect(page.locator("#shell-drawer")).toBeVisible();
      await expect(page.locator("#settings-panel")).toBeVisible();
      await expect(page.locator("#appearance-panel")).toBeVisible();
      await capture(page, scheme, "09-settings", root);
    } finally {
      await session.dispose();
    }
  });
}
