// Website demo video: the standalone web app at 1920x1080, recorded once in
// Catppuccin Mocha (dark) and once in Latte (light), driving the real server, real Chromium and the paced scripted demo agent.
// Playwright records the screencast to WebM; captions, pointer and end card
// are drawn by the video helper.
// Run: npm run videos:webapp (needs `npm run build:webapp`).
import { expect, type Page } from "@playwright/test";
import { test } from "../../test/browser/webapp/support/serverHarness";
import { FIRST_PROMPT, SECOND_PROMPT, VIEWPORT, type Scheme } from "../screenshots/shared";
import { goToOtherProject, openWebappGallery, startOtherProject } from "../screenshots/webappSession";
import { installScrubber } from "./scrubber";
import { startVideo } from "./video";

const DEMO_PACE_MS = "460";

/** The palette step stays within Catppuccin and never flips the clip between
 * light and dark: Mocha switches to Macchiato; Latte, the only light flavour,
 * shows the theme list and keeps its theme. */
const PALETTE_THEME: Record<Scheme, { query: string; switchTo?: { option: string; id: string } }> = {
  dark: { query: "macchiato", switchTo: { option: "Theme: Catppuccin Macchiato", id: "macchiato" } },
  light: { query: "catppuccin" },
};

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

for (const scheme of ["dark", "light"] as const) test(`webapp video (${scheme})`, async ({ browser }) => {
  test.setTimeout(240_000);
  const session = await openWebappGallery(browser, {
    scheme,
    viewport: VIEWPORT,
    demoEnv: { DEMO_PACE_MS },
    // Videos need the page's timers and animations to keep running.
    freezeClock: false,
  });
  const { page, root } = session;
  try {
    await installScrubber(page, root);
    const video = await startVideo(page, "webapp", scheme);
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
      await video.click(page.locator("#new-conversation"));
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

      // Off camera: an agent of another project is about to ask something.
      const otherProject = startOtherProject(browser, session, { scheme, viewport: VIEWPORT }, false);
      otherProject.catch(() => {}); // awaited in scene 7

      // 5 — Browse project files beside the conversation.
      await video.caption("Browse the project files beside the conversation.");
      await video.click(page.locator("#files-toggle"));
      await expect(page.locator("#files-region")).toBeVisible();
      await expect(page.locator("#files-tree [role='treeitem']").first()).toBeVisible();
      await video.pause(450);
      await video.click(page.locator("#files-tree [role='treeitem']", { hasText: "README.md" }));
      await expect(page.locator("#files-content")).toContainText("A tiny HTTP client with retries");
      await video.pause(1200);
      await video.click(page.locator("#files-toggle"));
      await expect(page.locator("#files-region")).toBeHidden();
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

      // 7 — Another project's agent waits: go there.
      const waiting = await otherProject;
      await video.caption("See the agents of all your projects, and go to the one that waits.");
      await video.pause(1500);
      await goToOtherProject(session, () => video.click(waiting), false);
      const elsewhere = page.locator("#app .permission-card").first();
      await expect(elsewhere).toBeVisible({ timeout: 15_000 });
      await video.pause(1500);
      await video.click(elsewhere.locator(".opts button.opt-allow").first());
      await expect(page.getByText("Updating the test now.", { exact: false })).toBeVisible({ timeout: 20_000 });
      await video.pause(900);

      // 8 — Command palette: themes are a keystroke away (see PALETTE_THEME).
      await video.caption("Every command, theme and project is a keystroke away.");
      await page.keyboard.press("Control+K");
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await expect(palette).toBeVisible();
      await video.click(page.locator("#palette-input"));
      const target = PALETTE_THEME[scheme];
      await page.locator("#palette-input").pressSequentially(target.query, { delay: 70 });
      if (target.switchTo) {
        const option = page.locator("#palette-listbox .palette-option", { hasText: target.switchTo.option }).first();
        await expect(option).toBeVisible();
        await video.pause(500);
        await video.click(option);
        await expect(palette).toBeHidden();
        await expect(page.locator("html")).toHaveAttribute("data-theme", target.switchTo.id);
      } else {
        await expect(page.locator("#palette-listbox .palette-option").first()).toBeVisible();
        await video.pause(1200);
        await page.keyboard.press("Escape");
        await expect(palette).toBeHidden();
      }
      await video.pause(1000);

      // 9 — Closing card.
      await video.endCard({
        title: "Schaltpult",
        tagline: "AI coding agents as chat, in VS Code or your browser.",
      }, 3200);
      const result = await video.stop();
      stopped = true;
      console.log(`[videos] webapp/${scheme}: ${result.path} (${Math.round(result.bytes / 1024)} KiB)`);
    } finally {
      if (!stopped) await video.stop().catch(() => {});
    }
  } finally {
    await session.dispose();
  }
});
