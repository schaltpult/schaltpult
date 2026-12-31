// 57-11 (EVID-03, HIST-02, HIST-04, HIST-05, HIST-06, T-57-36, T-57-37): the
// phase-sized history and discovery workload in real Chromium against the real
// built server, bundle and a real stdio history agent. Two projects, three
// pages (two on P1, one on P2), each in its own browser context. Every latency
// is measured IN THE PAGE with performance.now() around a real DOM click and
// the observable DOM change it causes; no sleep sits in a measured region, no
// route is intercepted, nothing is stubbed.
//
// Budgets are the literal shared constants in test/support/workloadStats:
// load-more click to appended rows and focusing an already-open session each
// have a p95 of at most 500 ms (the comparison is less than or equal);
// expand-to-first-page starts a child process and is held to a 5000 ms ceiling.
// The milestone G-CLOSEOUT soak is NOT RUN here.
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { realpath, rm } from "node:fs/promises";
import { chooseUrl, openChat } from "./support/openChat";
import { isRetired, openHistoryProject, startHistoryServer } from "./support/historyFixture";
import { agentRow, loadMoreRow, sessionRows } from "./support/agentsRegion";
import { commandsSince, sentFrames, type WireFrame } from "./support/frames";
import { collectErrors } from "./support/pageErrors";
import { test, tempDir } from "./support/serverHarness";
import {
  EXPAND_CEILING_MS,
  FOCUS_P95_BUDGET_MS,
  LOAD_MORE_P95_BUDGET_MS,
  percentile,
  summarize,
} from "../../support/workloadStats";
import { EXTREME } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: EXTREME });

const SESSIONS = 120;
const PAGE_SIZE = 20;
const REPLAY_ITEMS = 200;
const SAMPLES_PER_PAGE = 10;
type Until =
  | { kind: "rows"; atLeast: number }
  | { kind: "selected"; chatId: string };

/**
 * Click a real element in the page and resolve with the milliseconds until the
 * observable DOM change, both read from performance.now() inside the page. The
 * observer is installed before the click; the wait is the change itself.
 */
function measureClick(page: Page, click: { selector: string; labelStart?: string }, until: Until): Promise<number> {
  return page.evaluate(({ click, until }) => new Promise<number>((resolve, reject) => {
    const rowCount = (): number => document.querySelectorAll("#agents-region [data-role='agents-row'][data-kind='session']").length;
    const reached = (): boolean => until.kind === "rows"
      ? rowCount() >= until.atLeast
      : (document.querySelector("#running-region [data-role='running-card'].selected") as HTMLElement | null)?.dataset.chatId === until.chatId;
    const candidates = [...document.querySelectorAll<HTMLElement>(click.selector)];
    const target = click.labelStart === undefined
      ? candidates[0]
      : candidates.find(candidate => ((candidate.querySelector("[data-role='row-label']") ?? candidate).textContent ?? "").trim().startsWith(click.labelStart!));
    if (target === undefined) {
      reject(new Error(`no element for ${click.selector} ${click.labelStart ?? ""}`));
      return;
    }
    const observer = new MutationObserver(() => {
      if (!reached()) return;
      observer.disconnect();
      resolve(performance.now() - started);
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    const started = performance.now();
    target.click();
  }), { click, until });
}

/**
 * The one non-agents command a presented chat emits while its page navigates:
 * the viewport anchor report (chat/anchor). It records where the transcript is
 * scrolled for this tab, is answered by no agent request, and is the same kind
 * of local host-state report the Phase 56 workload allows (child/viewport).
 */
const LOCAL_VIEWPORT_COMMANDS = new Set(["chat/anchor"]);

const AGENT_ROW = "#agents-region [data-role='agents-row'][data-kind='agent']";
const LOAD_MORE_ROW = "#agents-region [data-role='agents-row']:is([data-kind='hint'],[data-kind='load-more'])";
const SESSION_ROW = "#agents-region [data-role='agents-row'][data-kind='session']";

type Tab = {
  name: string;
  page: Page;
  frames: WireFrame[];
  errors: { pageErrors: string[]; consoleErrors: string[] };
  /** Wire commands sent while a measured step ran. */
  measuredCommands: string[];
  rows: number;
  /** The two sessions this page reopens, and the chat each one became. */
  sessions: [string, string];
  chats: Map<string, string>;
  expandMs: number[];
  loadMoreMs: number[];
  focusMs: number[];
};

const rowCount = (tab: Tab): Promise<number> => sessionRows(tab.page).count();

test("phase-sized history workload stays fast, request-free to browse and resource-clean in a real browser", async ({ browser, page, context }, testInfo) => {
  const ctx = await startHistoryServer({
    env: { HISTORY_SESSIONS: String(SESSIONS), HISTORY_PAGE: String(PAGE_SIZE), HISTORY_REPLAY_ITEMS: String(REPLAY_ITEMS) },
  });
  const project2 = await realpath(await tempDir("acp-history-project2-"));
  const extraContexts: BrowserContext[] = [];
  const origin = new URL(ctx.server.url).origin;
  try {
    // P1 page one: the real chat launch records capability and consent for P1.
    const tab1: Tab = newTab("page1", page, ["hist-session-120", "hist-session-119"]);
    await openChat(page, ctx.server.url, ctx.project);
    await expect.poll(() => ctx.pids(), { timeout: 20_000 }).toHaveLength(1);

    // Pages two and three get their own browser contexts sharing the signed-in
    // session cookie (the bootstrap token is single use).
    const storage = await context.storageState();
    const context2 = await browser.newContext({ storageState: storage });
    const context3 = await browser.newContext({ storageState: storage });
    extraContexts.push(context2, context3);
    const tab2 = newTab("page2", await context2.newPage(), ["hist-session-118", "hist-session-117"]);
    await tab2.page.goto(chooseUrl(origin));
    await openHistoryProject(tab2.page, ctx.server.url, ctx.project);
    // P2 page: its own real chat launch records P2's capability and consent.
    const tab3 = newTab("page3", await context3.newPage(), ["hist-session-120", "hist-session-119"]);
    await tab3.page.goto(chooseUrl(origin));
    await openChat(tab3.page, ctx.server.url, project2);
    await expect.poll(() => ctx.pids(), { timeout: 20_000 }).toHaveLength(2);
    const tabs = [tab1, tab2, tab3];
    const chatPidsBefore = await ctx.pids();
    const markerBase = (await ctx.markerLines()).length;

    // Phase 1: every page expands the same agent: three independent children.
    for (const tab of tabs) {
      tab.expandMs.push(await measured(tab, () => measureClick(tab.page, { selector: AGENT_ROW, labelStart: "History Agent" }, { kind: "rows", atLeast: PAGE_SIZE })));
      await expect(sessionRows(tab.page)).toHaveCount(PAGE_SIZE);
      tab.rows = PAGE_SIZE;
    }
    await expect.poll(() => ctx.pids(), { timeout: 30_000 }).toHaveLength(5);
    const discoveryPids = (await ctx.pids()).slice(chatPidsBefore.length);
    expect(new Set(discoveryPids).size, "three distinct discovery children").toBe(3);
    // Browsing so far cost the agents only initialize and session/list.
    expect(unexpectedAgentLines(await ctx.markerLines(), markerBase)).toEqual([]);

    // Phase 2: interleaved load-more, five per page, other pages untouched.
    for (let step = 1; step <= 5; step++) {
      for (const tab of tabs) {
        const target = PAGE_SIZE * (step + 1);
        tab.loadMoreMs.push(await measured(tab, () => measureClick(tab.page, { selector: LOAD_MORE_ROW, labelStart: "Load more" }, { kind: "rows", atLeast: target })));
        await expect(sessionRows(tab.page)).toHaveCount(target);
        tab.rows = target;
        // Every other page keeps exactly the rows its own cursor produced.
        for (const other of tabs.filter(candidate => candidate !== tab)) {
          expect(await rowCount(other), `${other.name} rows unchanged by ${tab.name}`).toBe(other.rows);
        }
      }
    }
    for (const tab of tabs) {
      await expect(sessionRows(tab.page)).toHaveCount(SESSIONS);
      await expect(loadMoreRow(tab.page)).toHaveCount(0);
    }
    // The exhausted cursors retired all three discovery children.
    for (const pid of discoveryPids) await expect.poll(() => isRetired(pid), { timeout: 10_000 }).toBe(true);

    // Phase 3: collapse everywhere, then expand again over fresh children.
    for (const tab of tabs) {
      await agentRow(tab.page).click();
      await expect(sessionRows(tab.page)).toHaveCount(0);
      tab.rows = 0;
    }
    for (const tab of tabs) {
      tab.expandMs.push(await measured(tab, () => measureClick(tab.page, { selector: AGENT_ROW, labelStart: "History Agent" }, { kind: "rows", atLeast: PAGE_SIZE })));
      await expect(sessionRows(tab.page)).toHaveCount(PAGE_SIZE);
      tab.rows = PAGE_SIZE;
    }
    await expect.poll(() => ctx.pids(), { timeout: 30_000 }).toHaveLength(8);

    // Phase 4: each page explicitly reopens two sessions (one load request
    // each); the replayed transcript lands in the page.
    const loadsBefore = (await ctx.markerLines()).filter(line => line.startsWith("session-load")).length;
    expect(loadsBefore).toBe(0);
    for (const tab of tabs) {
      for (const sessionId of tab.sessions) {
        const label = `History ${sessionId.slice("hist-session-".length)}`;
        const row = tab.page.locator(SESSION_ROW).filter({ has: tab.page.locator("[data-role='row-label']", { hasText: new RegExp(`^${label}$`) }) });
        await row.click();
        await expect(tab.page.locator("[data-role='load-overlay']")).toBeHidden({ timeout: 60_000 });
        await expect(tab.page.locator(SESSION_ROW).locator("[data-role='row-label']", { hasText: `${label} (open in Chat)` })).toHaveCount(1);
        const selected = await tab.page.locator("#running-region [data-role='running-card'].selected").getAttribute("data-chat-id");
        expect(selected, `${tab.name} presents the chat opened for ${sessionId}`).not.toBeNull();
        tab.chats.set(sessionId, selected!);
      }
      expect(new Set(tab.chats.values()).size, `${tab.name}: two distinct chats`).toBe(2);
      await expect(tab.page.locator("[data-role='timeline']")).toContainText(`Replayed item ${REPLAY_ITEMS}`, { timeout: 30_000 });
    }
    const afterReopens = await ctx.markerLines();
    const loads = afterReopens.filter(line => line.startsWith("session-load"));
    expect(loads.sort()).toEqual([
      "session-load hist-session-117", "session-load hist-session-118",
      "session-load hist-session-119", "session-load hist-session-119",
      "session-load hist-session-120", "session-load hist-session-120",
    ]);
    expect(afterReopens.filter(line => line.startsWith("session-new")).length, "a reopen creates no session").toBe(0);
    await expect.poll(() => ctx.pids(), { timeout: 30_000 }).toHaveLength(14);
    const markerBeforeFocus = await ctx.markerLines();

    // Phase 5: focusing an already-open session, ten per page, interleaved.
    for (let round = 0; round < SAMPLES_PER_PAGE / 2; round++) {
      for (const tab of tabs) {
        for (const sessionId of tab.sessions) {
          const label = `History ${sessionId.slice("hist-session-".length)}`;
          tab.focusMs.push(await measured(tab, () => measureClick(
            tab.page,
            { selector: SESSION_ROW, labelStart: label },
            { kind: "selected", chatId: tab.chats.get(sessionId)! },
          )));
        }
      }
    }
    expect(await ctx.markerLines(), "focusing an open session caused no ACP request of any kind").toEqual(markerBeforeFocus);

    // Phase 6: five more load-more per page (ten in all) from the second sweep.
    for (let step = 1; step <= 5; step++) {
      for (const tab of tabs) {
        const target = PAGE_SIZE * (step + 1);
        tab.loadMoreMs.push(await measured(tab, () => measureClick(tab.page, { selector: LOAD_MORE_ROW, labelStart: "Load more" }, { kind: "rows", atLeast: target })));
        await expect(sessionRows(tab.page)).toHaveCount(target);
        tab.rows = target;
      }
    }

    // Collect the evidence before anything is released.
    const loadMoreAll = tabs.flatMap(tab => tab.loadMoreMs);
    const focusAll = tabs.flatMap(tab => tab.focusMs);
    const expandAll = tabs.flatMap(tab => tab.expandMs);
    const perPage = tabs.map(tab => ({
      page: tab.name,
      loadMore: summarize(tab.loadMoreMs),
      focus: summarize(tab.focusMs),
      expand: summarize(tab.expandMs),
    }));
    const metrics = {
      sessions: SESSIONS,
      pageSize: PAGE_SIZE,
      replayItems: REPLAY_ITEMS,
      pages: tabs.length,
      loadMore: summarize(loadMoreAll),
      focus: summarize(focusAll),
      expand: summarize(expandAll),
      perPage,
    };
    testInfo.annotations.push({ type: "PHASE57_WORKLOAD", description: JSON.stringify(metrics) });
    console.log(`PHASE57_WORKLOAD ${JSON.stringify({ case: "browser", ...metrics })}`);

    for (const tab of tabs) {
      expect(tab.loadMoreMs.length, `${tab.name} load-more samples`).toBe(SAMPLES_PER_PAGE);
      expect(tab.focusMs.length, `${tab.name} focus samples`).toBe(SAMPLES_PER_PAGE);
      const loadMoreP95 = percentile(tab.loadMoreMs, 0.95);
      const focusP95 = percentile(tab.focusMs, 0.95);
      expect(loadMoreP95, `${tab.name} load-more p95 ${loadMoreP95}ms`).toBeLessThanOrEqual(LOAD_MORE_P95_BUDGET_MS);
      expect(focusP95, `${tab.name} focus p95 ${focusP95}ms`).toBeLessThanOrEqual(FOCUS_P95_BUDGET_MS);
      expect(Math.max(...tab.expandMs), `${tab.name} expand max`).toBeLessThanOrEqual(EXPAND_CEILING_MS);
      // Only agents commands and the local viewport report crossed the wire
      // during the measured steps; no consent or auth frame, no prompt, no
      // stop and no ACP session command.
      const stray = tab.measuredCommands.filter(command => !command.startsWith("agents/") && !LOCAL_VIEWPORT_COMMANDS.has(command));
      expect(stray, `${tab.name} measured steps sent agents commands and viewport reports only`).toEqual([]);
      expect(tab.measuredCommands.filter(command => /^(consent|auth)\//.test(command)), `${tab.name} sent no consent or auth frame`).toEqual([]);
      // The capture saw the real socket: each measured kind sent its command.
      // The viewport report is timing-dependent, so it is excluded from the exact set.
      expect(
        [...new Set(tab.measuredCommands.filter(command => !LOCAL_VIEWPORT_COMMANDS.has(command)))].sort(),
        `${tab.name} wire record`,
      ).toEqual(["agents/load-more", "agents/open-session", "agents/toggle-expand"]);
    }
    expect(percentile(loadMoreAll, 0.95)).toBeLessThanOrEqual(LOAD_MORE_P95_BUDGET_MS);
    expect(percentile(focusAll, 0.95)).toBeLessThanOrEqual(FOCUS_P95_BUDGET_MS);
    for (const tab of tabs) {
      expect(tab.errors.pageErrors, `${tab.name} page errors`).toEqual([]);
      expect(tab.errors.consoleErrors, `${tab.name} console errors`).toEqual([]);
    }

    // Release: every page closes; the only agent processes left are the live
    // chats' (two launched, six reopened), and a server stop retires them all.
    const allPids = await ctx.pids();
    for (const tab of tabs) await tab.page.close();
    for (const pid of allPids.slice(0, 2)) expect(await isRetired(pid), "a launched chat is still live").toBe(false);
    await ctx.server.dispose();
    for (const pid of allPids) await expect.poll(() => isRetired(pid), { timeout: 15_000 }, ).toBe(true);
  } finally {
    for (const extra of extraContexts) await extra.close().catch(() => {});
    await ctx.dispose();
    await rm(project2, { recursive: true, force: true });
  }

  function newTab(name: string, tabPage: Page, sessions: [string, string]): Tab {
    // Frame and error capture precede the navigation so the record is real.
    return {
      name,
      page: tabPage,
      frames: sentFrames(tabPage),
      errors: collectErrors(tabPage),
      measuredCommands: [],
      rows: 0,
      sessions,
      chats: new Map(),
      expandMs: [],
      loadMoreMs: [],
      focusMs: [],
    };
  }

  /** Run one measured step and keep the wire commands it caused. */
  async function measured(tab: Tab, step: () => Promise<number>): Promise<number> {
    const from = tab.frames.length;
    const value = await step();
    tab.measuredCommands.push(...commandsSince(tab.frames, from));
    return value;
  }
});

/** Marker lines gained since an index that are not initialize/list traffic. */
function unexpectedAgentLines(lines: readonly string[], from: number): string[] {
  return lines.slice(from).filter(line => !/^(pid:\d+|agent-started|initialize|session-list .*|transport-closed)$/.test(line));
}
