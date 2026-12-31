// Shared pieces of the website screenshot generators (webapp.shot.ts,
// mobile.shot.ts, vscode.shot.ts, tui.shot.ts): output layout, manifest writer and the demo project.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Frame, Locator, Page } from "@playwright/test";
import type { MediaSurface } from "../lib/siteMedia.mjs";
import {
  manifestPath,
  shotPath as siteShotPath,
  tutorialsDocsDir as siteTutorialsDocsDir,
  videoPath as siteVideoPath,
  videoPosterPath as siteVideoPosterPath,
} from "../lib/siteLayout.mjs";

export const VIEWPORT = { width: 1920, height: 1080 } as const;
/** Phone gallery frame: a 360x640 CSS viewport scaled 3x, like a phone. */
export const MOBILE_VIEWPORT = { width: 1080, height: 1920 } as const;
export const MOBILE_CSS_VIEWPORT = { width: 360, height: 640 } as const;
export const MOBILE_SCALE = 3;
export const DEMO_AGENT = join(process.cwd(), "scripts/screenshots/demoAgent.ts");
export const PROJECT_NAME = "demo-project";
/** The project beside it in the scenes with several projects. */
export const OTHER_PROJECT_NAME = "web-shop";
export const FIRST_PROMPT = "Harden the retry logic in the http client";
export const SECOND_PROMPT = "Yes, update the test";
/** The demo agent asks for a permission at once for this. */
export const OTHER_PROMPT = "Update the retry test for the new delays";
/** Holds a turn with a running subagent, for the sidebar screenshot. */
export const SIDEBAR_PROMPT = "Run the release build and check the changelog";
/** Messages sent while that turn runs. */
export const SIDEBAR_QUEUED = ["Also update the CHANGELOG", "Add a retry test"] as const;

/** `SHOTS_ONLY=05-diff,06-files` takes only these; the scene still runs whole. */
export function wantsShot(id: string): boolean {
  const only = process.env.SHOTS_ONLY;
  return only === undefined || only === "" || only.split(",").includes(id);
}

export type Surface = MediaSurface;
export type Scheme = "dark" | "light";
export type ShotCollection = "screenshots" | "tutorials";

/** Frozen clock for every screenshot/video harness (see fixedClock.mjs). */
export const SHOTS_CLOCK_ISO = "2026-12-01T12:00:00.000Z";
export const SHOTS_CLOCK = new Date(SHOTS_CLOCK_ISO);
/** The pause lands one minute later so `pauseAt` always moves forward. */
export const SHOTS_CLOCK_PAUSED = new Date("2026-12-01T12:01:00.000Z");
export const OPENED_AT = "2026-12-01T11:55:00.000Z";

export function fixedClockHref(root = process.cwd()): string {
  return pathToFileURL(join(root, "scripts/screenshots/fixedClock.mjs")).href;
}

/** The saved-project entry shared by the webapp and terminal fixtures. */
export function projectEntry(project: string): Record<string, string> {
  return { id: PROJECT_NAME, displayName: PROJECT_NAME, chosenPath: project, canonicalDir: project, createdAt: OPENED_AT, lastOpenedAt: OPENED_AT };
}

export type DemoAgentVariant = "webapp" | "tui";
export type DemoAgentDefinition = {
  command: string;
  args: string[];
  displayName: string;
  env?: Record<string, string>;
  hiddenOptions?: string[];
};

/** Agent catalog for the generators; the terminal variant uses its PATH shim. */
export function demoAgents(demoEnv: Record<string, string> = {}, options: { variant?: DemoAgentVariant } = {}): Record<string, DemoAgentDefinition> {
  if (options.variant === "tui") {
    return {
      demo: { command: "demo-agent", args: ["--acp"], displayName: "Demo Agent", env: demoEnv, hiddenOptions: ["busy_prompt"] },
      other: { command: "acp-agent", args: ["--acp"], displayName: "ACP Agent" },
    };
  }
  return {
    demo: { command: process.execPath, args: [DEMO_AGENT], displayName: "Demo Agent", env: { NODE_NO_WARNINGS: "1", ...demoEnv }, hiddenOptions: ["busy_prompt"] },
    // Generic second agent so gallery captures show more than one entry.
    "demo-agent": { command: "demo-agent", args: ["--acp"], displayName: "ACP Agent", hiddenOptions: ["busy_prompt"] },
  };
}
/** `focus` lists CSS selectors whose union box is cropped into `<id>.focus.png`
 * (the website thumbnail). It is capture-time data only and never written to the manifest. */
export type Shot = { id: string; title: string; caption: string; focus?: readonly string[] };
export type Viewport = { readonly width: number; readonly height: number };

export { manifestPath, siteRoot } from "../lib/siteLayout.mjs";

export function shotPath(surface: Surface, scheme: Scheme, id: string, collection: ShotCollection = "screenshots"): string {
  return siteShotPath(process.cwd(), surface, scheme, id, collection);
}

export function videoPath(surface: Surface | "tour", scheme: Scheme): string {
  return siteVideoPath(process.cwd(), surface, scheme);
}

export function videoPosterPath(surface: Surface | "tour", scheme: Scheme): string {
  return siteVideoPosterPath(process.cwd(), surface, scheme);
}

export function tutorialsDocsDir(): string {
  return siteTutorialsDocsDir(process.cwd());
}

/** The gallery contract: `website/src/data/screenshots/<surface>.json`.
 * No timestamp and rewritten only when its content changes, so an unchanged
 * gallery regenerates without a git diff. */
export async function writeManifest(surface: Surface, shots: readonly Shot[], viewport: Viewport = VIEWPORT): Promise<void> {
  const path = manifestPath(process.cwd(), surface);
  const published = shots.map(({ id, title, caption }) => ({ id, title, caption }));
  const text = `${JSON.stringify({ viewport, shots: published }, null, 2)}\n`;
  if (await readFile(path, "utf8").catch(() => null) === text) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

/** Per-channel difference treated as rendering noise (anti-aliasing). */
const CHANNEL_TOLERANCE = 8;
/** Differing pixels tolerated before a shot counts as changed (0.01% of a 2 MP frame). */
const PIXEL_TOLERANCE = 200;

type PixelDiff = { pixels: number; box: [number, number, number, number] | null };

/** Decode both PNGs in the page (no image deps in node) and count differing pixels. */
async function pixelDiff(page: Page, before: Buffer, after: Buffer): Promise<PixelDiff> {
  return page.evaluate(async ([a, b, tolerance]) => {
    const decode = async (base64: string) => {
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height);
    };
    const [x, y] = await Promise.all([decode(a), decode(b)]);
    if (x.width !== y.width || x.height !== y.height) return { pixels: x.width * x.height, box: null };
    let pixels = 0, left = x.width, top = x.height, right = -1, bottom = -1;
    for (let i = 0; i < x.data.length; i += 4) {
      if (Math.abs(x.data[i] - y.data[i]) > tolerance || Math.abs(x.data[i + 1] - y.data[i + 1]) > tolerance || Math.abs(x.data[i + 2] - y.data[i + 2]) > tolerance) {
        pixels++;
        const px = (i / 4) % x.width, py = Math.floor(i / 4 / x.width);
        left = Math.min(left, px); right = Math.max(right, px); top = Math.min(top, py); bottom = Math.max(bottom, py);
      }
    }
    return { pixels, box: pixels > 0 ? [left, top, right, bottom] as [number, number, number, number] : null };
  }, [before.toString("base64"), after.toString("base64"), CHANNEL_TOLERANCE] as const);
}

/** Write `shot` to `path` only when it differs visibly from the file there. */
async function writeIfChanged(page: Page, path: string, shot: Buffer, label: string): Promise<void> {
  const existing = await readFile(path).catch(() => null);
  if (existing !== null) {
    if (existing.equals(shot)) return;
    const diff = await pixelDiff(page, existing, shot);
    if (diff.pixels <= PIXEL_TOLERANCE) return;
    console.log(`${label}: ${diff.pixels} px changed in ${JSON.stringify(diff.box)}`);
  } else {
    console.log(`${label}: new`);
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, shot);
}

/** Thumbnail aspect (width / height) of the focus crop; the gallery cards are 16:10. */
export const FOCUS_ASPECT = 1.6;
const FOCUS_PADDING = 28;
/** Crops stay readable at ~370px card width: wider or taller targets are cut, not scaled down. */
const FOCUS_MAX_WIDTH = 1120;
const FOCUS_MAX_HEIGHT = FOCUS_MAX_WIDTH / FOCUS_ASPECT;

export type Box = { x: number; y: number; width: number; height: number };

/** Union box of the targets, padded. A target wider than FOCUS_MAX_WIDTH keeps its left edge, one taller
 * than FOCUS_MAX_HEIGHT its top edge; the result is grown to the thumbnail aspect inside the viewport. */
export async function focusClip(targets: readonly Locator[], viewport: Viewport): Promise<Box | null> {
  const boxes: Box[] = [];
  for (const target of targets) {
    const box = await target.first().boundingBox({ timeout: 2_000 }).catch(() => null);
    if (box !== null && box.width > 0 && box.height > 0) boxes.push(box);
  }
  if (boxes.length === 0) return null;
  const left = Math.min(...boxes.map(b => b.x)) - FOCUS_PADDING;
  const top = Math.min(...boxes.map(b => b.y)) - FOCUS_PADDING;
  const right = Math.max(...boxes.map(b => b.x + b.width)) + FOCUS_PADDING;
  const bottom = Math.max(...boxes.map(b => b.y + b.height)) + FOCUS_PADDING;
  const cutY = bottom - top > FOCUS_MAX_HEIGHT;
  let width = Math.min(right - left, FOCUS_MAX_WIDTH);
  let height = Math.min(bottom - top, FOCUS_MAX_HEIGHT);
  if (width / height < FOCUS_ASPECT) width = height * FOCUS_ASPECT; else height = width / FOCUS_ASPECT;
  width = Math.min(width, viewport.width, FOCUS_MAX_WIDTH);
  height = width / FOCUS_ASPECT;
  // Grow to the right: the app's content is left-aligned, so centring would pull in the rail.
  const x = left;
  const y = cutY ? top : (top + bottom) / 2 - height / 2;
  return {
    x: Math.round(Math.min(Math.max(0, x), viewport.width - width)),
    y: Math.round(Math.min(Math.max(0, y), viewport.height - height)),
    width: Math.round(width),
    height: Math.round(height),
  };
}

/** Capture `page` and write the PNG only when it differs visibly from the
 * committed one, so regenerating an unchanged UI leaves git clean. With
 * `focus`, also writes the cropped thumbnail `<id>.focus.png` the same way. */
export async function scrollRowToTop(target: Page | Frame, rowSelector: string, options: { smooth?: boolean } = {}): Promise<void> {
  await target.locator(rowSelector).first().evaluate(async (row, smooth) => {
    const scroller = row.closest("[data-role='timeline']") as HTMLElement | null;
    if (scroller === null) return;
    const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    if (smooth) {
      scroller.scrollTo({ top: Math.max(0, top - 8), behavior: "smooth" });
      await new Promise(resolve => setTimeout(resolve, 450));
    } else {
      scroller.scrollTop = Math.max(0, top - 8);
    }
  }, options.smooth === true);
}

export async function scrollToLatest(target: Page | Frame, options: { smooth?: boolean } = {}): Promise<void> {
  await target.locator("[data-role='timeline']").first().evaluate(async (el, smooth) => {
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      await new Promise(resolve => setTimeout(resolve, 350));
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, options.smooth === true);
}

export async function saveShot(page: Page, surface: Surface, scheme: Scheme, id: string, collection: ShotCollection = "screenshots", focus: readonly Locator[] = []): Promise<void> {
  const path = shotPath(surface, scheme, id, collection);
  const shot = await page.screenshot({ animations: "disabled", caret: "hide" });
  await writeIfChanged(page, path, shot, `[${collection}] ${surface}/${scheme}/${id}`);
  if (focus.length === 0) return;
  const clip = await focusClip(focus, page.viewportSize() ?? VIEWPORT);
  if (clip === null) {
    console.log(`[${collection}] ${surface}/${scheme}/${id}: focus region not found, thumbnail skipped`);
    return;
  }
  await saveFocus(page, surface, scheme, id, collection, clip);
}

export type CapturePageOptions = {
  root: string;
  collection?: ShotCollection;
  focus?: readonly Locator[];
  /** Webapp/mobile only: keep the focused element's focus (command palette). */
  keepFocus?: boolean;
  /** Tutorials collect their captured ids to compare against STEP_IDS. */
  captured?: string[];
};

/** Capture a page with the shared pre-capture scrub/focus/pointer rules. */
export async function capturePage(page: Page, surface: Surface, scheme: Scheme, id: string, options: CapturePageOptions): Promise<void> {
  const { root, collection = "screenshots", focus = [], keepFocus = false, captured } = options;
  if (surface === "vscode") {
    await page.mouse.move(1700, 950);
    await scrubText(page, root);
    for (const frame of page.frames()) {
      if (frame.url().includes("fake.html")) await scrubText(frame, root).catch(() => {});
    }
    await page.waitForTimeout(300);
  } else {
    await page.mouse.move(2, 2);
    await page.evaluate(async blur => {
      if (blur && document.activeElement instanceof HTMLElement) document.activeElement.blur();
      await document.fonts.ready;
    }, !keepFocus);
    await scrubText(page, root);
  }
  await saveShot(page, surface, scheme, id, collection, focus);
  captured?.push(id);
}

/** Write the thumbnail `<id>.focus.png`: the part `clip` of the page. */
export async function saveFocus(page: Page, surface: Surface, scheme: Scheme, id: string, collection: ShotCollection, clip: Box): Promise<void> {
  const crop = await page.screenshot({ animations: "disabled", caret: "hide", clip });
  await writeIfChanged(page, shotPath(surface, scheme, id, collection).replace(/\.png$/, ".focus.png"), crop, `[${collection}] ${surface}/${scheme}/${id}.focus`);
}

/** Git without the settings of whoever makes the pictures. */
function demoGit(project: string, ...args: string[]): void {
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...env } = process.env;
  execFileSync("git", ["-C", project, "-c", "user.name=Demo", "-c", "user.email=demo@example.invalid", ...args], {
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_DATE: OPENED_AT, GIT_COMMITTER_DATE: OPENED_AT },
  });
}

/** What the header shows after `writeDemoChanges`. */
export const DEMO_GIT_COUNTS = "↑1 · 2 changed";

/** What the first turn of the demo agent did, which only says so: the edit it
 * reports, and a file that a command wrote. */
export async function writeDemoChanges(project: string): Promise<void> {
  await writeFile(join(project, "src/http/client.ts"), "import { jitter } from \"./jitter\";\n\nexport async function fetchJson(url: string, attempt = 0) {\n  const delay = Math.min(30_000, 2 ** attempt * 250);\n  await sleep(delay * jitter(attempt));\n  const response = await fetch(url);\n  return response.json();\n}\n\nconst sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));\n");
  await writeFile(join(project, "src/http/jitter.ts"), "/** Parallel clients must not retry at the same moment. */\nexport const jitter = (attempt: number) => (attempt === 0 ? 1 : Math.random());\n");
}

/** A small, realistic project for the agent to "work" on: a git repository, one commit ahead. */
export async function writeDemoProject(project: string): Promise<void> {
  await mkdir(join(project, "src/http"), { recursive: true });
  await mkdir(join(project, "test/http"), { recursive: true });
  await writeFile(join(project, "README.md"), "# Demo project\n\nA tiny HTTP client with retries.\n");
  await writeFile(join(project, "package.json"), `${JSON.stringify({ name: PROJECT_NAME, version: "1.0.0", scripts: { test: "node --test" } }, null, 2)}\n`);
  await writeFile(join(project, "src/http/client.ts"), "export async function fetchJson(url: string) {\n  const delay = 1000;\n  await sleep(delay);\n  const response = await fetch(url);\n  return response.json();\n}\n\nconst sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));\n");
  await writeFile(join(project, "src/http/retry.ts"), "export const ATTEMPTS = 5;\n");
  await writeFile(join(project, "test/http/retry.test.ts"), "import { test } from \"node:test\";\n\ntest(\"retries > caps delay at 30s\", () => {});\n");
  demoGit(project, "init", "-q", "-b", "main");
  demoGit(project, "add", ".");
  demoGit(project, "commit", "-qm", "Add the HTTP client");
  // The branch follows one that nobody fetches.
  demoGit(project, "update-ref", "refs/remotes/origin/main", "HEAD");
  demoGit(project, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
  demoGit(project, "config", "branch.main.remote", "origin");
  demoGit(project, "config", "branch.main.merge", "refs/heads/main");
  demoGit(project, "commit", "-q", "--allow-empty", "-m", "Describe the retries");
}

/** Cosmetic replacements: the temp root reads `~/code`, the node binary + demo script read as one agent command. */
export function scrubPairs(root: string): Array<[string, string]> {
  return [[DEMO_AGENT, "--acp"], [root, "~/code"], [process.execPath, "demo-agent"]];
}

export async function scrubText(target: Page | Frame, root: string): Promise<void> {
  const pairs = scrubPairs(root);
  await target.evaluate(replacements => {
    const swap = (value: string) => replacements.reduce((text, [from, to]) => text.split(from).join(to), value);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const value = text.nodeValue ?? "";
      const next = swap(value);
      if (next !== value) text.nodeValue = next;
    }
    for (const input of Array.from(document.querySelectorAll<HTMLInputElement>("input[type='text'], input:not([type])"))) {
      const next = swap(input.value);
      if (next !== input.value) input.value = next;
    }
  }, pairs);
}
