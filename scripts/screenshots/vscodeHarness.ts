// Real VS Code for the website screenshots: downloads the pinned VS Code through
// @vscode/test-electron (cached in .vscode-test/), packages the current build
// as a VSIX, installs it into a throwaway extensions dir and launches the
// workbench through Playwright's Electron driver. Headless Ozone needs no X
// server; the window is resized to 1920x1080 from the main process.
import { _electron, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath } from "@vscode/test-electron";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEMO_AGENT, VIEWPORT, type Scheme } from "./shared";

const FONTS = join(process.cwd(), "scripts/screenshots/fonts.conf");

/** Child env without the inherited "run Electron as Node" switch. */
function electronEnv(): Record<string, string> {
  const env = { ...process.env, FONTCONFIG_FILE: FONTS } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/** Pinned so window chrome only changes when this is bumped on purpose. */
export const VSCODE_VERSION = "1.150.0";

export async function downloadVsCode(): Promise<string> {
  return downloadAndUnzipVSCode({ version: VSCODE_VERSION, cachePath: join(process.cwd(), ".vscode-test") });
}

/** `vsce package` into `outDir`; no version bump, no package.json write. */
export function packageVsix(outDir: string): string {
  const vsix = join(outDir, "schaltpult.vsix");
  execFileSync("npx", ["vsce", "package", "--no-dependencies", "--no-update-package-json", "-o", vsix], { stdio: "ignore" });
  return vsix;
}

export function installVsix(executable: string, vsix: string, extensionsDir: string, userDataDir: string): void {
  const [cli, ...base] = resolveCliArgsFromVSCodeExecutablePath(executable);
  execFileSync(cli, [...base.filter(a => !a.startsWith("--extensions-dir") && !a.startsWith("--user-data-dir")),
    `--extensions-dir=${extensionsDir}`, `--user-data-dir=${userDataDir}`, "--install-extension", vsix, "--force"],
  { stdio: "ignore", env: { ...process.env } });
}

export async function writeUserSettings(userDataDir: string, scheme: Scheme, demoEnv?: Record<string, string>): Promise<void> {
  await mkdir(join(userDataDir, "User"), { recursive: true });
  await writeFile(join(userDataDir, "User/settings.json"), JSON.stringify({
    "workbench.colorTheme": scheme === "dark" ? "Default Dark Modern" : "Default Light Modern",
    "workbench.startupEditor": "none",
    "workbench.tips.enabled": false,
    "workbench.secondarySideBar.defaultVisibility": "hidden",
    "workbench.layoutControl.enabled": false,
    "chat.disableAIFeatures": true,
    "chat.commandCenter.enabled": false,
    "window.titleBarStyle": "custom",
    "window.commandCenter": true,
    "telemetry.telemetryLevel": "off",
    "update.mode": "none",
    "extensions.autoCheckUpdates": false,
    "extensions.ignoreRecommendations": true,
    "git.enabled": false,
    "editor.minimap.enabled": false,
    "schaltpult.agents": {
      demo: { command: process.execPath, args: [DEMO_AGENT], displayName: "Demo Agent", env: { NODE_NO_WARNINGS: "1", ...demoEnv }, hiddenOptions: ["busy_prompt"] },
      // Generic second agent so captures show more than one entry.
      "demo-agent": { command: "demo-agent", args: ["--acp"], displayName: "ACP Agent", hiddenOptions: ["busy_prompt"] },
    },
  }, null, 2));
}

export type Workbench = { app: ElectronApplication; page: Page };

export async function launchWorkbench(executable: string, opts: { userDataDir: string; extensionsDir: string; folder: string }): Promise<Workbench> {
  const app = await _electron.launch({
    executablePath: executable,
    env: electronEnv(),
    args: [
      "--ozone-platform=headless", "--no-sandbox", "--disable-gpu", "--force-device-scale-factor=1",
      `--user-data-dir=${opts.userDataDir}`, `--extensions-dir=${opts.extensionsDir}`,
      "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--disable-telemetry",
      "--disable-updates", "--new-window", opts.folder,
    ],
  });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height);
  }, VIEWPORT);
  await page.locator(".monaco-workbench").waitFor();
  return { app, page };
}

/** The content frame of the webview whose outer iframe title matches. */
export function webview(page: Page, title: string) {
  return page.frameLocator(`iframe.webview[title="${title}"]`).frameLocator("iframe#active-frame");
}

/** The webview content frame whose document title matches (poll: webviews load lazily). */
export async function frameByTitle(page: Page, title: string, timeout = 20_000): Promise<Frame> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (!frame.url().includes("fake.html")) continue;
      const t = await frame.evaluate(() => document.title).catch(() => "");
      if (t === title) return frame;
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`no webview titled ${title}`);
}

/** Run a command through the real Command Palette. */
export async function runCommand(page: Page, label: string): Promise<void> {
  await page.keyboard.press("F1");
  const input = page.locator(".quick-input-widget input");
  await input.waitFor();
  await input.fill(`>${label}`);
  await page.locator(".quick-input-list .monaco-list-row", { hasText: label }).first().waitFor();
  await page.keyboard.press("Enter");
}

/** Drag the primary side bar's sash so the content has room. */
export async function widenSidebar(page: Page, width: number): Promise<void> {
  const box = await page.locator(".part.sidebar").boundingBox();
  if (!box) throw new Error("no side bar");
  const edge = box.x + box.width;
  await page.mouse.move(edge, 600);
  await page.mouse.down();
  await page.mouse.move(edge + 40, 600, { steps: 4 });
  await page.mouse.move(box.x + width, 600, { steps: 8 });
  await page.mouse.up();
  // Leave the sash through the side bar: a webview swallows the mouse-out and keeps it highlighted.
  await page.mouse.move(box.x + width / 2, 800, { steps: 4 });
  await page.waitForTimeout(400);
}

/** Give the Chat pane most of the side bar: drag the pane sashes to `targets` (y coordinates). */
export async function layoutPanes(page: Page, targets: readonly number[]): Promise<void> {
  for (let index = 0; index < targets.length; index++) {
    const sashes = await page.locator(".part.sidebar .monaco-pane-view .monaco-sash.horizontal").evaluateAll(els =>
      els.map(el => el.getBoundingClientRect()).filter(r => r.width > 0).map(r => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })).sort((a, b) => a.y - b.y));
    const sash = sashes[index];
    if (!sash) throw new Error(`no pane sash ${index}`);
    await page.mouse.move(sash.x, sash.y);
    await page.mouse.down();
    await page.mouse.move(sash.x, sash.y - 10, { steps: 3 });
    await page.mouse.move(sash.x, targets[index], { steps: 10 });
    await page.mouse.up();
  }
}
