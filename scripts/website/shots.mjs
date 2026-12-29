// Visual and smoke check of the built docs site: serves website/dist through
// `astro preview`, saves dark and light screenshots (1440x900 viewport, plus a
// full-page shot of the landing page and a 390px phone shot of it) into
// temp/website-shots/ (gitignored), and reports console/page errors.
// Run: npm run website:shots (the pre-step builds the site first).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const ROOT = process.cwd();
const DIST = join(ROOT, "website/dist");
const OUT = join(ROOT, "temp/website-shots");
const ASTRO = join(ROOT, "website/node_modules/astro/bin/astro.mjs");

/** Target pages; the first one also gets the full-page and phone captures. */
export const PAGES = [
  { path: "/", slug: "landing", fullPage: true, phone: true },
  { path: "/tutorials/webapp/", slug: "tutorials-webapp" },
  { path: "/gallery/webapp/", slug: "gallery-webapp", gallery: true },
  { path: "/reference/configuration/", slug: "reference-configuration" },
  { path: "/faq/", slug: "faq" },
];

/** Selectors the gallery lightbox interaction depends on. */
export const GALLERY_HOOKS = {
  open: ".gallery-open",
  dialog: "[data-shot-dialog]",
  heading: "[data-shot-heading]",
  next: "[data-shot-next]",
};

/** Starlight's theme picker in the site header. */
export const THEME_HOOK = "starlight-theme-select select";

/** Selectors the landing page demo interactions depend on. */
export const LANDING_HOOKS = {
  demoVideo: "[data-demo-video]",
  videoTab: "[data-video-tab]",
  videoPlay: "[data-video-play]",
  liveDemo: "[data-live-demo]",
  liveScreen: "[data-screen]",
  liveFoot: "[data-foot]",
  liveAction: "[data-action]",
  liveStatus: "[data-status]",
  liveReset: "[data-reset]",
};

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function startPreview() {
  const port = await freePort();
  const child = spawn(process.execPath, [ASTRO, "preview", "--root", "website", "--host", "127.0.0.1", "--port", String(port)], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`astro preview exited early:\n${output}`);
    try {
      const response = await fetch(`${base}/`);
      if (response.ok) break;
    } catch {
      // not ready yet
    }
    if (Date.now() > deadline) {
      child.kill();
      throw new Error(`astro preview did not become ready:\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return {
    base,
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      await new Promise((resolve) => {
        const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 3000);
        child.once("exit", () => { clearTimeout(timer); resolve(); });
      });
    },
  };
}

function watchErrors(page, label) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(`${label}: page error: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`${label}: console error: ${message.text()}`);
  });
  return errors;
}

async function exerciseGallery(page, label) {
  const open = page.locator(GALLERY_HOOKS.open).first();
  if (await open.count() === 0) return;
  await open.click();
  const dialog = page.locator(GALLERY_HOOKS.dialog);
  await dialog.waitFor({ state: "visible" });
  const heading = dialog.locator(GALLERY_HOOKS.heading);
  const first = await heading.textContent();
  await dialog.locator(GALLERY_HOOKS.next).click();
  const second = await heading.textContent();
  if (first === second) throw new Error(`${label}: gallery next did not change the screenshot`);
  await dialog.locator('button[value="close"]').click();
  await dialog.waitFor({ state: "hidden" });
}

async function exerciseTheme(page, label) {
  const select = page.locator(THEME_HOOK);
  if (await select.count() === 0) return;
  await select.selectOption("light");
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  await select.selectOption("dark");
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  if (await page.evaluate(() => document.documentElement.dataset.theme) !== "dark") {
    throw new Error(`${label}: theme toggle did not change data-theme`);
  }
}

/** Exercise the landing page's DemoVideo tabs/play and LiveDemo state changes. */
export async function exerciseLandingDemo(page, label) {
  const fail = (message) => { throw new Error(`${label}: landing demo: ${message}`); };
  const waitState = async (selector, state) => {
    try {
      await page.waitForFunction(
        ({ selector, state }) => document.querySelector(selector)?.getAttribute("data-state") === state,
        { selector, state },
        { timeout: 5000 },
      );
    } catch {
      fail(`live demo did not reach state ${state}`);
    }
  };

  const videoRoot = page.locator(LANDING_HOOKS.demoVideo).first();
  if (await videoRoot.count() === 0) fail("demo video is missing");
  await videoRoot.scrollIntoViewIfNeeded();
  const tabs = videoRoot.locator(LANDING_HOOKS.videoTab);
  if (await tabs.count() < 2) fail("demo video has fewer than two clip tabs");
  const player = videoRoot.locator("video");
  const playButton = videoRoot.locator(LANDING_HOOKS.videoPlay);
  const firstTab = tabs.first();
  const secondTab = tabs.nth(1);
  const firstLabel = await firstTab.getAttribute("data-label");
  const secondLabel = await secondTab.getAttribute("data-label");
  if (!firstLabel || !secondLabel || firstLabel === secondLabel) fail("demo video clip labels are missing or equal");
  if (await player.getAttribute("aria-label") !== firstLabel) fail("demo video does not start on its first clip");

  await secondTab.click();
  if (await secondTab.getAttribute("aria-pressed") !== "true" || await firstTab.getAttribute("aria-pressed") !== "false") {
    fail("video tab toggle did not switch aria-pressed");
  }
  if (await player.getAttribute("aria-label") !== secondLabel) fail("video tab toggle did not switch the clip label");

  await playButton.click();
  try {
    await page.waitForFunction(
      (selector) => {
        const root = document.querySelector(selector);
        const video = root?.querySelector("video");
        const play = root?.querySelector("[data-video-play]");
        return video instanceof HTMLVideoElement && video.controls
          && play instanceof HTMLElement && play.hidden
          && (video.getAttribute("src") ?? "").length > 0;
      },
      LANDING_HOOKS.demoVideo,
      { timeout: 5000 },
    );
  } catch {
    fail("play did not hand over to the video element");
  }
  const expectedSrc = await page.evaluate(({ selector, index, attr }) => {
    const root = document.querySelector(selector);
    return root?.querySelectorAll("[data-video-tab]")[index]?.getAttribute(attr) ?? null;
  }, {
    selector: LANDING_HOOKS.demoVideo,
    index: 1,
    attr: await page.evaluate(() => document.documentElement.dataset.theme === "light" ? "data-src-light" : "data-src-dark"),
  });
  if (!expectedSrc || await player.getAttribute("src") !== expectedSrc) fail("play did not load the chosen clip");

  await firstTab.click();
  try {
    await page.waitForFunction(
      (selector) => {
        const root = document.querySelector(selector);
        const video = root?.querySelector("video");
        const play = root?.querySelector("[data-video-play]");
        return video instanceof HTMLVideoElement && !video.controls
          && play instanceof HTMLElement && !play.hidden
          && !video.hasAttribute("src");
      },
      LANDING_HOOKS.demoVideo,
      { timeout: 5000 },
    );
  } catch {
    fail("switching clips did not return to the poster and play button");
  }

  const liveRoot = page.locator(LANDING_HOOKS.liveDemo).first();
  if (await liveRoot.count() === 0) fail("live demo is missing");
  await liveRoot.scrollIntoViewIfNeeded();
  const initial = await liveRoot.getAttribute("data-state");
  if (!initial) fail("live demo has no initial state");
  const answer = liveRoot.locator('[data-screen="browser"] [data-action="allow"]');
  if (await answer.count() === 0) fail("live demo has no answer action");
  await answer.click();
  await waitState(LANDING_HOOKS.liveDemo, "resuming");
  const statuses = await liveRoot.locator(LANDING_HOOKS.liveStatus).allTextContents();
  if (statuses.length === 0 || statuses.some((status) => status !== statuses[0])) {
    fail("answer did not update every screen's status");
  }
  await liveRoot.locator(LANDING_HOOKS.liveReset).click();
  await waitState(LANDING_HOOKS.liveDemo, initial);
}

async function main() {
  if (!existsSync(join(DIST, "index.html"))) {
    console.error("website/dist is missing: run npm run website:shots (or npm run build:website first)");
    process.exit(1);
  }
  if (!existsSync(ASTRO)) {
    console.error("website dependencies are missing: run npm --prefix website ci");
    process.exit(1);
  }

  const preview = await startPreview();
  const errors = [];
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const scheme of ["dark", "light"]) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, reducedMotion: "reduce" });
      const page = await context.newPage();
      const pageErrors = watchErrors(page, `${scheme} desktop`);
      for (const target of PAGES) {
        await page.goto(preview.base + target.path, { waitUntil: "load" });
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: join(OUT, `${target.slug}-${scheme}.png`) });
        if (target.fullPage) await page.screenshot({ path: join(OUT, `${target.slug}-full-${scheme}.png`), fullPage: true });
        if (target.gallery) await exerciseGallery(page, `${scheme} ${target.path}`);
        if (target.path === "/") await exerciseLandingDemo(page, `${scheme} ${target.path}`);
      }
      errors.push(...pageErrors);
      await context.close();
      for (const target of PAGES.filter((entry) => entry.phone)) {
        const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme, reducedMotion: "reduce" });
        const mobile = await phone.newPage();
        const phoneErrors = watchErrors(mobile, `${scheme} phone`);
        await mobile.goto(preview.base + target.path, { waitUntil: "load" });
        await mobile.evaluate(() => document.fonts.ready);
        await mobile.screenshot({ path: join(OUT, `${target.slug}-390-${scheme}.png`), fullPage: true });
        errors.push(...phoneErrors);
        await phone.close();
      }
    }
    // The theme picker needs its own context so it does not affect the captures.
    const interaction = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const page = await interaction.newPage();
    const interactionErrors = watchErrors(page, "theme toggle");
    await page.goto(preview.base + "/", { waitUntil: "load" });
    await exerciseTheme(page, "theme toggle");
    errors.push(...interactionErrors);
    await interaction.close();
    if (errors.length > 0) {
      throw new Error(`page errors:\n${errors.join("\n")}`);
    }
    console.log(`[website-shots] wrote ${OUT}`);
  } finally {
    await browser.close();
    await preview.stop();
  }
}

const invoked = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) void main();
