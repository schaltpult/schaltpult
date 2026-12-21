// Website demo video: the standalone web app at phone size, recorded once in
// Catppuccin Mocha (dark) and once in Latte (light). The page lays out at 360x640 (mobile viewport meta) and records
// 1080x1920 with mobile and touch emulation like a phone. Real server, real
// Chromium, scripted demo agent.
// Run: npm run videos:mobile (needs `npm run build:webapp`).
import { expect, type Page } from "@playwright/test";
import { test } from "../../test/browser/webapp/support/serverHarness";
import { FIRST_PROMPT, MOBILE_VIEWPORT, SECOND_PROMPT } from "../screenshots/shared";
import { openWebappGallery } from "../screenshots/webappSession";
import { installScrubber } from "./scrubber";
import { startVideo } from "./video";

const DEMO_PACE_MS = "460";

/** Smoothly bring a transcript row to the top of the timeline scroller. */
async function scrollRowToTop(page: Page, rowSelector: string): Promise<void> {
  await page.locator(rowSelector).first().evaluate(async row => {
    const scroller = row.closest("[data-role='timeline']") as HTMLElement | null;
    if (scroller === null) return;
    const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTo({ top: Math.max(0, top - 8), behavior: "smooth" });
    await new Promise(resolve => setTimeout(resolve, 450));
  });
}

for (const scheme of ["dark", "light"] as const) test(`mobile video (${scheme})`, async ({ browser }) => {
  test.setTimeout(240_000);
  const session = await openWebappGallery(browser, {
    scheme,
    viewport: MOBILE_VIEWPORT,
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    viewportMeta: "width=360, initial-scale=3",
    demoEnv: { DEMO_PACE_MS },
    // Videos need the page's timers and animations to keep running.
    freezeClock: false,
  });
  const { page, root } = session;
  try {
    await installScrubber(page, root);
    const video = await startVideo(page, "mobile", scheme);
    let stopped = false;
    try {
      // 1 — Open a project from the Projects drawer.
      await video.caption("Open a project in the standalone web app.");
      await video.pause(650);
      await video.click(page.locator("#projects-toggle"));
      await expect(page.locator("#shell-drawer")).toBeVisible();
      await video.pause(500);
      await video.click(page.locator("#recents li[data-project-id] .open-recent"));
      await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
      await video.pause(450);
      if (await page.locator("#shell-drawer").isVisible()) {
        await video.click(page.locator("#shell-drawer-close"));
        await expect(page.locator("#shell-drawer")).toBeHidden();
      }
      await video.pause(250);

      // 2 — Launcher, first-run consent, chat opens.
      await video.caption("Pick an agent. The first launch shows the exact command and asks.");
      await video.click(page.locator("#chat-head-more"));
      await video.click(page.getByRole("menuitem", { name: "New", exact: true }));
      await expect(page.locator("[data-role='launcher']")).toBeVisible();
      await video.pause(450);
      await video.click(page.locator(".launcher-agent[data-agent-key='demo']"));
      await expect(page.locator(".launcher-agent[data-agent-key='demo']")).toHaveAttribute("aria-checked", "true");
      await expect(page.locator("[data-role='launcher-directory-chip']")).toBeVisible();
      await video.pause(500);
      await video.click(page.locator("#launcher-start"));
      const consent = page.locator("#app .consent .btn-primary");
      await expect(consent).toBeVisible({ timeout: 15_000 });
      await video.pause(1100);
      await video.click(consent);
      const composer = page.locator("textarea[data-role='composer-input']");
      await expect(composer).toBeEditable({ timeout: 15_000 });
      await video.pause(500);

      // 3 — One full turn streams into the timeline.
      await video.caption("Thoughts, plan, tool calls and the answer stream into one timeline.");
      await video.click(composer);
      await composer.pressSequentially(FIRST_PROMPT, { delay: 26 });
      await video.pause(180);
      await composer.press("Enter");
      await expect(page.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 30_000 });
      await video.pause(650);

      // 4 — Expand the edit row into an inline unified diff.
      await video.caption("File edits expand into a diff right in the transcript.");
      await video.click(page.locator(".tool-run-summary").first());
      const edit = page.locator(".row.tool[data-tool-call-id='demo-edit']");
      await expect(edit.locator(".tool-toggle")).toBeVisible();
      await video.click(edit.locator(".tool-toggle"));
      await expect(edit.locator(".diff-unified")).toBeVisible();
      await scrollRowToTop(page, ".row.tool[data-tool-call-id='demo-edit']");
      await video.pause(1500);
      await video.click(edit.locator(".tool-toggle"));
      await expect(edit.locator(".diff-unified")).toBeHidden();

      // 5 — Browse project files in the drawer.
      await video.caption("Browse the project files beside the conversation.");
      await video.click(page.locator("#strip-files"));
      await expect(page.locator("#shell-drawer")).toBeVisible();
      await expect(page.locator("#files-region")).toBeVisible();
      await expect(page.locator("#files-tree [role='treeitem']").first()).toBeVisible();
      await video.pause(450);
      await video.click(page.locator("#files-tree [role='treeitem']", { hasText: "README.md" }));
      await expect(page.locator("#files-content")).toContainText("A tiny HTTP client with retries");
      await video.pause(1200);
      await video.click(page.locator("#shell-drawer-close"));
      await expect(page.locator("#shell-drawer")).toBeHidden();
      await video.pause(250);

      // 6 — Follow-up asks for permission; answer from the inline card.
      await video.caption("Agents ask before acting; answer from the inline card.");
      await video.click(composer);
      await composer.pressSequentially(SECOND_PROMPT, { delay: 28 });
      await video.pause(180);
      await composer.press("Enter");
      const permission = page.locator("#app .permission-card").first();
      await expect(permission).toBeVisible({ timeout: 30_000 });
      await permission.scrollIntoViewIfNeeded();
      await video.pause(1200);
      await video.click(permission.locator(".opts button.opt-allow").first());
      await expect(page.getByText("Updating the test now.", { exact: false })).toBeVisible({ timeout: 20_000 });
      await video.pause(900);

      // 7 — Command palette shows commands and themes; the theme stays.
      await video.caption("Every command, theme and project is a keystroke away.");
      await video.click(page.locator("#command-palette"));
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await expect(palette).toBeVisible();
      await video.click(page.locator("#palette-input"));
      await page.locator("#palette-input").pressSequentially("theme", { delay: 70 });
      await expect(page.locator("#palette-listbox .palette-option").first()).toBeVisible();
      await video.pause(1200);
      await page.keyboard.press("Escape");
      await expect(palette).toBeHidden();
      await video.pause(500);

      // 8 — Closing card.
      await video.endCard({
        title: "Schaltpult",
        tagline: "AI coding agents as chat, in VS Code or your browser.",
      }, 3200);
      const result = await video.stop();
      stopped = true;
      console.log(`[videos] mobile/${scheme}: ${result.path} (${Math.round(result.bytes / 1024)} KiB)`);
    } finally {
      if (!stopped) await video.stop().catch(() => {});
    }
  } finally {
    await session.dispose();
  }
});
