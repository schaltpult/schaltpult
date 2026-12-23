// Shared real-server fixture for the web app screenshot generators
// (webapp.shot.ts, mobile.shot.ts): a temp demo project, agent catalog,
// state dir and an authorized browser context with the theme preset and a
// frozen clock. Run through `npm run screenshots:*`.
import { expect, type Browser, type BrowserContext, type Cookie, type Locator, type Page } from "@playwright/test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startServerWith } from "../../test/browser/webapp/support/serverHarness";
import { launchAgent, openProject } from "../../test/browser/webapp/support/openChat";
import { DEMO_AGENT, OTHER_PROJECT_NAME, PROJECT_NAME, OTHER_PROMPT, writeDemoProject, type Scheme, type Viewport } from "./shared";

/** Shifts the server's wall clock to CLOCK_START (see fixedClock.mjs). */
const FIXED_CLOCK = pathToFileURL(join(process.cwd(), "scripts/screenshots/fixedClock.mjs")).href;

const THEME: Record<Scheme, string> = { dark: "mocha", light: "latte" };
/** Frozen browser clock: relative labels ("6m ago") render the same every run. */
const CLOCK_START = new Date("2026-12-01T12:00:00.000Z");
/** The pause lands one minute later so `pauseAt` always moves forward. */
const CLOCK_PAUSED = new Date("2026-12-01T12:01:00.000Z");
const OPENED_AT = "2026-12-01T11:55:00.000Z";

export type WebappGalleryOptions = {
  scheme: Scheme;
  viewport: Viewport;
  deviceScaleFactor?: number;
  isMobile?: boolean;
  hasTouch?: boolean;
  /** Extra env for the demo agent (the video generator sets pacing here). */
  demoEnv?: Record<string, string>;
  /** Screenshots freeze the clock; videos need timers and rAF to keep running. */
  freezeClock?: boolean;
  /** Replace the document viewport meta (mobile video records 1080x1920 at a 360x640 layout). */
  viewportMeta?: string;
};

export type WebappGallerySession = {
  context: BrowserContext;
  page: Page;
  root: string;
  project: string;
  stateDir: string;
  url: string;
  dispose(): Promise<void>;
};

type PageOptions = Omit<WebappGalleryOptions, "demoEnv">;

/** A browser context with the theme preset, on `url`. */
async function openPage(browser: Browser, url: string, options: PageOptions, cookies: Cookie[] = []): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: options.viewport,
    ...(options.deviceScaleFactor !== undefined ? { deviceScaleFactor: options.deviceScaleFactor } : {}),
    ...(options.isMobile ? { isMobile: true } : {}),
    ...(options.hasTouch ? { hasTouch: true } : {}),
    colorScheme: options.scheme,
    locale: "en-US",
    timezoneId: "UTC",
  });
  try {
    await context.addCookies(cookies);
    await context.addInitScript(theme => {
      try { localStorage.setItem("schaltpult.theme", theme); } catch { /* about:blank */ }
    }, THEME[options.scheme]);
    await context.clock.install({ time: CLOCK_START });
    const page = await context.newPage();
    await page.goto(url);
    if (options.viewportMeta !== undefined) {
      await page.evaluate(meta => document.querySelector('meta[name="viewport"]')?.setAttribute("content", meta), options.viewportMeta);
    }
    return { context, page };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}

/** Another device on the server of `session`, signed in with the same session. */
export async function joinWebappGallery(browser: Browser, session: WebappGallerySession, options: PageOptions): Promise<{ context: BrowserContext; page: Page }> {
  const joined = await openPage(browser, new URL(session.url).origin, options, await session.context.cookies());
  await expect(joined.page.locator("#app")).toHaveAttribute("data-state", "authorized");
  return joined;
}

/** A second project, opened in another window that closes again, whose agent
 * waits for an answer. Returns its card in the session's page. */
export async function startOtherProject(browser: Browser, session: WebappGallerySession, options: PageOptions, frozen = true): Promise<Locator> {
  const directory = join(session.root, OTHER_PROJECT_NAME);
  await writeDemoProject(directory);
  const { context, page } = await joinWebappGallery(browser, session, options);
  try {
    await openProject(page, new URL(session.url).origin, directory);
    await launchAgent(page, "demo");
    // Permission to run an agent counts for one project.
    await page.getByRole("button", { name: "Accept", exact: true }).click({ timeout: 15_000 });
    const composer = page.locator("textarea[data-role='composer-input']");
    await expect(composer).toBeEditable({ timeout: 15_000 });
    await composer.fill(OTHER_PROMPT);
    await composer.press("Enter");
    await expect(page.locator("#app .permission-card").first()).toBeVisible({ timeout: 30_000 });
  } finally {
    await context.close();
  }
  const card = session.page.locator("#running-region .other-card a.card-main").first();
  // A frozen clock moves on until the card shows the question.
  await expect(async () => {
    if (frozen) await session.page.clock.runFor(200);
    await expect(card).toContainText("Needs input", { timeout: 100 });
  }).toPass({ timeout: 15_000 });
  return card;
}

/** `go` leads to the second project. A frozen clock moves on until it is there. */
export async function goToOtherProject(session: WebappGallerySession, go: () => Promise<void>, frozen = true): Promise<void> {
  const { page } = session;
  await go();
  await expect(async () => {
    if (frozen) await page.clock.runFor(200);
    await expect(page.locator("#shell-project-name")).toHaveText(OTHER_PROJECT_NAME, { timeout: 100 });
    await expect(page.locator("[data-opening]")).toHaveCount(0, { timeout: 100 });
  }).toPass({ timeout: 20_000 });
}

/** Start the demo server and open an authorized, theme-preset page at `viewport`. */
export async function openWebappGallery(browser: Browser, options: WebappGalleryOptions): Promise<WebappGallerySession> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "schaltpult-shots-")));
  const project = join(root, PROJECT_NAME);
  await writeDemoProject(project);
  const configPath = join(root, "agents.json");
  await writeFile(configPath, JSON.stringify({
    demo: { command: process.execPath, args: [DEMO_AGENT], displayName: "Demo Agent", env: { NODE_NO_WARNINGS: "1", ...options.demoEnv }, hiddenOptions: ["busy_prompt"] },
    // Generic second agent so gallery captures show more than one entry.
    "demo-agent": { command: "demo-agent", args: ["--acp"], displayName: "ACP Agent", hiddenOptions: ["busy_prompt"] },
  }));
  const stateDir = join(root, "state");
  await mkdir(stateDir);
  await writeFile(join(stateDir, "projects.json"), JSON.stringify({
    version: 1,
    projects: [{ id: PROJECT_NAME, displayName: PROJECT_NAME, chosenPath: project, canonicalDir: project, createdAt: OPENED_AT, lastOpenedAt: OPENED_AT }],
  }));
  const server = await startServerWith({
    env: { SCHALTPULT_CONFIG: configPath, SCHALTPULT_SHOTS_CLOCK: CLOCK_START.toISOString(), NODE_OPTIONS: `--import=${FIXED_CLOCK}` },
    stateDir,
  });
  let context: BrowserContext | undefined;
  const dispose = async (): Promise<void> => {
    await context?.close().catch(() => {});
    await server.dispose();
    await rm(root, { recursive: true, force: true });
  };
  try {
    let page: Page;
    ({ context, page } = await openPage(browser, server.url, options));
    if (options.freezeClock !== false) await context.clock.pauseAt(CLOCK_PAUSED);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(page.locator("[data-role='chat-empty-recent']")).toHaveCount(1);
    // No project yet, so the running-agents list never loads: drop its placeholder line.
    await page.locator(".overview-empty").evaluateAll(nodes => nodes.forEach(node => { node.textContent = ""; }));
    return { context, page, root, project, stateDir, url: server.url, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
