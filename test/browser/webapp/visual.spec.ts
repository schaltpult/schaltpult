// Stage 8: visual regression for the refreshed standalone webapp. Four
// parameterisations (Mocha/Latte × 1440/390) capture the same six states.
// The baselines are deliberately kept local and uncommitted (user decision):
// a normal run skips when they are absent instead of writing new ones.
import { VISUAL_AGENT_NAME } from "../support/agents.js";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openProject, startAgent } from "./support/openChat";
import { startServerWith, test, tempDir } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { ROOT_TIMELINE, scrollRowToTop as scrollTimelineRowToTop } from "./support/timelineScroll";
import { MEDIUM } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: MEDIUM });

const AGENT = join(process.cwd(), "test/browser/webapp/support/visualAgent.ts");
/** Clock start; the pinned pause is one minute later so `pauseAt` moves forward. */
const CLOCK_START = new Date("2026-11-28T12:00:00.000Z");
const CLOCK_PAUSED = new Date("2026-11-28T12:01:00.000Z");
/** Seed `lastOpenedAt`: six minutes before the paused clock ("6m ago"). */
const RECENT_OPENED = "2026-11-28T11:55:00.000Z";
/** Seeded project id doubles as the visible switcher name (the shell shows the id). */
const PROJECT_ID = "demo-project";
const PROJECT_NAME = "demo-project";

const STATES = [
  "01-first-load",
  "02-projects-drawer",
  "03-launcher",
  "04-chat-turn",
  "05-tool-diff",
  "06-files",
] as const;

type Scheme = "mocha" | "latte";
type Metrics = "1440x900" | "390x844";
type State = (typeof STATES)[number];

const VIEWPORTS: Record<Metrics, { width: number; height: number }> = {
  "1440x900": { width: 1440, height: 900 },
  "390x844": { width: 390, height: 844 },
};

/**
 * Per state, only what is both variable and actually visible: absolute temp
 * paths, the agent's absolute executable, relative "last opened" labels and
 * the elapsed clock. Masking an element that a drawer/overlay hides would
 * paint the mask over the overlay (Playwright masks are not occlusion-aware),
 * so narrow viewports mask only their own surface.
 */
function maskedSelectors(state: State, metrics: Metrics): string[] {
  const wide = metrics === "1440x900";
  // E2: relative times are wall-clock facts, never part of the look.
  const rail = wide ? ["#agents-region .row-desc", "#running-region .card-time"] : [];
  switch (state) {
    case "01-first-load":
      return ["#shell-project-path", ".acp-empty-recent-path", ".acp-empty-recent-meta", ...rail];
    case "02-projects-drawer":
      return ["#shell-project-path", "#directory", "#canonical-dir", "[data-role='recents-path']", "[data-role='recents-last-opened']", ".launcher-directory-chip-path", ...rail];
    case "03-launcher":
      return [
        "#shell-project-path",
        ".launcher-directory-chip-path",
        "#launcher-agents .launcher-agent-desc",
        ...rail,
      ];
    case "04-chat-turn":
      return ["#shell-project-path", ".thought-elapsed", ...rail];
    case "05-tool-diff":
      return ["#shell-project-path", "[data-role='row-tool'] .diff-path", ...rail];
    case "06-files":
      // At ≤600px Files is an overlay above the chat; only its own root label
      // is on screen. Wide keeps the chat column and its masked diff path.
      return wide
        ? ["#shell-project-path", "[data-role='row-tool'] .diff-path", "#files-root-label", ...rail]
        : ["#files-root-label"];
  }
}

type Fixture = {
  server: Awaited<ReturnType<typeof startServerWith>>;
  project: string;
  dispose(): Promise<void>;
};

/** A project with a fixed basename plus a pre-seeded catalog record, so the
 * visible project name never depends on the server's random id. */
async function createFixture(): Promise<Fixture> {
  const root = await realpath(await tempDir("acp-visual-root-"));
  const project = join(root, PROJECT_NAME);
  const ctx = await agentServer({
    configPrefix: "acp-visual-config-",
    project,
    projectFiles: {
      "README.md": "# Demo project\n",
      "src/http/client.ts": "export async function fetchJson(url: string) {\n  return fetch(url).then(r => r.json());\n}\n",
      "src/http/retry.ts": "export const ATTEMPTS = 5;\n",
    },
    prepareState: async (stateDir) => {
      await writeFile(join(stateDir, "projects.json"), JSON.stringify({
        version: 1,
        projects: [{
          id: PROJECT_ID,
          displayName: PROJECT_NAME,
          chosenPath: project,
          canonicalDir: project,
          createdAt: RECENT_OPENED,
          lastOpenedAt: RECENT_OPENED,
        }],
      }));
    },
    agents: [{
      key: "smoke",
      displayName: VISUAL_AGENT_NAME,
      args: [AGENT],
      // The agent is a .ts entry point: keep Node's own warnings out of the
      // transcript so the stderr run is empty and deterministic.
      env: { NODE_NO_WARNINGS: "1" },
    }],
  });
  return {
    server: ctx.server,
    project: ctx.project,
    async dispose() {
      await ctx.dispose();
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function openApp(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url);
  // The paused clock gives every capture the same `Date.now`; move it forward
  // first so `pauseAt` is never asked for a past instant.
  await context.clock.pauseAt(CLOCK_PAUSED);
  await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
  return page;
}

/** Park the pointer and drop focus so no hover/focus ring depends on how a
 * state was reached; wait for the bundled fonts before every capture. */
async function settle(page: Page): Promise<void> {
  await page.mouse.move(2, 2);
  await page.evaluate(async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await document.fonts.ready;
  });
}

async function screenshot(page: Page, scheme: Scheme, metrics: Metrics, state: State): Promise<void> {
  await settle(page);
  await expect(page).toHaveScreenshot(`${scheme}-${metrics}-${state}.png`, {
    maxDiffPixelRatio: 0.01,
    animations: "disabled",
    caret: "hide",
    mask: maskedSelectors(state, metrics).map(selector => page.locator(selector)),
  });
}

/** Put a transcript row at the top of the scroller. */
async function scrollRowToTop(page: Page, rowSelector: string): Promise<void> {
  const index = await page.evaluate(({ selector, timelineSelector }) => {
    const timeline = document.querySelector(timelineSelector) as HTMLElement;
    const rows = (Array.from(timeline.children) as HTMLElement[]).filter(row => row.dataset.id);
    return rows.findIndex(row => row.matches(selector));
  }, { selector: rowSelector, timelineSelector: ROOT_TIMELINE });
  if (index < 0) throw new Error(`no timeline row matches ${rowSelector}`);
  await scrollTimelineRowToTop(page, ROOT_TIMELINE, index);
}

for (const scheme of ["mocha", "latte"] as const) {
  for (const metrics of ["1440x900", "390x844"] as const) {
    test(`visual ${scheme} ${metrics}`, async ({ browser }) => {
      const updateMode = test.info().config.updateSnapshots;
      const missing = STATES.filter(state =>
        !existsSync(test.info().snapshotPath(`${scheme}-${metrics}-${state}.png`, { kind: "screenshot" })));
      test.skip(
        missing.length > 0 && (updateMode === "default" || updateMode === "none"),
        `visual baselines not present (kept local, uncommitted): ${missing[0]}`,
      );

      const fixture = await createFixture();
      let context: BrowserContext | undefined;
      try {
        context = await browser.newContext({
          viewport: VIEWPORTS[metrics],
          colorScheme: scheme === "latte" ? "light" : "dark",
          locale: "en-US",
          timezoneId: "UTC",
        });
        await context.clock.install({ time: CLOCK_START });
        if (scheme === "latte") {
          await context.addInitScript(() => {
            try { localStorage.setItem("schaltpult.theme", "latte"); } catch { /* about:blank */ }
          });
        }
        const page = await openApp(context, fixture.server.url);

        // The catalog lands after the app is authorized; wait for its recent
        // row so the first frame never shows a loading body. (The rail keeps
        // its "Loading" copy until a project is bound — there is no overview
        // snapshot before a selection.)
        await expect(page.locator("[data-role='chat-empty-recent']")).toHaveCount(1);
        await screenshot(page, scheme, metrics, "01-first-load");

        // Select the seeded project; openProject opens the drawer itself and
        // the catalog reuses the fixed id and name. The drawer therefore shows
        // the bound project rather than the no-project surface behind it.
        await openProject(page, fixture.server.url, fixture.project);
        // R2-7 (F7): a successful open lands on the launcher and closes the
        // drawer; reopen it for the drawer frame.
        await page.locator("#projects-toggle").click();
        await expect(page.locator("#shell-drawer")).toBeVisible();
        await expect(page.locator("#recents [data-project-id]")).toHaveCount(1);
        await screenshot(page, scheme, metrics, "02-projects-drawer");

        await page.locator("#shell-drawer-close").click();
        await page.locator("#new-conversation").click();
        await expect(page.locator("[data-role='launcher']")).toBeVisible();
        await page.locator("#launcher-agent").selectOption("smoke");
        await expect(page.locator("[data-role='launcher-directory-chip']")).toBeVisible();
        await screenshot(page, scheme, metrics, "03-launcher");

        await startAgent(page, "smoke");
        const composer = page.locator(".composer textarea");
        await composer.fill("Harden the retry logic in the http client");
        await composer.press("Enter");
        // Idle again: the composer action is Send, never Stop/Cancelling.
        await expect(page.locator(".composer [data-role='composer-btn'][data-action='send']")).toBeVisible({ timeout: 30_000 });
        await expect(page.getByText("One test still fails", { exact: false })).toBeVisible();
        // No stderr run: the fixture agent must not leak Node's own warnings.
        await expect(page.locator(".row.stderr")).toHaveCount(0);
        await scrollRowToTop(page, "[data-role='row-user']");
        await expect(page.locator(".jump-to-latest")).toBeVisible();
        await screenshot(page, scheme, metrics, "04-chat-turn");

        const edit = page.locator("[data-role='row-tool'][data-tool-call-id='visual-edit']");
        await edit.locator("[data-role='tool-toggle']").click();
        await expect(edit.locator(".diff-unified")).toBeVisible();
        await scrollRowToTop(page, "[data-role='row-tool'][data-tool-call-id='visual-edit']");
        await screenshot(page, scheme, metrics, "05-tool-diff");

        // At ≤600px the header Files control is replaced by the rail strip icon.
        const filesToggle = page.locator("#files-toggle");
        if (await filesToggle.isVisible()) await filesToggle.click();
        else await page.locator("#strip-files").click();
        await expect(page.locator("#files-region")).toBeVisible();
        await expect(page.locator("#files-tree [role='treeitem']").first()).toBeVisible();
        await screenshot(page, scheme, metrics, "06-files");
      } finally {
        await context?.close().catch(() => {});
        await fixture.dispose();
      }
    });
  }
}
