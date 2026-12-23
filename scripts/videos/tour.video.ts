// Website demo video: one live chat on three screens, recorded once in
// Catppuccin Mocha (dark) and once in Latte (light). A task starts in the
// browser, its permission request is answered on the phone, and the terminal
// client finishes it. All three are real clients of one real server.
// Also writes the picture that the player shows before the clip loads.
// Run: npm run videos:tour (needs `npm run build:webapp` and `npm run build:tui`).
import { expect, type Page } from "@playwright/test";
import { test } from "../../test/browser/webapp/support/serverHarness";
import { FIRST_PROMPT, MOBILE_VIEWPORT, SECOND_PROMPT, VIEWPORT } from "../screenshots/shared";
import { KEYS, openTuiGallery } from "../screenshots/tuiSession";
import { joinWebappGallery, openWebappGallery } from "../screenshots/webappSession";
import { installScrubber } from "./scrubber";
import { openStage } from "./stage";
import { startVideo, videoPath } from "./video";

const PHONE_FRAME = { width: 540, height: 960 } as const;
const LAST_PROMPT = "Run the tests again";
const LAST_ANSWER = "All 42 tests pass";

async function openProject(page: Page): Promise<void> {
  if (!await page.locator("#recents li[data-project-id] .open-recent").isVisible()) await page.locator("#projects-toggle").click();
  await page.locator("#recents li[data-project-id] .open-recent").click();
  await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
}

for (const scheme of ["dark", "light"] as const) test(`tour video (${scheme})`, async ({ browser }) => {
  test.setTimeout(240_000);
  const session = await openWebappGallery(browser, {
    scheme,
    viewport: VIEWPORT,
    // Lay out at 1280x720: the text stays readable when the window is small.
    isMobile: true,
    viewportMeta: "width=1280, initial-scale=1.5",
    demoEnv: { DEMO_PACE_MS: "380" },
    freezeClock: false,
  });
  const disposers: Array<() => Promise<unknown>> = [() => session.dispose()];
  try {
    const desktop = session.page;
    await installScrubber(desktop, session.root);

    // Off camera: the project is open and the agent is allowed to run.
    await openProject(desktop);
    await desktop.locator("#new-conversation").click();
    await desktop.locator(".launcher-agent[data-agent-key='demo']").click();
    await desktop.locator("#launcher-start").click();
    await desktop.locator("#app .consent .btn-primary").click();
    const composer = desktop.locator("textarea[data-role='composer-input']");
    await expect(composer).toBeEditable({ timeout: 15_000 });

    const phoneClient = await joinWebappGallery(browser, session, {
      scheme, viewport: MOBILE_VIEWPORT, deviceScaleFactor: 1, isMobile: true, hasTouch: true,
      viewportMeta: "width=360, initial-scale=3", freezeClock: false,
    });
    disposers.unshift(() => phoneClient.context.close());
    const phone = phoneClient.page;
    await installScrubber(phone, session.root);
    await openProject(phone);

    const terminal = await openTuiGallery(browser, { scheme, join: session });
    disposers.unshift(() => terminal.dispose());

    const stage = await openStage(browser, scheme);
    disposers.unshift(() => stage.dispose());
    await stage.add("desktop", desktop, { size: VIEWPORT, kind: "window", title: "Browser" });
    await stage.add("phone", phone, { size: PHONE_FRAME, kind: "phone" });
    await stage.add("terminal", terminal.page, { size: VIEWPORT, kind: "window", title: "Terminal" });
    await stage.arrange({ desktop: { x: 180, y: 28, width: 1560, front: true } }, { instant: true });
    await stage.page.waitForTimeout(500);

    const video = await startVideo(stage.page, "tour", scheme);
    let stopped = false;
    try {
      // 1: the task starts in the browser.
      await stage.caption("Start a task in the browser");
      await video.pause(700);
      await video.click(composer, { at: await stage.point("desktop", composer) });
      await composer.pressSequentially(FIRST_PROMPT, { delay: 28 });
      await video.pause(200);
      await composer.press("Enter");
      await expect(desktop.getByText("One test still fails", { exact: false })).toBeVisible({ timeout: 30_000 });
      await video.pause(1100);
      await composer.pressSequentially(SECOND_PROMPT, { delay: 28 });
      await composer.press("Enter");
      await expect(desktop.locator("#app .permission-card").first()).toBeVisible({ timeout: 30_000 });
      await video.pause(700);

      // 2: the phone shows the same request; its answer reaches the browser.
      const allow = phone.locator("#app .permission-card .opts button.opt-allow").first();
      await expect(allow).toBeVisible({ timeout: 15_000 });
      await stage.caption("Approve the edit from your phone");
      await stage.arrange({ desktop: { x: 60, y: 140, width: 1200 }, phone: { x: 1350, y: 24, width: 496, front: true } });
      await video.pause(1500);
      await video.click(allow, { at: await stage.point("phone", allow), touch: true });
      await expect(phone.getByText("Updating the test now.", { exact: false })).toBeVisible({ timeout: 20_000 });
      await expect(desktop.getByText("Updating the test now.", { exact: false })).toBeVisible();
      await video.pause(1500);

      // 3: the terminal has the whole chat and goes on with it.
      await stage.caption("Finish in the terminal");
      await stage.arrange({ terminal: { x: 180, y: 28, width: 1560, front: true } });
      await video.pause(900);
      const box = terminal.text().split("\n").findLastIndex(line => line.includes("────")) - 1;
      const input = await terminal.mark(60, box);
      await video.click(input, { at: await stage.point("terminal", input) });
      await terminal.type(LAST_PROMPT, 40);
      await video.pause(250);
      terminal.press(KEYS.enter);
      await terminal.waitFor(LAST_ANSWER, 20_000);
      await video.pause(1500);

      // 4: all three show the same end.
      await expect(desktop.getByText(LAST_ANSWER, { exact: false })).toBeVisible();
      await expect(phone.getByText(LAST_ANSWER, { exact: false })).toBeVisible();
      await stage.caption("One chat. The agent never stopped running.");
      await stage.arrange({
        desktop: { x: 50, y: 40, width: 1020 },
        terminal: { x: 470, y: 330, width: 1000, front: true },
        phone: { x: 1505, y: 170, width: 376, front: true },
      });
      await video.pause(600);
      await stage.page.screenshot({ path: videoPath("tour", scheme).replace(/webm$/, "png") });
      await video.pause(2200);

      await video.endCard({ title: "Schaltpult", tagline: "Your coding agents, on every screen you use." }, 3000);
      const result = await video.stop();
      stopped = true;
      console.log(`[videos] tour/${scheme}: ${result.path} (${Math.round(result.bytes / 1024)} KiB)`);
    } finally {
      if (!stopped) await video.stop().catch(() => {});
    }
  } finally {
    for (const dispose of disposers) await dispose();
  }
});
