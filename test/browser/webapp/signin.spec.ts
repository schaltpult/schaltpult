// 46-06 (AUTH-01/AUTH-02/AUTH-03/ACT-01): real-server + real-Chromium evidence
// for browser sign-in. Every scenario runs the actual standalone server and a
// real scripted ACP agent process; no DOM stubs and no forced Mocha exit. The
// server (and the agent processes it owns) is disposed in a finally even when
// a later setup step throws.
//
// Limits stated rather than overclaimed: the current launcher allows one live
// chat per project, so "an unrelated chat continues during sign-in" is proven
// with a second project (a separate ProjectRuntime and agent process), not a
// second chat in the same project. Clipboard evidence runs on loopback
// Chromium; the non-granted case models an absent clipboard API, which is the
// same presence check the shell helper performs in a non-secure context or
// with a denied permission.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, writeFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sentFrames } from "./support/frames";
import { startServerWith, test } from "./support/serverHarness";
import { openChat as openChatShared, openProject } from "./support/openChat";

const SMOKE_AGENT = join(process.cwd(), "test/browser/webapp/support/authSmokeAgent.ts");
const RECIPE_ENV = { SMOKE_RECIPE: "recipe-value", SMOKE_OVERRIDE: "recipe-value" };

type AuthMode = "agent" | "terminal";

async function authServer(mode: AuthMode) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-signin-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "signin-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  const otherProject = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Auth Agent",
      env: { SMOKE_MARKER: markerPath, SMOKE_TAG: "smoke", SMOKE_AUTH_MODE: mode, ...RECIPE_ENV },
    },
    // A second agent definition for the unrelated-chat case: no gate, no auth methods.
    plain: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Plain Agent",
      env: { SMOKE_MARKER: markerPath, SMOKE_TAG: "plain", SMOKE_AUTH_MODE: "none" },
    },
  }));
  const lines = async (tag: "smoke" | "plain"): Promise<string[]> => {
    try {
      return (await readFile(markerPath, "utf8"))
        .split("\n")
        .filter(line => line.startsWith(`${tag}:`))
        .map(line => line.slice(tag.length + 1));
    } catch { return []; }
  };
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, otherProject, markerPath, lines, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof authServer>>;

async function selectProject(page: Page, dir: string): Promise<void> {
  await openProject(page, page.url(), dir);
}

/** Wait for the LIVE chat surface, not the consent shell — both render a
 * `[data-role='timeline']`, and typing into the consent composer races the
 * live view that replaces and disposes it. `#stop-chat` is shown only when a
 * live conversation is presented. */
async function expectLiveChat(page: Page): Promise<void> {
  await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
  await expect(page.locator("#stop-chat")).toBeVisible();
}

async function openChat(page: Page, ctx: Ctx, agentName: "smoke" | "plain" = "smoke", dir = ctx.project): Promise<void> {
  await openChatShared(page, ctx.server.url, dir, agentName);
}

/** Join the project's existing live chat from a tab that did not launch it. */
async function joinChat(page: Page, ctx: Ctx): Promise<void> {
  await page.goto(new URL(ctx.server.url).origin);
  await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
  await openProject(page, page.url(), ctx.project);
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await expectLiveChat(page);
}

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const card = (page: Page) => page.locator("#app [data-role='auth-card']");
const status = (page: Page) => card(page).locator("[data-role='auth-status']");

async function prompt(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** POSIX single-quote, mirroring the host composer. */
function quote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

type WireFrame = { command?: string; [key: string]: unknown };

test("agent sign-in sends exactly one authenticate, retires without a retry, and a new explicit send creates the session", async ({ page }) => {
  const ctx = await authServer("agent");
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await prompt(page, "first gated prompt");
    await expect(card(page)).toContainText("Sign-in required. Choose a method:");
    await expect(card(page).getByRole("button", { name: /Agent one/ })).toBeVisible();
    await expect(card(page).getByRole("button", { name: /Agent two/ })).toBeVisible();
    expect(frames.filter(frame => frame.command === "chat/send")).toHaveLength(1);

    await card(page).getByRole("button", { name: /Agent one/ }).click();

    // The flow retires on success: no card, no re-entry row, no establishment retry.
    await expect(card(page)).toHaveCount(0);
    await expect(page.locator("#app [data-role='auth-required-row']")).toHaveCount(0);
    await expect(page.locator("#app")).not.toContainText("Establishment did not complete.");

    const afterPick = await ctx.lines("smoke");
    expect(afterPick.filter(line => line === "authenticate:agent-one")).toHaveLength(1);
    expect(afterPick.filter(line => line === "authenticate:agent-two")).toHaveLength(0);
    expect(afterPick.filter(line => line.startsWith("prompt-start:"))).toHaveLength(0);
    expect(afterPick.filter(line => line === "session-new-ok")).toHaveLength(0);
    expect(frames.filter(frame => frame.command === "chat/auth-retry")).toHaveLength(0);

    // The original prompt is not replayed; only a new explicit send establishes.
    await prompt(page, "second explicit prompt");
    await expect.poll(async () => (await ctx.lines("smoke")).filter(line => line === "session-new-ok").length).toBe(1);
    await expect.poll(async () => (await ctx.lines("smoke")).filter(line => line === "prompt-start:second explicit prompt").length).toBe(1);
    await expect(page.locator("#app [data-role='timeline']")).toContainText("Echo: second explicit prompt");
    const finalLines = await ctx.lines("smoke");
    expect(finalLines.filter(line => line.startsWith("prompt-start:first gated prompt"))).toHaveLength(0);
    expect(frames.filter(frame => frame.command === "chat/send")).toHaveLength(2);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("terminal-only sign-in renders manual guidance matching the agent definition, copies it, and never authenticates", async ({ page, context }) => {
  const ctx = await authServer("terminal");
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(ctx.server.url).origin });
  try {
    await openChat(page, ctx);
    await prompt(page, "manual please");
    await expect(card(page)).toContainText("Manual sign-in required.");
    await expect(card(page).getByRole("button", { name: "Dismiss sign-in" })).toBeVisible();
    await expect(card(page).getByRole("button", { name: "Retry establishment" })).toHaveCount(0);
    await expect(card(page).locator(".btn-primary")).toHaveCount(0);

    await card(page).getByRole("button", { name: "Show instructions — Terminal login" }).click();
    const region = page.locator("#auth-manual-0");
    await expect(region).toBeVisible();

    const values = await region.locator(".auth-value").allTextContents();
    expect(values).toEqual([process.execPath, ctx.project]);
    expect(await region.locator(".auth-args li").allTextContents()).toEqual([SMOKE_AGENT, "login"]);

    await region.getByRole("button", { name: "Show environment overlays" }).click();
    const env = await page.locator("#auth-env-0 .auth-env-list li").allTextContents();
    expect(env).toEqual([
      `SMOKE_MARKER=${ctx.markerPath}`,
      "SMOKE_TAG=smoke",
      "SMOKE_AUTH_MODE=terminal",
      "SMOKE_RECIPE=recipe-value",
      "SMOKE_OVERRIDE=method-value",
      "SMOKE_METHOD=method-value",
    ]);

    const expectedBlock = [
      `cd ${quote(ctx.project)}`,
      `export SMOKE_MARKER=${quote(ctx.markerPath)}`,
      `export SMOKE_TAG='smoke'`,
      `export SMOKE_AUTH_MODE='terminal'`,
      `export SMOKE_RECIPE='recipe-value'`,
      `export SMOKE_OVERRIDE='method-value'`,
      `export SMOKE_METHOD='method-value'`,
      [process.execPath, SMOKE_AGENT, "login"].map(quote).join(" "),
    ].join("\n");
    const block = region.locator("pre[data-role='auth-manual-block']");
    await expect(block).toHaveText(expectedBlock);

    await region.getByRole("button", { name: "Copy instructions" }).click();
    await expect(status(page)).toHaveText("Instructions copied.");
    await expect(status(page)).toHaveAttribute("data-result", "copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expectedBlock);

    // Truthful non-success: the agent never authenticates a terminal method.
    const markers = await ctx.lines("smoke");
    expect(markers.filter(line => line.startsWith("authenticate:"))).toHaveLength(0);
    expect(frames.filter(frame => frame.command === "chat/auth-pick")).toHaveLength(0);
    expect(frames.filter(frame => frame.command === "chat/auth-retry")).toHaveLength(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("copy failure shows the copy-failed line and never the success line", async ({ page, context }) => {
  const ctx = await authServer("terminal");
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await context.clearPermissions();
  // Headless Chromium grants clipboard writes on loopback even without an
  // explicit permission; removing the API models a non-secure context or a
  // denied permission and exercises the same presence check in the helper.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, get: () => undefined });
    // The helper falls back to the legacy copy command when the async write
    // rejects, and headless Chromium lets that succeed; refuse it too so the
    // whole copy path is denied.
    document.execCommand = () => false;
  });
  try {
    await openChat(page, ctx);
    await prompt(page, "manual failure please");
    await expect(card(page)).toContainText("Manual sign-in required.");
    await card(page).getByRole("button", { name: "Show instructions — Terminal login" }).click();
    await page.locator("#auth-manual-0").getByRole("button", { name: "Copy instructions" }).click();
    await expect(status(page)).toHaveText("Copy failed — select the instructions and copy them manually.");
    await expect(status(page)).toHaveAttribute("data-result", "failed");
    await expect(status(page)).not.toContainText("Instructions copied.");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("two pages on the same chat share one card, and a pick in one re-projects both", async ({ page, context }) => {
  const ctx = await authServer("agent");
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await prompt(page, "share the sign-in");
    await expect(card(page)).toContainText("Sign-in required. Choose a method:");

    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await joinChat(second, ctx);
    await expect(card(second)).toContainText("Sign-in required. Choose a method:");
    await expect(card(second).getByRole("button", { name: /Agent one/ })).toBeVisible();

    await card(second).getByRole("button", { name: /Agent two/ }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(card(second)).toHaveCount(0);
    await expect.poll(async () => (await ctx.lines("smoke")).filter(line => line === "authenticate:agent-two").length).toBe(1);
    expect((await ctx.lines("smoke")).filter(line => line === "authenticate:agent-one")).toHaveLength(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an unrelated chat in another project keeps streaming while one project is in manual sign-in", async ({ page, context }) => {
  const ctx = await authServer("terminal");
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await prompt(page, "manual while unrelated runs");
    await expect(card(page)).toContainText("Manual sign-in required.");

    // The launcher permits one live chat per project: use a second project
    // (its own runtime and agent process) for the unrelated chat.
    const other = await context.newPage();
    other.on("pageerror", error => errors.push(error.message));
    await openChat(other, ctx, "plain", ctx.otherProject);
    await prompt(other, "unrelated hello");
    await expect(other.locator("#app [data-role='timeline']")).toContainText("Echo: unrelated hello");

    await expect(card(page)).toContainText("Manual sign-in required.");
    const markers = await ctx.lines("smoke");
    expect(markers.filter(line => line === "session-new-gated")).toHaveLength(1);
    expect(markers.filter(line => line.startsWith("authenticate:"))).toHaveLength(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
