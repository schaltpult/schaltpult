// 52-06 (HEALTH-01/HEALTH-02): real-Chromium evidence for the whole phase
// surface: explicit restart and its focus rules, crash-row reconnect,
// refusal notices, unsupported/gone cards, the explicit new session,
// multi-tab lease isolation, post-restore re-present and announcement
// uniqueness. Real server, real child agent, shipped bundle — no DOM stubs.
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { sentFrames } from "./support/frames";
import { dismissLauncher, openChat, openProject } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { expectNoStatus, expectStatusNot, observeBarAnnouncements, statusGlyph, statusLine } from "../support/messageBar";
import { createMarkerReader } from "../../support/serverWaits.js";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

const STALLED_COPY = /^No agent activity for \d+s \(inactivity warning after 1s\)\. The agent may still be working — this is not proof of a problem\.$/;
const NOTICE_MISSING_AGENT_DEFINITION = /^Reconnect refused: agent definition "smoke" is not in the current effective catalog\./;
const STALE_RESTART = "That restart confirmation is no longer valid. Nothing was restarted.";

type Mode = {
  /** Inactivity threshold for this server (defaults to the 1s test value). */
  thresholdSeconds?: number;
  restore?: "load" | "resume";
  restoreFail?: boolean;
  restoreGone?: boolean;
  restoreAuth?: boolean;
  restoreReplayChunks?: number;
  refuseText?: string;
  crashOnPrompt?: boolean;
  progressDelayMs?: number;
  /** false keeps the global file free of a `smoke` entry (project override only). */
  globalSmoke?: boolean;
};

const agentDefinition = (mode: Mode): Record<string, unknown> => ({
  command: process.execPath,
  args: [SMOKE_AGENT],
  displayName: "Stall Agent",
  env: {
    ...(mode.restore !== undefined ? { SMOKE_RESTORE_SESSION: mode.restore } : {}),
    ...(mode.restoreFail === true ? { SMOKE_RESTORE_FAIL: "1" } : {}),
    ...(mode.restoreGone === true ? { SMOKE_RESTORE_GONE: "1" } : {}),
    ...(mode.restoreAuth === true ? { SMOKE_RESTORE_AUTH: "1" } : {}),
    ...(mode.restoreReplayChunks !== undefined ? { SMOKE_RESTORE_REPLAY_CHUNKS: String(mode.restoreReplayChunks) } : {}),
    ...(mode.refuseText !== undefined ? { SMOKE_REFUSE_TEXT: mode.refuseText } : {}),
    ...(mode.crashOnPrompt === true ? { SMOKE_CRASH_ON_PROMPT: "1" } : {}),
    ...(mode.progressDelayMs !== undefined ? { SMOKE_PROGRESS_DELAY_MS: String(mode.progressDelayMs) } : {}),
  },
});

async function recoveryServer(mode: Mode = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-recovery-"));
  const configPath = join(configDir, "agents.json");
  const settingsPath = join(configDir, "settings.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-recovery-project-")));
  await writeFile(configPath, JSON.stringify(mode.globalSmoke === false ? {} : { smoke: agentDefinition(mode) }));
  await writeFile(settingsPath, JSON.stringify({ version: 1, settings: { inactivityWarningSeconds: mode.thresholdSeconds ?? 1 } }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath, SMOKE_MARKER: markerPath } });
  const markerLines = createMarkerReader(markerPath);
  const spawnedCount = (): number => server.stderr().filter(line => /spawned agent/.test(line)).length;
  const restoreCount = async (kind: "resume" | "load"): Promise<number> =>
    (await markerLines()).filter(line => line.startsWith(`session-${kind}:smoke-session`)).length;
  return { server, configPath, project, terminalAgentDefinition: agentDefinition(mode), spawnedCount, restoreCount, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof recoveryServer>>;

const composer = (page: Page) => page.locator("[data-role='composer-input']");
const timeline = (page: Page) => page.locator("#app [data-role='timeline']");
const stalledCard = (page: Page) => page.locator("#app [data-role='stalled-card']");
const overviewHealth = (page: Page) => page.locator("#running-region .card .card-health").first();
const overviewAlert = (page: Page) => page.locator("#running-region .card .card-alert").first();
const stalledDismiss = (page: Page) => stalledCard(page).getByRole("button", { name: "Dismiss inactivity warning" });
const recoveryCard = (page: Page) => page.locator("#app [data-role='recovery-card']");
const restartCard = (page: Page) => page.locator("#app [data-role='restart-card']");
const crashRow = (page: Page) => page.locator("#app .row.crash");
const noticeRows = (page: Page) => page.locator("#app [data-role='timeline'] .row.notice");
const status = (page: Page) => statusLine(page);
// 2D: the header inactivity bar is the one message bar's line.
const healthBarText = (page: Page) => statusLine(page);
const healthDismiss = (page: Page) => page.locator("[data-role='message-bar'] .mbar-line .mbar-dismiss");
const cards = (page: Page) => page.locator("#running-region .card");

async function prompt(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Count real writes to the bar's announcers (the shell's live regions). */
async function observeStatus(page: Page): Promise<void> {
  await observeBarAnnouncements(page);
}

const statusWrites = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { barAnnouncements: string[] }).barAnnouncements);

/** Announcements read "<Severity>: [<scope label>: ]<sentence>"; `^` anchors the sentence. */
const writesMatching = async (page: Page, pattern: RegExp): Promise<string[]> => {
  const anchored = new RegExp(pattern.source.replace(/^\^/, "(?:^|: )"), pattern.flags);
  return (await statusWrites(page)).filter(text => anchored.test(text));
};

/** A second tab presents the project's live chat without starting a new one. */
async function presentExistingChat(page: Page, url: string, dir: string): Promise<void> {
  await openProject(page, url, dir);
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await page.locator("#new-conversation").click();
  await expect(page.locator("[data-role='launcher']")).toBeVisible();
  await expect(cards(page)).not.toHaveCount(0);
  await cards(page).first().locator(".card-main").click();
  await dismissLauncher(page);
  await expect(composer(page)).toBeVisible();
}

/** Deliver one chat intent from a detached control socket (a late click). */
async function controlSocket(page: Page, initial: { command: string; projectId: string; [key: string]: unknown }) {
  const cookie = (await page.context().cookies()).find(entry => entry.name === "schaltpult_session");
  const origin = new URL(page.url()).origin;
  const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, {
    headers: { origin, cookie: `${cookie!.name}=${cookie!.value}` },
  });
  const frames: Record<string, unknown>[] = [];
  ws.on("message", data => { frames.push(JSON.parse(data.toString()) as Record<string, unknown>); });
  await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
  const waitFor = async (predicate: (frame: Record<string, unknown>) => boolean, label: string): Promise<Record<string, unknown>> => {
    const started = Date.now();
    for (;;) {
      const found = frames.find(predicate);
      if (found !== undefined) return found;
      if (Date.now() - started > 20_000) throw new Error(`timed out waiting for ${label}: ${frames.map(frame => String(frame.t)).join("|")}`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const send = (message: Record<string, unknown>): void => { ws.send(JSON.stringify(message)); };
  void initial;
  return { ws, frames, send, waitFor, close: () => ws.close() };
}

async function projectIdOf(page: Page): Promise<string> {
  const payload = await page.evaluate(async () => {
    const response = await fetch("/api/projects");
    return response.json() as Promise<{ projects: { id: string; selected: boolean }[] }>;
  });
  const selected = payload.projects.find(project => project.selected);
  if (selected === undefined) throw new Error("no selected project");
  return selected.id;
}

/** Reach the crash row: a real nonzero agent exit, then the explicit row. */
async function crash(page: Page, ctx: Ctx): Promise<void> {
  await prompt(page, "die now");
  await expect(crashRow(page)).toBeVisible({ timeout: 20_000 });
  await expect(composer(page)).toBeVisible();
  void ctx;
}

/** Expose a chat-scoped recovery fact by failing a restore. */
async function reachRestoreFailed(page: Page, ctx: Ctx): Promise<void> {
  await prompt(page, "hold this turn");
  await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
  await stalledCard(page).getByRole("button", { name: "Restart…" }).click();
  await expect(restartCard(page)).toBeVisible();
  await restartCard(page).getByRole("button", { name: "Restart now" }).click();
  await expect(recoveryCard(page)).toBeVisible({ timeout: 30_000 });
  await expect(recoveryCard(page).locator(".msg")).toHaveText(/^Could not restore this session with Stall Agent in /);
  void ctx;
}

test.describe("live health (52-01, HEALTH-01)", () => {
  test("a live stall renders the verbatim card and overview line, announces once and clears with progress", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ progressDelayMs: 4_000 });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await expect(stalledCard(page)).toHaveCount(0);
      await expect(overviewHealth(page)).toBeHidden();

      await prompt(page, "stay silent");

      // Both surfaces render from the same host fact, in place.
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      await expect(stalledCard(page).locator(".msg")).toHaveText(STALLED_COPY);
      await expect(stalledCard(page).locator(".stalled-restart-detail")).toContainText("never resends your prompt");
      await expect(overviewHealth(page)).toBeVisible();
      await expect(overviewHealth(page)).toHaveText(/^Possibly stalled · no agent progress for \d+s \(threshold 1s\)$/);
      await expect.poll(async () => writesMatching(page, /^No agent activity for/).then(writes => writes.length)).toBe(1);

      // Observe-only: no attention rank, badge or Next-input target changes.
      await expect(page.locator("#running-region .card .card-state").first()).not.toHaveText(/needs input/i);
      await expect(page.locator("#running-region .card .unread-dot").first()).toBeHidden();

      // The next accepted progress clears both surfaces without a notice.
      await expect(stalledCard(page)).toHaveCount(0, { timeout: 20_000 });
      await expect(overviewHealth(page)).toBeHidden({ timeout: 20_000 });
      expect(await writesMatching(page, /^No agent activity for/)).toHaveLength(1);
      // WR-02: the persistent warning line is cleared with the condition.
      await expectNoStatus(page);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("stale banner after a same-chat re-presentation", () => {
  test("re-presenting the stalled chat never wedges the header warning after progress", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ progressDelayMs: 5_000 });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await prompt(page, "stay silent");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      await expect(status(page)).toHaveText(STALLED_COPY);

      // overview/activate on the current chat is a real re-presentation.
      await cards(page).first().locator(".card-main").click();
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      await expect(status(page)).toHaveText(STALLED_COPY);

      // The delayed progress ends the stall; the header must clear.
      await expect(page.locator("[data-role='composer-btn']")).toHaveText("Send", { timeout: 20_000 });
      await expectNoStatus(page, { timeout: 20_000 });
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("inactivity warning dismissal", () => {
  test("the chat warning X removes the card, survives an unrelated re-render, and returns for a new stall", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ progressDelayMs: 3_000 });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await prompt(page, "stay silent");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      // The shared .consent warning border is actually painted in the webapp.
      await expect(stalledCard(page)).toHaveCSS("border-top-style", "solid");
      await expect(stalledCard(page)).toHaveCSS("border-top-width", "1px");
      await expect(stalledDismiss(page)).toBeVisible();

      await stalledDismiss(page).click();
      await expect(stalledCard(page)).toHaveCount(0);
      // 52-WR-03: the one dismissal hides the header bar and the overview alert.
      await expectNoStatus(page);
      await expect(overviewAlert(page)).toBeHidden();
      // Focus is not stranded on the removed control.
      await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-role") ?? ""))
        .toBe("composer-input");

      // An unrelated composer update and a queued prompt must not resurrect it.
      await composer(page).type("draft after dismiss");
      await prompt(page, "queued while stalled");
      await expect(page.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(1);
      await expect(stalledCard(page)).toHaveCount(0);

      // Health clears (the delayed progress ends the turn) and the queued prompt
      // starts a new stalled turn — the dismissal is over, so the card returns.
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      await expect(stalledCard(page).locator(".msg")).toHaveText(STALLED_COPY);
    } finally {
      await ctx.dispose();
    }
  });

  test("the overview warning X hides the alert row while card activation and a later stall still work", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ progressDelayMs: 3_000 });
    const frames = sentFrames<{ command?: string }>(page);
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await prompt(page, "stay silent");
      await expect(overviewAlert(page)).toBeVisible({ timeout: 20_000 });
      await expect(overviewAlert(page)).toHaveCSS("border-top-width", "1px");
      await expect(cards(page).first().locator(".card-main")).toHaveAttribute("aria-label", /possibly stalled/);

      await overviewAlert(page).getByRole("button", { name: /^Dismiss inactivity warning/ }).click();
      await expect.poll(() => frames.filter(frame => frame.command === "chat/dismiss-health").length).toBe(1);
      const sent = frames.find(frame => frame.command === "chat/dismiss-health") as
        | { chatId?: string; generation?: number; turnToken?: number }
        | undefined;
      expect(sent?.chatId).toBeTruthy();
      expect(typeof sent?.generation).toBe("number");
      expect(typeof sent?.turnToken).toBe("number");
      await expect(overviewAlert(page)).toBeHidden();
      await expect(overviewHealth(page)).toBeHidden();
      // 52-WR-03: the overview X hides the header bar and the transcript card too.
      await expectNoStatus(page);
      await expect(stalledCard(page)).toHaveCount(0);
      await expect(cards(page).first().locator(".card-main")).not.toHaveAttribute("aria-label", /possibly stalled/);

      // The activation control is untouched by the dismissal.
      await cards(page).first().locator(".card-main").click();
      await expect(composer(page)).toBeVisible();

      // A healthy snapshot drops the dismissal; the next stall shows it again.
      await expect(page.locator("[data-role='composer-btn']")).toHaveText("Send", { timeout: 20_000 });
      await prompt(page, "stay silent again");
      await expect(overviewAlert(page)).toBeVisible({ timeout: 20_000 });
      await expect(overviewHealth(page)).toHaveText(/^Possibly stalled · no agent progress for \d+s \(threshold 1s\)$/);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("header inactivity bar (52-WR-03)", () => {
  test("the bar carries the exact sentence and its X hides the header, card and overview alert", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ progressDelayMs: 6_000 });
    const frames = sentFrames<{ command?: string }>(page);
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await prompt(page, "stay silent");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });

      await expect(statusLine(page)).toBeVisible();
      await expect(statusGlyph(page)).toHaveAttribute("data-severity", "warning");
      await expect(healthBarText(page)).toHaveText(STALLED_COPY);
      await expect(healthDismiss(page)).toBeVisible();
      await expect(healthDismiss(page)).toHaveAttribute("aria-label", "Dismiss");

      // 4D: the header entry is the host's message; its X dismisses that message (key + episode).
      await healthDismiss(page).click();
      await expect.poll(() => frames.filter(frame => frame.command === "message/dismiss").length).toBe(1);
      const sent = frames.find(frame => frame.command === "message/dismiss") as
        | { key?: string; episode?: number }
        | undefined;
      expect(sent?.key).toMatch(/^card:stalled:/);
      expect(typeof sent?.episode).toBe("number");
      await expectNoStatus(page);
      await expectNoStatus(page);
      await expect(stalledCard(page)).toHaveCount(0);
      await expect(overviewAlert(page)).toBeHidden();
      await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-role") ?? ""))
        .toBe("composer-input");

      // A same-chat re-presentation rehydrates the host fact silently.
      await cards(page).first().locator(".card-main").click();
      await expectNoStatus(page);
      await expect(stalledCard(page)).toHaveCount(0);
      await expect(overviewAlert(page)).toBeHidden();
      // The single transition announced once; the dismissal added no sentence.
      expect(await writesMatching(page, /^No agent activity for/)).toHaveLength(1);
    } finally {
      await ctx.dispose();
    }
  });

  test("one tab's header X hides the same stall in another tab showing the chat", async ({ page, context }) => {
    test.setTimeout(150_000);
    const ctx = await recoveryServer({ progressDelayMs: 10_000 });
    let second: Page | undefined;
    try {
      await openChat(page, ctx.server.url, ctx.project);
      second = await context.newPage();
      await presentExistingChat(second, ctx.server.url, ctx.project);

      await prompt(page, "stay silent");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      await expect(stalledCard(second)).toBeVisible({ timeout: 20_000 });
      await expect(statusLine(second)).toBeVisible();

      await healthDismiss(page).click();
      await expect(stalledCard(page)).toHaveCount(0);
      await expectNoStatus(page);
      await expect(stalledCard(second)).toHaveCount(0, { timeout: 20_000 });
      await expectNoStatus(second);
      await expect(overviewAlert(second)).toBeHidden();
    } finally {
      await second?.close();
      await ctx.dispose();
    }
  });

  test("a non-health persistent bar dismisses only the header; its recovery card remains", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ restore: "resume", restoreFail: true });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await reachRestoreFailed(page, ctx);
      await expect(recoveryCard(page)).toBeVisible();
      await expect(statusLine(page)).toBeVisible();
      await expect(healthBarText(page)).toHaveText(/^Couldn't restore the previous session: /);
      await expect(healthDismiss(page)).toHaveAttribute("aria-label", "Dismiss");

      await healthDismiss(page).click();
      // 2D: the dismissed entry leaves the line; the card's own headline (a second,
      // sticky entry for the same failure) may take its place, so the line no longer
      // says the notice text.
      await expectStatusNot(page, /^Couldn't restore the previous session: /);
      // The recovery card is the action owner; the header-only dismissal keeps it.
      await expect(recoveryCard(page)).toBeVisible();
      await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-role") ?? ""))
        .toBe("composer-input");

      // The same sentence on a re-presentation stays suppressed.
      await cards(page).first().locator(".card-main").click();
      await expect(recoveryCard(page)).toBeVisible();
      await expectStatusNot(page, /^Couldn't restore the previous session: /);
    } finally {
      await ctx.dispose();
    }
  });

  test("a threshold change updates the visible detail without a second announcement", async ({ page }) => {
    test.setTimeout(150_000);
    const ctx = await recoveryServer({ thresholdSeconds: 5, progressDelayMs: 30_000 });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await prompt(page, "stay silent");
      await expect(stalledCard(page)).toBeVisible({ timeout: 25_000 });
      await expect(healthBarText(page)).toHaveText(/\(inactivity warning after 5s\)/);
      expect(await writesMatching(page, /^No agent activity for/)).toHaveLength(1);

      await stalledCard(page).getByRole("button", { name: "Inactivity warning settings" }).click();
      await expect(page.locator("#settings-panel")).toBeVisible();
      const input = page.locator("#settings-list li.settings-row[data-key='inactivityWarningSeconds'] [data-role='settings-value']");
      await input.fill("1");
      await input.press("Enter");
      await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "saved");

      // The visible line follows the new detail; the update is silent, so the
      // announcer (counted below) never says a second sentence.
      await expect(healthBarText(page)).toHaveText(/\(inactivity warning after 1s\)/, { timeout: 20_000 });
      expect(await writesMatching(page, /^No agent activity for/)).toHaveLength(1);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("explicit restart (52-06)", () => {
  test("arming from the stalled card moves focus once; cancel returns to the opener; confirm restores with the draft and queue", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ restore: "resume", refuseText: "refuse-me" });
    const frames = sentFrames<{ command?: string }>(page);
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      // A failed send is retained work too: it must survive the restart.
      await prompt(page, "refuse-me now");
      await expect(page.locator(".failed-work-row").filter({ hasText: "refuse-me now" })).toBeVisible({ timeout: 20_000 });
      await prompt(page, "hold this turn");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      // A queued follow-up is retained work, not a prompt replay.
      await prompt(page, "queued while running");
      await expect(page.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(1);
      await composer(page).fill("unsent restart draft");

      // Arm: focus lands on Restart now exactly once.
      await stalledCard(page).getByRole("button", { name: "Restart…" }).click();
      await expect(restartCard(page)).toBeVisible();
      await expect(restartCard(page).locator(".msg")).toHaveText(/^Restart Stall Agent in .+\? The running turn stops immediately\.$/);
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Restart now");
      // A later rerender/focus elsewhere never re-focuses the card.
      await page.keyboard.press("Tab");
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Keep waiting");

      // Escape cancels only the confirmation and returns focus to the opener.
      await page.keyboard.press("Escape");
      await expect(restartCard(page)).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Restart…");

      // Keep waiting does the same and withdraws silently.
      await stalledCard(page).getByRole("button", { name: "Restart…" }).click();
      await restartCard(page).getByRole("button", { name: "Keep waiting" }).click();
      await expect(restartCard(page)).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Restart…");
      await expect(noticeRows(page).filter({ hasText: "no longer valid" })).toHaveCount(0);

      // Confirm restores the same chat through session/resume.
      await stalledCard(page).getByRole("button", { name: "Restart…" }).click();
      await restartCard(page).getByRole("button", { name: "Restart now" }).click();
      await expect(composer(page)).toHaveValue("unsent restart draft", { timeout: 30_000 });
      await expect.poll(() => ctx.restoreCount("resume")).toBe(1);
      // The queued prompt survives the restart: it is delivered exactly once
      // to the restored session, never lost and never duplicated.
      await expect(page.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(0);
      await expect(page.locator("#app .row.user", { hasText: "queued while running" })).toHaveCount(1);
      await expect(page.locator(".failed-work-row").filter({ hasText: "refuse-me now" })).toBeVisible();
      expect(frames.filter(frame => frame.command === "recovery/restart-confirm")).toHaveLength(1);
      // One polite health sentence, nothing for the restore itself. 2D: the restart card's own
      // headline is one polite message per arming (three armings above), never one per snapshot.
      expect(await writesMatching(page, /^No agent activity for/)).toHaveLength(1);
      expect(await writesMatching(page, /^Restart Stall Agent in/)).toHaveLength(3);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("crash-row reconnect (52-06)", () => {
  test("Reconnect is single-shot while in flight and restores the same chat with the draft", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ restore: "resume", crashOnPrompt: true });
    const frames = sentFrames<{ command?: string }>(page);
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await crash(page, ctx);
      await composer(page).fill("draft after crash");

      const before = ctx.spawnedCount();
      const reconnect = crashRow(page).getByRole("button", { name: "Reconnect" });
      await reconnect.click();
      await expect(reconnect).toHaveAttribute("aria-busy", "true");
      await expect(reconnect).toHaveAttribute("aria-disabled", "true");
      // A second activation is inert: exactly one intent left this tab.
      await reconnect.click({ force: true });
      await expect.poll(() => frames.filter(frame => frame.command === "chat/reconnect")).toHaveLength(1);

      // The historical crash row stays; the restore itself completed once.
      await expect.poll(() => ctx.restoreCount("resume")).toBe(1);
      await expect(composer(page)).toHaveValue("draft after crash");
      await expect(reconnect).not.toHaveAttribute("aria-busy", "true");
      expect(await ctx.spawnedCount()).toBe(before + 1);
      // One crash row, no duplicate; no prompt was replayed by the restore.
      await expect(crashRow(page)).toHaveCount(1);
      await expect(page.locator("#app .row.user")).toHaveCount(1);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("host refusals (52-06)", () => {
  test("a missing agent definition shows one error notice with the host sentence, spawns nothing and keeps the crash row", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ globalSmoke: false, crashOnPrompt: true });
    const frames = sentFrames<{ command?: string }>(page);
    let control: Awaited<ReturnType<typeof controlSocket>> | undefined;
    try {
      await page.goto(ctx.server.url);
      await openProject(page, ctx.server.url, ctx.project);
      const projectId = await projectIdOf(page);
      control = await controlSocket(page, { command: "configuration/agent-definition-save", projectId });
      control.send({ command: "configuration/agent-definition-save", projectId, scope: "project", name: "smoke", agentDefinition: ctx.terminalAgentDefinition, expectedRevision: null });
      const saved = await control.waitFor(frame => frame.t === "configuration/saved" || frame.t === "configuration/rejected", "agent definition saved");
      expect(saved.t).toBe("configuration/saved");

      // Launch through the project override, then remove it — the live chat stays.
      control.send({ command: "welcome/click", projectId, name: "smoke" });
      const consentView = await control.waitFor(frame => frame.t === "view" && (frame.view === "consent" || frame.view === "show-chat"), "launch");
      if (consentView.view === "consent") {
        control.send({ command: "consent/accept", projectId, chatId: consentView.chatId });
        await control.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "chat");
      }
      // The page presents the control-launched chat through its own card.
      if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
      await page.locator("#new-conversation").click();
      await expect(cards(page)).toHaveCount(1);
      await cards(page).first().locator(".card-main").click();
      await dismissLauncher(page);
      await expect(composer(page)).toBeVisible();
      await observeStatus(page);
      await crash(page, ctx);
      control.send({ command: "configuration/agent-definition-remove", projectId, scope: "project", name: "smoke", expectedRevision: saved.entryRevision });
      const removed = await control.waitFor(frame => frame.t === "configuration/removed" || frame.t === "configuration/rejected", "agent definition removed");
      expect(removed.t).toBe("configuration/removed");

      const spawns = ctx.spawnedCount();
      const reconnect = crashRow(page).getByRole("button", { name: "Reconnect" });
      await reconnect.click();
      const notice = noticeRows(page).filter({ hasText: "Reconnect refused" });
      await expect(notice).toHaveCount(1);
      await expect(notice).toHaveClass(/tone-error/);
      await expect(notice).toHaveText(NOTICE_MISSING_AGENT_DEFINITION);
      expect(ctx.spawnedCount()).toBe(spawns);
      await expect(crashRow(page)).toBeVisible();
      expect(await writesMatching(page, /^Reconnect refused: agent definition/)).toHaveLength(1);

      // WR-01: the refusal settles the activation — Reconnect is usable again
      // once the agent definition is restored.
      await expect(reconnect).not.toHaveAttribute("aria-busy", "true");
      await expect(reconnect).not.toHaveAttribute("aria-disabled", "true");
      control.send({ command: "configuration/agent-definition-save", projectId, scope: "project", name: "smoke", agentDefinition: ctx.terminalAgentDefinition, expectedRevision: null });
      const restored = await control.waitFor(frame => frame.t === "configuration/saved" || frame.t === "configuration/rejected", "agent definition restored");
      expect(restored.t).toBe("configuration/saved");
      await reconnect.click();
      await expect.poll(() => frames.filter(frame => frame.command === "chat/reconnect")).toHaveLength(2);
    } finally {
      control?.close();
      await ctx.dispose();
    }
  });

  test("a changed agent definition tuple (revoked consent) shows the consent card for the current definition and spawns nothing", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ crashOnPrompt: true });
    let control: Awaited<ReturnType<typeof controlSocket>> | undefined;
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await crash(page, ctx);
      const projectId = await projectIdOf(page);
      control = await controlSocket(page, { command: "configuration/read", projectId });
      // The chat's own tuple is changed under it, so its grant no longer matches.
      control.send({ command: "configuration/agent-definition-save", projectId, scope: "project", name: "smoke", agentDefinition: { ...ctx.terminalAgentDefinition, args: [SMOKE_AGENT, "--changed"] }, expectedRevision: null });
      const saved = await control.waitFor(frame => frame.t === "configuration/saved", "project agent definition changed");
      expect(saved.t).toBe("configuration/saved");

      const spawns = ctx.spawnedCount();
      await crashRow(page).getByRole("button", { name: "Reconnect" }).click();
      const card = page.locator("#app .consent");
      await expect(card).toHaveCount(1);
      await expect(card.locator(".btn-primary")).toHaveText("Accept");
      await expect(noticeRows(page).filter({ hasText: "Reconnect refused" })).toHaveCount(0);
      expect(ctx.spawnedCount()).toBe(spawns);
      // Declining restores the crashed chat's view without spawning or starting a new chat.
      await card.locator(".btn-secondary").click();
      await expect(card).toHaveCount(0);
      await expect(crashRow(page)).toBeVisible();
      expect(ctx.spawnedCount()).toBe(spawns);
    } finally {
      control?.close();
      await ctx.dispose();
    }
  });
});

test.describe("unsupported, gone and auth-required (52-06)", () => {
  test("an unsupported restore offers Start a new session only, announced once", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ crashOnPrompt: true });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await crash(page, ctx);
      await crashRow(page).getByRole("button", { name: "Reconnect" }).click();
      await expect(recoveryCard(page).locator(".msg")).toHaveText("This agent cannot restore the previous session. Start a new session to continue with new agent context.");
      await expect(recoveryCard(page).locator(".btn-row button")).toHaveCount(1);
      await expect(recoveryCard(page).getByRole("button", { name: "Start a new session" })).toBeVisible();
      await expect(recoveryCard(page).getByRole("button", { name: /Retry|Reconnect and restore/ })).toHaveCount(0);
      expect(await writesMatching(page, /^This agent cannot restore the previous session\./)).toHaveLength(1);
      // Observe-only: no recovery action is ever announced twice.
      await page.waitForTimeout(300);
      expect(await writesMatching(page, /^This agent cannot restore the previous session\./)).toHaveLength(1);
    } finally {
      await ctx.dispose();
    }
  });

  test("a gone session offers Start a new session only", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ restore: "load", restoreGone: true, crashOnPrompt: true });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await crash(page, ctx);
      await crashRow(page).getByRole("button", { name: "Reconnect" }).click();
      await expect(recoveryCard(page).locator(".msg")).toHaveText("This session is no longer available. Start a new session to continue.");
      await expect(recoveryCard(page).locator(".btn-row button")).toHaveCount(1);
      await expect(recoveryCard(page).getByRole("button", { name: "Start a new session" })).toBeVisible();
    } finally {
      await ctx.dispose();
    }
  });

  test("an auth-required restore leaves the card to the sign-in surface, never a competing recovery action", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ restore: "load", restoreAuth: true, crashOnPrompt: true });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await crash(page, ctx);
      await crashRow(page).getByRole("button", { name: "Reconnect" }).click();
      // auth-required is not a recovery kind: no card, no competing action.
      await expect(recoveryCard(page)).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByRole("button", { name: "Start a new session" })).toHaveCount(0);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("explicit new session (52-06)", () => {
  test("the confirm variant, its focus rules, and the draft that moves only on success", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ restore: "resume", restoreFail: true });
    const frames = sentFrames<{ command?: string }>(page);
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await reachRestoreFailed(page, ctx);
      await composer(page).fill("unsent fresh-session draft");
      await expect.poll(() => frames.some(frame => frame.command === "chat/draft" && (frame as { text?: string }).text === "unsent fresh-session draft")).toBe(true);

      // Arm: the confirm variant replaces the actions and focuses Start once.
      await recoveryCard(page).getByRole("button", { name: "Start a new session" }).click();
      await expect(recoveryCard(page).locator(".msg")).toHaveText(/^Start a new session with Stall Agent in .+\? The previous agent context will not carry over\. Your unsent message will be kept\.$/);
      await expect(recoveryCard(page).locator(".btn-row button")).toHaveCount(2);
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Start a new session");

      // Keep this chat dismisses and focuses the non-confirm Start button.
      await recoveryCard(page).getByRole("button", { name: "Keep this chat" }).click();
      await expect(recoveryCard(page).locator(".msg")).toHaveText(/^Could not restore this session with Stall Agent in /);
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Start a new session");
      expect(await cards(page).count()).toBe(1);

      // Confirm creates the new chat; the draft appears there only after success.
      await recoveryCard(page).getByRole("button", { name: "Start a new session" }).click();
      await expect(recoveryCard(page).locator(".msg")).toHaveText(/^Start a new session with Stall Agent in /);
      await recoveryCard(page).getByRole("button", { name: "Start a new session" }).click();
      await expect(cards(page)).toHaveCount(2, { timeout: 30_000 });
      const agentNames = await cards(page).locator(".card-agent").allTextContents();
      expect(agentNames).toHaveLength(2);
      for (const line of agentNames) expect(line).toBe("Stall Agent");
      const agentPaths = await cards(page).locator(".card-agent").evaluateAll(rows => rows.map(row => row.getAttribute("title")));
      expect(new Set(agentPaths)).toEqual(new Set([ctx.project]));

      // The draft moved to the new chat only after the host confirmed it.
      const newCard = cards(page).filter({ has: page.locator(".card-title", { hasText: "Conversation 2" }) });
      await expect(newCard).toHaveCount(1);
      await newCard.locator(".card-main").click();
      await expect(page.locator("#chat-region-title")).toHaveText("Conversation 2");
      await expect(composer(page)).toHaveValue("unsent fresh-session draft", { timeout: 20_000 });
      // The old chat kept its transcript and no longer holds the moved draft.
      const oldCard = cards(page).filter({ has: page.locator(".card-title", { hasText: "Conversation 1" }) });
      await oldCard.locator(".card-main").click();
      await expect(composer(page)).toHaveValue("");
      await expect(timeline(page)).toContainText("Smoke stream");


    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("multi-tab lease isolation (52-06)", () => {
  test("tab A arms and tab B sees no card; a confirm wins once and the late loser gets one stale warning", async ({ page, context }) => {
    test.setTimeout(150_000);
    const ctx = await recoveryServer({ restore: "resume" });
    let second: Page | undefined;
    try {
      await openChat(page, ctx.server.url, ctx.project);
      second = await context.newPage();
      await presentExistingChat(second, ctx.server.url, ctx.project);
      await observeStatus(second);

      await prompt(page, "hold this turn");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      await expect(stalledCard(second)).toBeVisible({ timeout: 20_000 });

      // Tab A arms: only A renders the confirmation, B announces nothing.
      await stalledCard(page).getByRole("button", { name: "Restart…" }).click();
      await expect(restartCard(page)).toBeVisible();
      await expect(restartCard(second)).toHaveCount(0);
      expect(await writesMatching(second, /^Restart Stall Agent in/)).toHaveLength(0);

      // B may arm its own independent lease.
      await stalledCard(second).getByRole("button", { name: "Restart…" }).click();
      await expect(restartCard(second)).toBeVisible();
      const lateConfirm = await restartCard(second).getByRole("button", { name: "Restart now" }).elementHandle();

      // A confirms first; the shared lifecycle change withdraws B's card silently.
      await restartCard(page).getByRole("button", { name: "Restart now" }).click();
      await expect(restartCard(second)).toHaveCount(0, { timeout: 20_000 });
      await expect.poll(() => ctx.restoreCount("resume")).toBe(1);
      expect(await noticeRows(second).count()).toBe(0);
      expect(await writesMatching(second, /no longer valid/)).toHaveLength(0);

      // The losing tab's late confirm is answered with exactly one warning.
      await lateConfirm!.evaluate(el => (el as HTMLElement).click());
      const stale = noticeRows(second).first();
      await expect(stale).toHaveClass(/tone-warning/);
      await expect(stale).toHaveText(STALE_RESTART);
      await expect(noticeRows(second)).toHaveCount(1);
      expect(await writesMatching(second, /no longer valid/)).toHaveLength(1);
      expect(await ctx.restoreCount("resume")).toBe(1);
    } finally {
      await second?.close();
      await ctx.dispose();
    }
  });
});

test.describe("post-restore re-present (52-06)", () => {
  test("a load restore installs one row set, no empty flash and keeps a pinned viewport pinned", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ restore: "load", restoreReplayChunks: 30 });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await prompt(page, "bulk: long transcript");
      await expect(page.locator("#app .row.image")).toHaveCount(500, { timeout: 90_000 });
      await prompt(page, "hold this turn");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });

      const tl = timeline(page);
      await tl.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await page.waitForTimeout(400);
      const pinnedBefore = await tl.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
      expect(pinnedBefore).toBeLessThan(40);

      // Record the smallest row population seen during the restore.
      await page.evaluate(() => {
        const el = document.querySelector("#app [data-role='timeline']");
        (window as unknown as { __minRows: number }).__minRows = el?.children.length ?? 0;
        if (el === null) return;
        new MutationObserver(() => {
          const state = window as unknown as { __minRows: number };
          if (el.children.length < state.__minRows) state.__minRows = el.children.length;
        }).observe(el, { childList: true });
      });
      const idsBefore = await tl.evaluate(el => Array.from(el.querySelectorAll<HTMLElement>("[data-id]")).map(row => row.dataset.id));

      await stalledCard(page).getByRole("button", { name: "Restart…" }).click();
      await restartCard(page).getByRole("button", { name: "Restart now" }).click();
      await expect.poll(() => ctx.restoreCount("load")).toBe(1, { timeout: 30_000 });
      await expect(stalledCard(page)).toHaveCount(0, { timeout: 30_000 });
      await page.waitForTimeout(500);

      // Exactly one row set: the load replay replaced the retained rows once.
      const idsAfter = await tl.evaluate(el => Array.from(el.querySelectorAll<HTMLElement>("[data-id]")).map(row => row.dataset.id));
      expect(idsAfter).toEqual([...new Set(idsAfter)]);
      expect(idsAfter).not.toEqual(idsBefore);
      await expect(page.locator("#app [data-role='timeline'] .row.tool").filter({ hasText: "Replayed fragment" })).toHaveCount(30);
      await expect(page.locator("#app .row.image")).toHaveCount(0);
      expect(await page.locator("#app .row.crash").count()).toBe(0);
      expect(await page.evaluate(() => (window as unknown as { __minRows: number }).__minRows)).toBeGreaterThan(0);
      // Scroll anchoring settles after the re-presented row set has laid out.
      await expect.poll(async () => tl.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(40);
    } finally {
      await ctx.dispose();
    }
  });

  test("a failed reconnect rolls back to the pre-restore rows exactly once and keeps one crash row", async ({ page }) => {
    test.setTimeout(120_000);
    const ctx = await recoveryServer({ restore: "resume", restoreFail: true, crashOnPrompt: true });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await prompt(page, "settle a turn");
      await expect(page.locator("#app .row.user")).toHaveCount(1);
      await crash(page, ctx);
      const idsBefore = await timeline(page).evaluate(el => Array.from(el.querySelectorAll<HTMLElement>("[data-id]")).map(row => row.dataset.id));
      expect(await page.locator("#app .row.crash").count()).toBe(1);

      await crashRow(page).getByRole("button", { name: "Reconnect" }).click();
      await expect(recoveryCard(page).locator(".msg")).toHaveText(/^Could not restore this session with Stall Agent in /, { timeout: 30_000 });
      await page.waitForTimeout(400);
      const idsAfter = await timeline(page).evaluate(el => Array.from(el.querySelectorAll<HTMLElement>("[data-id]")).map(row => row.dataset.id));
      // Retained rows survive exactly once (prefix), then only new live content.
      expect(idsAfter.slice(0, idsBefore.length)).toEqual(idsBefore);
      expect(idsAfter).toEqual([...new Set(idsAfter)]);
      expect(await page.locator("#app .row.crash").count()).toBe(1);
    } finally {
      await ctx.dispose();
    }
  });
});

test.describe("announcement uniqueness (52-06)", () => {
  test("snapshots, focus moves and another tab's actions write nothing", async ({ page, context }) => {
    test.setTimeout(150_000);
    const ctx = await recoveryServer({ restore: "resume" });
    let second: Page | undefined;
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await prompt(page, "hold this turn");
      await expect(stalledCard(page)).toBeVisible({ timeout: 20_000 });
      expect(await writesMatching(page, /^No agent activity for/)).toHaveLength(1);

      // Another tab's action and this tab's focus moves announce nothing.
      second = await context.newPage();
      await presentExistingChat(second, ctx.server.url, ctx.project);
      await observeStatus(second);
      await stalledCard(page).getByRole("button", { name: "Restart…" }).click();
      await expect(restartCard(page)).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Restart now");
      await page.keyboard.press("Tab");
      await expect(restartCard(second)).toHaveCount(0);
      expect(await writesMatching(second, /^Restart Stall Agent in/)).toHaveLength(0);
      expect(await writesMatching(second, /^No agent activity for/)).toHaveLength(0);

      // A re-present (snapshot) of a chat holding a recovery kind is silent.
      await restartCard(page).getByRole("button", { name: "Keep waiting" }).click();
      // 2D: the arming tab's card headline is announced once (its own action); no other write.
      expect(await writesMatching(page, /^Restart Stall Agent in/)).toHaveLength(1);
      await expectStatusNot(page, STALE_RESTART);
    } finally {
      await second?.close();
      await ctx.dispose();
    }
  });
});
