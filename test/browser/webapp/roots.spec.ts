// 47-09 (NAV-01..NAV-09): real-server + real-Chromium evidence for parallel
// roots in the shared shell. Two live roots in one project intentionally share
// the raw agent sessionId "smoke-session"; switching, search and next-input are
// proven to produce zero ACP navigation calls (agent-marker oracle) and no
// navigation frames beyond overview/activate (browser wire trace). Interleaved
// streams, rename-under-stream, launcher states, stop successors and retained
// work are exercised end to end. Linux/Chromium evidence only.
import { expect, type Page } from "@playwright/test";
import { sentFrames } from "./support/frames";
import { openChat as openChatShared, openProject, startAgent, launchSmokeRoot } from "./support/openChat";
import { mkdtemp, writeFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { createMarkerReader } from "../../support/serverWaits.js";

const NAV_AGENT = join(process.cwd(), "test/support/navigationSmokeAgent.ts");

type WireFrame = { command?: string; [key: string]: unknown };

async function navServer(agents?: Record<string, unknown>) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-roots-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-roots-project-")));
  const smoke = {
    command: process.execPath,
    args: [NAV_AGENT],
    displayName: "Navigation Agent",
    env: { SMOKE_MARKER: markerPath },
  };
  await writeFile(configPath, JSON.stringify(agents ?? { smoke }));
  const markerLines = createMarkerReader(markerPath);
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, markerLines, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof navServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const composerButton = (page: Page) => page.locator("[data-role='composer-btn']");
const cards = (page: Page) => page.locator("#running-region .card");
const card = (page: Page, index: number) => cards(page).nth(index);

const commandsSince = (frames: WireFrame[], from: number): string[] =>
  frames.slice(from).map(frame => frame.command ?? "").filter(command => command.length > 0);

const markerCount = async (ctx: Ctx, predicate: (line: string) => boolean): Promise<number> =>
  (await ctx.markerLines()).filter(predicate).length;

async function launchRoot(page: Page, expectedCards: number): Promise<void> {
  // A launch is refused only while the SAME agent is establishing; wait for
  // the previous root to finish establishing before starting the next one.
  if (expectedCards > 1) {
    await expect(card(page, expectedCards - 2).locator(".card-state")).toHaveText("Ready");
  }
  await launchSmokeRoot(page, expectedCards);
  await expect(card(page, expectedCards - 1).locator(".card-state")).toHaveText("Ready");
}

async function selectCard(page: Page, index: number, title: string): Promise<void> {
  await card(page, index).locator(".card-main").click();
  await expect(page.locator("#chat-region-title")).toHaveText(title);
}

async function prompt(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Open B's card menu action by its literal label. */
async function cardAction(page: Page, index: number, label: string): Promise<void> {
  await card(page, index).locator(".card-menu").click();
  await page.locator(".card-menu-popup .card-menu-item", { hasText: label }).click();
}

test("two live roots share raw sessionId 'smoke-session' and stream independently", async ({ page }) => {
  const ctx = await navServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await launchRoot(page, 2);
    await expect(cards(page)).toHaveCount(2);
    // Two owned processes. The ACP session itself is created lazily on the
    // first send; both roots then answer with the same raw 'smoke-session'.
    await expect.poll(() => ctx.server.stderr().filter(line => /standalone ports: spawned agent/.test(line)).length).toBe(2);

    // Hold both roots, each on its own owned process.
    await selectCard(page, 0, "Conversation 1");
    await prompt(page, "hold from root one");
    await expect(page.locator("#app [data-role='timeline']")).toContainText("Hold stream 1.");
    await selectCard(page, 1, "Conversation 2");
    await prompt(page, "hold from root two");
    await expect(page.locator("#app [data-role='timeline']")).toContainText("Hold stream 1.");
    await expect(composerButton(page)).toHaveText("Stop");
    await expect.poll(() => markerCount(ctx, line => line.startsWith("prompt-start:"))).toBe(2);
    await expect.poll(() => markerCount(ctx, line => line === "session-new")).toBe(2);
    expect((await ctx.markerLines()).filter(line => line === "session-new-id:smoke-session")).toHaveLength(2);

    // Release root two through its own turn control.
    await composerButton(page).click();
    await expect(page.locator("#app [data-role='timeline']")).toContainText("late update after cancel.");
    await expect.poll(() => markerCount(ctx, line => line === "session-cancel")).toBe(1);

    // Root one kept streaming while root two was released: its transcript grew
    // after the other turn settled and it is still running.
    await selectCard(page, 0, "Conversation 1");
    const before = await page.locator("#app [data-role='timeline']").textContent() ?? "";
    const chunk = (text: string): number => Math.max(0, ...[...text.matchAll(/Hold chunk (\d+)/g)].map(m => Number(m[1])));
    const beforeChunk = chunk(before);
    await expect.poll(async () => chunk(await page.locator("#app [data-role='timeline']").textContent() ?? ""), { timeout: 5_000 }).toBeGreaterThan(beforeChunk);
    await expect(composerButton(page)).toHaveText("Stop");

    // Release the remaining root.
    await composerButton(page).click();
    await expect.poll(() => markerCount(ctx, line => line === "session-cancel")).toBe(2);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("switching roots sends only overview/activate and zero ACP navigation frames", async ({ page }) => {
  const ctx = await navServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await launchRoot(page, 2);
    const markBefore = {
      new: await markerCount(ctx, line => line === "session-new"),
      load: await markerCount(ctx, line => line === "session-load"),
      resume: await markerCount(ctx, line => line === "session-resume"),
      prompt: await markerCount(ctx, line => line.startsWith("prompt-start:")),
      cancel: await markerCount(ctx, line => line === "session-cancel"),
    };
    const from = frames.length;

    await selectCard(page, 0, "Conversation 1");
    await selectCard(page, 1, "Conversation 2");
    await selectCard(page, 0, "Conversation 1");

    // Browser wire: every emitted navigation command is an activation.
    await expect.poll(() => commandsSince(frames, from).length).toBe(3);
    expect(commandsSince(frames, from)).toEqual(["overview/activate", "overview/activate", "overview/activate"]);
    // ACP oracle: no session/new|load|resume, no prompt, no cancel.
    expect(await markerCount(ctx, line => line === "session-new")).toBe(markBefore.new);
    expect(await markerCount(ctx, line => line === "session-load")).toBe(markBefore.load);
    expect(await markerCount(ctx, line => line === "session-resume")).toBe(markBefore.resume);
    expect(await markerCount(ctx, line => line.startsWith("prompt-start:"))).toBe(markBefore.prompt);
    expect(await markerCount(ctx, line => line === "session-cancel")).toBe(markBefore.cancel);
    // Both roots still live and independently selected.
    await expect(cards(page)).toHaveCount(2);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("rename under an active stream updates title without interrupting the turn", async ({ page }) => {
  const ctx = await navServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await launchRoot(page, 2); // leaves Conversation 2 selected
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 2");
    await prompt(page, "hold while renaming");
    await expect(page.locator("#app [data-role='timeline']")).toContainText("Hold stream 1.");

    await cardAction(page, 1, "Rename conversation");
    const input = card(page, 1).locator(".card-rename");
    await expect(input).toBeVisible();
    await input.fill("Renamed under stream");

    // Background snapshots must not move the draft or close the input, and the
    // turn must keep streaming.
    await expect.poll(async () => (await page.locator("#app [data-role='timeline']").textContent() ?? "").includes("Hold chunk"), { timeout: 5_000 }).toBe(true);
    await expect(input).toBeVisible();
    await expect(input).toHaveValue("Renamed under stream");
    await expect(composerButton(page)).toHaveText("Stop");

    await input.press("Enter");
    await expect(card(page, 1).locator(".card-title")).toHaveText("Renamed under stream");
    await expect(page.locator("#chat-region-title")).toHaveText("Renamed under stream");
    await expect(card(page, 0).locator(".card-title")).toHaveText("Conversation 1");
    // No navigation session frame accompanied the rename.
    expect(await markerCount(ctx, line => line === "session-load" || line === "session-resume")).toBe(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("search activation switches with zero navigation; a gone card is inert with a truthful notice", async ({ page }) => {
  const ctx = await navServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await launchRoot(page, 2);
    await selectCard(page, 1, "Conversation 2");
    const sessionsBefore = await markerCount(ctx, line => line === "session-new");

    // Search activation: exactly one overview/activate, zero ACP frames.
    await page.locator("#running-search").click();
    const searchInput = page.locator("#running-search-input");
    await searchInput.fill("Conversation 1");
    await expect(page.locator(".search-result")).toHaveCount(1);
    const from = frames.length;
    await page.locator(".search-result").click();
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 1");
    await expect.poll(() => commandsSince(frames, from)).toEqual(["overview/activate"]);
    expect(await markerCount(ctx, line => line === "session-new")).toBe(sessionsBefore);

    // Revalidation: capture a result, remove its root, then activate the stale node.
    await page.locator("#running-search").click();
    await searchInput.fill("Conversation 2");
    await expect(page.locator(".search-result")).toHaveCount(1);
    await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>(".search-result");
      (window as unknown as { __staleSearch: HTMLButtonElement | null }).__staleSearch = button;
    });
    await page.locator("#running-search-close").click();
    // Remove Conversation 2 through its own scoped stop (no draft/turn → immediate).
    await cardAction(page, 1, "Stop and close conversation");
    await expect(cards(page)).toHaveCount(1);
    const fromStale = frames.length;
    await page.evaluate(() => (window as unknown as { __staleSearch: HTMLButtonElement }).__staleSearch.click());
    await expect(page.locator("#running-search-status")).toHaveText("That conversation is no longer open.");
    expect(commandsSince(frames, fromStale)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("next-input reveals the pending owner, never answers, and reports a truthful no-target", async ({ page }) => {
  const ctx = await navServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await launchRoot(page, 2);
    await selectCard(page, 0, "Conversation 1");
    await prompt(page, "please permission");
    await expect(card(page, 0).locator(".card-state")).toHaveText("Needs input");

    await selectCard(page, 1, "Conversation 2");
    const from = frames.length;
    await page.locator("#attention").click();
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 1");
    await expect(page.locator("#app .permission-card").first()).toBeVisible();
    // Reveal-only: the request is still pending.
    await expect.poll(() => markerCount(ctx, line => line.startsWith("permission-answer:"))).toBe(0);
    expect(commandsSince(frames, from)).toEqual(["overview/next-input"]);

    // Answer explicitly, then ask again: the host answers truthfully.
    const permission = page.locator("#app .permission-card").first();
    await permission.getByRole("button", { name: "Allow", exact: true }).click();
    await expect.poll(() => markerCount(ctx, line => line.startsWith("permission-answer:"))).toBe(1);
    await expect(card(page, 0).locator(".card-state")).not.toHaveText("Needs input");
    await page.locator("#attention").click();
    await expect(page.locator("[data-role='overview-status']")).toHaveText("No conversation needs input.");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("scoped stop succeeds to the next root, keeps retained work, and leaves another connection alone", async ({ page, context }) => {
  const ctx = await navServer();
  const errors: string[] = [];
  context.on("page", tab => tab.on("pageerror", error => errors.push(error.message)));
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await launchRoot(page, 2);
    await launchRoot(page, 3);

    // A second connection sees the latest root and must not move.
    const other = await context.newPage();
    other.on("pageerror", error => errors.push(error.message));
    await other.goto(new URL(ctx.server.url).origin);
    await expect(other.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(other, other.url(), ctx.project);
    await expect(other.locator("#chat-region-title")).toHaveText("Conversation 3");

    // Stop the middle root from the initiating tab, with a private draft.
    await selectCard(page, 1, "Conversation 2");
    await composer(page).fill("middle draft kept");
    await cardAction(page, 1, "Stop and close conversation");
    await card(page, 1).locator(".card-confirm-stop").click();
    // Successor: next in stable order.
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 3");
    await expect(cards(page)).toHaveCount(2);
    // Retained work belongs to the initiating tab and is recoverable.
    const stopped = page.locator("#stopped-work");
    await expect(stopped).toBeVisible();
    await stopped.locator("[data-role='stopped-recover']").click();
    await expect(stopped.locator("textarea[data-role='stopped-text']")).toHaveValue("middle draft kept");
    // The second connection never moved.
    await expect(other.locator("#chat-region-title")).toHaveText("Conversation 3");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("stopping the only root returns to the launcher surface", async ({ page }) => {
  const ctx = await navServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(cards(page)).toHaveCount(1);
    // No draft and no running turn: the scoped stop is immediate (no decision).
    await cardAction(page, 0, "Stop and close conversation");
    await expect(cards(page)).toHaveCount(0);
    await expect(page.locator("#stop-chat")).toBeHidden();
    await expect(page.locator("#app .welcome-content")).toBeVisible();
    // The shell launcher remains usable without a reload.
    await page.locator("#new-conversation").click();
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("launcher projects the real catalog and cancels back to the prior selection", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  // Empty config: no built-in catalog exists, so the launcher projects zero
  // options and refuses to start. (The zero-agent mode is covered by the pure
  // launcher tests in test/shellNavigation.test.ts as well.)
  const one = await navServer({});
  try {
    await page.goto(one.server.url);
    await openProject(page, one.server.url, one.project);
    await expect(page.locator("#shell-drawer")).toBeHidden();
    await page.locator("#new-conversation").click();
    await expect(page.locator("#launcher-agent option")).toHaveCount(0);
    await expect(page.locator("#launcher-start")).toBeDisabled();
    await expect(page.locator("[data-role='launcher']")).toContainText("No agents are configured.");
  } finally { await one.dispose(); }

  // Many entries: every configured catalog entry becomes an option.
  const many = await navServer({
    smoke: { command: process.execPath, args: [NAV_AGENT], displayName: "Navigation Agent" },
    second: { command: process.execPath, args: [NAV_AGENT], displayName: "Second Agent" },
  });
  try {
    await page.goto(many.server.url);
    await openProject(page, many.server.url, many.project);
    await expect(page.locator("#shell-drawer")).toBeHidden();
    await page.locator("#new-conversation").click();
    await expect(page.locator("#launcher-agent option")).toHaveCount(2);
    await expect(page.locator("#launcher-agent option[value='smoke']")).toHaveText("Navigation Agent");
  } finally { await many.dispose(); }

  // Cancel returns to the prior selection with its title and stop control.
  const cancel = await navServer();
  try {
    await page.goto(cancel.server.url);
    await openChatShared(page, cancel.server.url, cancel.project);
    await expect(cards(page)).toHaveCount(1);
    await page.locator("#new-conversation").click();
    await expect(page.locator("#launcher-agent option")).toHaveCount(1);
    await page.locator("#launcher-cancel").click();
    await expect(page.locator("[data-role='launcher']")).toBeHidden();
    await expect(page.locator("#stop-chat")).toBeVisible();
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 1");
  } finally { await cancel.dispose(); }
  expect(errors).toEqual([]);
});
