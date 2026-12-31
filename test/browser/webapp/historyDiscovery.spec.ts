// 57-10 (HIST-02..HIST-05): history discovery, consent, sign-in and two-tab
// independence in real Chromium against the real built server, bundle and a
// real stdio agent. Every case starts its own server over its own state root;
// nothing is intercepted, stubbed or called from the page to fake a result.
import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chooseUrl, openChat, openProjectTab } from "./support/openChat";
import {
  isRetired,
  openHistoryProject,
  seedEntry,
  seededHistoryScene,
  startHistoryServer,
  type HistoryServerContext,
} from "./support/historyFixture";
import {
  agentRow,
  agentRowNamed,
  closeDrawer,
  consentRow,
  hintRow,
  inlineBlock,
  loadMoreRow,
  sessionRows,
} from "./support/agentsRegion";
import { chatOrAuthFrames, commandsSince, sentFrames } from "./support/frames";
import { collectErrors } from "./support/pageErrors";
import { test } from "./support/serverHarness";
import { typePrompt } from "./support/composer";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");
const LOCAL_CODE_WARNING =
  "This agent runs local code on your machine: it can read and modify files and execute commands in the chosen working directory.";

test("an expanded agent lists its own sessions, paginates and collapses over one child (HIST-02)", async ({ page }) => {
  const ctx: HistoryServerContext = await startHistoryServer({ env: { HISTORY_SESSIONS: "3", HISTORY_PAGE: "2" } });
  const frames = sentFrames(page);
  const errors = collectErrors(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect.poll(() => ctx.pids(), { timeout: 20_000 }).toHaveLength(1);
    const chatPids = await ctx.pids();

    const mark = frames.length;
    await agentRow(page).click();
    await expect(agentRow(page)).toHaveAttribute("aria-expanded", "true");
    await expect(sessionRows(page)).toHaveCount(2);

    // Agent-listed rows name their source; the live list is exclusive, so the
    // chat this page created has no row here.
    const labels = await sessionRows(page).locator("[data-role='row-label']").allTextContents();
    expect(labels).toEqual(["History 03", "History 02"]);
    for (const row of await sessionRows(page).locator("[data-role='row-label']").all()) {
      expect(await row.getAttribute("title")).toContain("Source: Agent-listed history");
    }

    // One trailing Load more… leaf (the final child of the branch), and no
    // consent card or chat/auth frame appeared for the expansion.
    await expect(loadMoreRow(page)).toHaveCount(1);
    expect(await page.locator("#agents-region [data-role='agents-row']").last().textContent()).toContain("Load more…");
    await expect(page.locator("#app .consent")).toHaveCount(0);
    const sent = commandsSince(frames, mark);
    expect(chatOrAuthFrames(sent)).toEqual([]);
    expect(sent).toContain("agents/toggle-expand");
    expect(sent.filter(command => !command.startsWith("agents/"))).toEqual([]);

    // Exactly one new agent child for the sweep.
    await expect.poll(() => ctx.pids()).toHaveLength(2);
    const sweepPid = (await ctx.pids())[1]!;

    await loadMoreRow(page).click();
    await expect(sessionRows(page)).toHaveCount(3);
    expect(await sessionRows(page).locator("[data-role='row-label']").allTextContents()).toEqual(["History 03", "History 02", "History 01"]);
    await expect(loadMoreRow(page)).toHaveCount(0);
    // Pagination reuses the same child (no third spawn) ...
    expect(await ctx.pids()).toHaveLength(2);
    // ... and the exhausted cursor is a terminal outcome: the child retires.
    await expect.poll(() => isRetired(sweepPid), { timeout: 10_000 }).toBe(true);

    await agentRow(page).click();
    await expect(agentRow(page)).toHaveAttribute("aria-expanded", "false");
    await expect(sessionRows(page)).toHaveCount(0);

    // Collapse with a cursor still remaining releases the child.
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(2);
    await expect(loadMoreRow(page)).toHaveCount(1);
    await expect.poll(() => ctx.pids()).toHaveLength(3);
    const collapsedPid = (await ctx.pids())[2]!;
    expect(await isRetired(collapsedPid)).toBe(false);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(0);
    await expect.poll(() => isRetired(collapsedPid), { timeout: 10_000 }).toBe(true);
    // The live chat's own child is untouched by every collapse.
    expect(await isRetired(chatPids[0]!)).toBe(false);

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("agent-supplied titles render as text, never as markup (T-57-34)", async ({ page }) => {
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "2", HISTORY_PAGE: "2", HISTORY_TITLES: "markup" } });
  const errors = collectErrors(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(2);
    const first = sessionRows(page).first().locator("[data-role='row-label']");
    await expect(first).toHaveText("<img src=x onerror=\"window.__historyXss=1\"><b>History</b>");
    // No element was created from the title, and no handler ran.
    await expect(sessionRows(page).first().locator("img, b")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __historyXss?: unknown }).__historyXss)).toBeUndefined();
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("the inline consent block shows the literal argv, grants nothing on open and grants once durably (HIST-02)", async ({ page }) => {
  const scene = await seededHistoryScene(page, {
    capabilities: { sessionList: true, loadSession: true, sessionResume: false },
    entries: [seedEntry("earlier-01", "Earlier 01", Date.now() - 120_000), seedEntry("earlier-02", "Earlier 02", Date.now() - 60_000)],
    history: { HISTORY_SESSIONS: "2", HISTORY_PAGE: "2" },
  });
  const ctx = scene.ctx;
  const frames = sentFrames(page);
  const errors = collectErrors(page);
  try {
    await scene.open(page);
    await agentRow(page).click();
    await expect(agentRow(page)).toHaveAttribute("aria-expanded", "true");

    // Consent absent: the two local rows stay, one trailing grant leaf.
    await expect(sessionRows(page)).toHaveCount(2);
    expect(await sessionRows(page).locator("[data-role='row-label']").allTextContents()).toEqual(["Earlier 02", "Earlier 01"]);
    for (const row of await sessionRows(page).locator("[data-role='row-label']").all()) {
      expect(await row.getAttribute("title")).toContain("Source: Local history");
    }
    await expect(consentRow(page)).toHaveCount(1);
    expect(await page.locator("#agents-region [data-role='agents-row']").last().textContent()).toContain("Grant access…");
    // No bare grant exists before the block is open.
    await expect(page.getByRole("button", { name: "Grant discovery access" })).toHaveCount(0);
    // The wire is observed: the expansion itself was seen.
    expect(commandsSince(frames, 0)).toContain("agents/toggle-expand");

    const mark = frames.length;
    await consentRow(page).click();
    const block = inlineBlock(page);
    await expect(block).toBeVisible();
    await expect(block).toBeFocused();
    await expect(block).toHaveAttribute("data-kind", "consent");
    await expect(block.locator("[data-role='agents-inline-prompt']")).toHaveText("Allow this agent to list its saved sessions?");

    const facts = block.locator("[data-role='agents-inline-fact']");
    await expect(facts).toHaveCount(2);
    await expect(facts.nth(0).locator("[data-role='agents-inline-mono']")).toHaveText(`${process.execPath} ${HISTORY_AGENT}`);
    await expect(facts.nth(1).locator("[data-role='agents-inline-mono']")).toHaveText(ctx.project);
    await expect(block.locator("[data-role='agents-inline-note']")).toHaveText([LOCAL_CODE_WARNING]);
    await expect(block.locator("[data-role='agents-inline-action']")).toHaveText("Grant discovery access");
    await expect(block.locator("[data-role='agents-inline-cancel']")).toHaveText("Cancel grant");

    // The grant button is the only accent surface in the region.
    const accent = await page.evaluate(() => {
      const button = document.querySelector("#agents-region [data-role='agents-inline-action']") as HTMLElement | null;
      if (button === null) return { background: "", matching: -1 };
      const background = getComputedStyle(button).backgroundColor;
      const matching = [...document.querySelectorAll("#agents-region *")]
        .filter(element => getComputedStyle(element).backgroundColor === background).length;
      return { background, matching };
    });
    expect(accent.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(accent.matching).toBe(1);

    // Opening it sends nothing.
    expect(commandsSince(frames, mark)).toEqual([]);

    // Escape closes it and returns focus to the owning row.
    await block.locator("[data-role='agents-inline-cancel']").focus();
    await page.keyboard.press("Escape");
    await expect(block).toBeHidden();
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.rowId)).toBe("agent:smoke:consent");
    expect(commandsSince(frames, mark)).toEqual([]);

    // Cancel grant closes it the same way.
    await consentRow(page).click();
    await expect(block).toBeVisible();
    await block.locator("[data-role='agents-inline-cancel']").click();
    await expect(block).toBeHidden();
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.rowId)).toBe("agent:smoke:consent");
    expect(commandsSince(frames, mark)).toEqual([]);
    // Nothing was granted yet: no file, no child.
    await expect(readFile(join(ctx.stateDir, "consent.json"), "utf8")).rejects.toThrow();
    const pidsBefore = await ctx.pids();
    expect(pidsBefore).toEqual([]);

    // Grant sends exactly one agents/consent, then live rows replace the local ones.
    await consentRow(page).click();
    await block.locator("[data-role='agents-inline-action']").click();
    await expect.poll(() => commandsSince(frames, mark).filter(command => command === "agents/consent")).toHaveLength(1);
    // The live rows replace the local ones (the local rows were also two).
    await expect(sessionRows(page).locator("[data-role='row-label']")).toHaveText(["History 02", "History 01"], { timeout: 30_000 });
    for (const row of await sessionRows(page).locator("[data-role='row-label']").all()) {
      expect(await row.getAttribute("title")).toContain("Source: Agent-listed history");
    }
    await expect(consentRow(page)).toHaveCount(0);
    await expect(page.locator("#app .consent")).toHaveCount(0);
    expect(chatOrAuthFrames(commandsSince(frames, mark))).toEqual([]);
    expect(commandsSince(frames, mark).filter(command => command === "agents/consent")).toHaveLength(1);
    await expect.poll(() => ctx.pids(), { timeout: 30_000 }).toHaveLength(1);

    // The grant is durable: one record for this project, one exact agent definition grant.
    const consent = JSON.parse(await readFile(join(ctx.stateDir, "consent.json"), "utf8")) as {
      records?: { projectId?: string; grants?: { agent?: string; command?: string; args?: string[] }[] }[];
    };
    const record = consent.records?.find(candidate => candidate.projectId === scene.projectId);
    expect(record?.grants).toHaveLength(1);
    expect(record?.grants?.[0]).toMatchObject({ agent: "smoke", command: process.execPath, args: [HISTORY_AGENT] });
    // The saved capability that selected the source is the seeded real document.
    const capabilities = JSON.parse(await readFile(join(ctx.stateDir, "session-capabilities.json"), "utf8")) as {
      projects?: Record<string, { agents?: Record<string, { sessionList?: boolean }> }>;
    };
    expect(capabilities.projects?.[scene.projectId]?.agents?.smoke?.sessionList).toBe(true);

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await scene.dispose();
  }
});

test("a snapshot from another agent's chat keeps an open consent block, its facts and focus (HIST-02)", async ({ page, context }) => {
  const scene = await seededHistoryScene(page, {
    capabilities: { sessionList: true, loadSession: true, sessionResume: false },
    entries: [seedEntry("earlier-01", "Earlier 01", Date.now() - 60_000)],
    extraAgents: { other: { displayName: "Other Agent" } },
  });
  const frames = sentFrames(page);
  let second: Page | undefined;
  try {
    await scene.open(page);
    await agentRow(page).click();
    await expect(consentRow(page)).toHaveCount(1);
    // The other agent's branch is cold and unconsented: it asks up front too,
    // and changes once its chat records the capability and the consent.
    await agentRowNamed(page, "Other Agent").click();
    await expect(consentRow(page)).toHaveCount(2);

    // The tree lists Other Agent first, so History Agent's consent row is the
    // last one; its block is the one that must survive the other agent's patch.
    await consentRow(page).last().click();
    const block = inlineBlock(page);
    await expect(block).toBeFocused();
    const factsBefore = await block.locator("[data-role='agents-inline-fact']").allTextContents();
    const mark = frames.length;

    // A real chat with the other agent in a second tab changes the snapshot.
    second = await openProjectTab(context, { server: { url: scene.ctx.server.url }, project: scene.ctx.project });
    await second.locator("#new-conversation").click();
    await second.locator("#launcher-agent").selectOption("other");
    await second.locator("#launcher-start").click();
    const consent = second.locator("#app .consent .btn-primary");
    await expect(async () => {
      if (await consent.count() > 0) await consent.click({ timeout: 2_000 }).catch(() => {});
      expect(await second!.locator("#stop-chat").isVisible()).toBe(true);
    }).toPass({ timeout: 20_000 });
    await typePrompt(second, "hello other agent");
    await expect.poll(async () => (await scene.ctx.extraMarkerLines("other")).filter(line => line.startsWith("prompt-text"))).toHaveLength(1);

    // The first tab's snapshot really changed: the other agent's consent row is gone.
    await expect(consentRow(page)).toHaveCount(1, { timeout: 30_000 });
    // ...and the open block, its facts and its focus survived the patch.
    await expect(block).toBeVisible();
    await expect(block).toHaveAttribute("data-kind", "consent");
    expect(await block.locator("[data-role='agents-inline-fact']").allTextContents()).toEqual(factsBefore);
    expect(await page.evaluate(() => document.activeElement?.closest("[data-role='agents-inline']") !== null)).toBe(true);
    expect(commandsSince(frames, mark).filter(command => command === "agents/consent")).toEqual([]);
  } finally {
    if (second !== undefined) await second.close().catch(() => {});
    await scene.dispose();
  }
});

test("sign-in rows list every advertised method and only the agent method authenticates (HIST-05)", async ({ page }) => {
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "2", HISTORY_AUTH: "required" } });
  const frames = sentFrames(page);
  const errors = collectErrors(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect.poll(() => ctx.pids(), { timeout: 20_000 }).toHaveLength(1);
    await agentRow(page).click();

    await expect(hintRow(page, "Authentication required")).toHaveCount(1);
    const agentMethod = hintRow(page, "Agent login");
    const terminalMethod = hintRow(page, "Terminal login");
    await expect(agentMethod).toHaveCount(1);
    await expect(terminalMethod).toHaveCount(1);
    await expect(sessionRows(page)).toHaveCount(0);
    await expect(terminalMethod.locator("[data-role='row-desc']")).toHaveText("Terminal sign-in — run this method outside the browser.");
    await expect(agentMethod.locator("[data-role='row-desc']")).toHaveText("Sign in with this method.");

    // The terminal row is inert guidance: literal executable, args, cwd and
    // env variable NAMES only — never a value.
    const terminalTitle = await terminalMethod.locator("[data-role='row-label']").getAttribute("title");
    expect(terminalTitle).toContain(process.execPath);
    expect(terminalTitle).toContain("--login");
    expect(terminalTitle).toContain(ctx.project);
    expect(terminalTitle).toContain("HISTORY_TERMINAL_TOKEN");
    expect(terminalTitle).not.toContain("terminal-secret-value");

    const mark = frames.length;
    await terminalMethod.click();
    await terminalMethod.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    expect(commandsSince(frames, mark)).toEqual([]);
    expect((await ctx.markerLines()).filter(line => line.startsWith("authenticate"))).toEqual([]);

    await agentMethod.click();
    await expect.poll(() => commandsSince(frames, mark).filter(command => command === "agents/authenticate")).toHaveLength(1);
    await expect(sessionRows(page)).toHaveCount(2, { timeout: 30_000 });
    expect(await sessionRows(page).locator("[data-role='row-label']").allTextContents()).toEqual(["History 02", "History 01"]);
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("authenticate"))).toEqual(["authenticate agent-login"]);
    expect(commandsSince(frames, mark).filter(command => command === "agents/authenticate")).toHaveLength(1);
    expect(chatOrAuthFrames(commandsSince(frames, mark))).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("two tabs expand, paginate, refresh, collapse and close independently over separate children (HIST-04, HIST-05)", async ({ page, context }) => {
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "3", HISTORY_PAGE: "2" } });
  const errors = collectErrors(page);
  let second: Page | undefined;
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect.poll(() => ctx.pids(), { timeout: 20_000 }).toHaveLength(1);
    let errorsB: ReturnType<typeof collectErrors> | undefined;
    second = await openProjectTab(context, { server: { url: ctx.server.url }, project: ctx.project }, {
      install: async page => { errorsB = collectErrors(page); },
    });

    const pageA = page;
    const pageB = second;
    const rowsA = sessionRows(pageA);
    const rowsB = sessionRows(pageB);
    const agentA = agentRow(pageA);
    const agentB = agentRow(pageB);

    // Expand one tab at a time and wait for its own child: the recorded pid
    // order is the order the children wrote their marker, so two concurrent
    // expansions could swap which pid belongs to which tab under load (57-12).
    await agentA.click();
    await expect(agentA).toHaveAttribute("aria-expanded", "true");
    await expect(rowsA).toHaveCount(2);
    await expect.poll(() => ctx.pids()).toHaveLength(2);
    const [chatPid, sweepA] = await ctx.pids() as [number, number];
    await agentB.click();
    await expect(agentB).toHaveAttribute("aria-expanded", "true");
    await expect(rowsB).toHaveCount(2);
    // Two independent discovery children plus the live chat's own.
    await expect.poll(() => ctx.pids()).toHaveLength(3);
    const sweepB = (await ctx.pids())[2]!;
    expect(new Set([chatPid, sweepA, sweepB]).size).toBe(3);

    // A refreshes with a cursor remaining: a new child replaces A's; B's rows,
    // cursor and child are untouched.
    const bLabels = await rowsB.locator("[data-role='row-label']").allTextContents();
    await agentA.hover();
    await agentA.locator("[data-action='refresh-sessions']").click();
    await expect.poll(() => ctx.pids(), { timeout: 30_000 }).toHaveLength(4);
    const refreshedA = (await ctx.pids())[3]!;
    await expect.poll(() => isRetired(sweepA), { timeout: 10_000 }).toBe(true);
    await expect(rowsA).toHaveCount(2);
    expect(await rowsB.locator("[data-role='row-label']").allTextContents()).toEqual(bLabels);
    await expect(loadMoreRow(pageB)).toHaveCount(1);
    expect(await isRetired(sweepB)).toBe(false);

    // A paginates to the end (its cursor is exhausted, so its child retires);
    // B's rows and cursor are unchanged.
    await loadMoreRow(pageA).click();
    await expect(rowsA).toHaveCount(3);
    await expect.poll(() => isRetired(refreshedA), { timeout: 10_000 }).toBe(true);
    expect(await rowsB.locator("[data-role='row-label']").allTextContents()).toEqual(bLabels);
    await expect(loadMoreRow(pageB)).toHaveCount(1);
    expect(await isRetired(sweepB)).toBe(false);

    // B collapses; A keeps its rows.
    await agentB.click();
    await expect(agentB).toHaveAttribute("aria-expanded", "false");
    await expect(rowsB).toHaveCount(0);
    await expect.poll(() => isRetired(sweepB), { timeout: 10_000 }).toBe(true);
    await expect(rowsA).toHaveCount(3);

    // A refreshes again (a third child of its own) and B expands over its own.
    await agentA.hover();
    await agentA.locator("[data-action='refresh-sessions']").click();
    await expect.poll(() => ctx.pids(), { timeout: 30_000 }).toHaveLength(5);
    const thirdA = (await ctx.pids())[4]!;
    await expect(rowsA).toHaveCount(2);
    await agentB.click();
    await expect(rowsB).toHaveCount(2);
    await expect.poll(() => ctx.pids(), { timeout: 30_000 }).toHaveLength(6);
    const secondB = (await ctx.pids())[5]!;
    expect(await isRetired(thirdA)).toBe(false);

    // A's tab closes: its child is released within two seconds, B's rows, child
    // and the live chat are untouched.
    await pageA.close();
    await expect.poll(() => isRetired(thirdA), { timeout: 2_000 }).toBe(true);
    expect(await isRetired(chatPid)).toBe(false);
    expect(await isRetired(secondB)).toBe(false);
    await expect(rowsB).toHaveCount(2);
    await loadMoreRow(pageB).click();
    await expect(rowsB).toHaveCount(3);
    expect(errors.pageErrors).toEqual([]);
    expect(errorsB!.pageErrors).toEqual([]);
    expect(errorsB!.consoleErrors).toEqual([]);
  } finally {
    if (second !== undefined) await second.close().catch(() => {});
    await ctx.dispose();
  }
});

test("loading, loading more and the pagination error keep every accumulated row (HIST-03)", async ({ page }) => {
  const ctx = await startHistoryServer({
    env: { HISTORY_SESSIONS: "3", HISTORY_PAGE: "2", HISTORY_LIST_DELAY_MS: "1200", HISTORY_LIST_FAIL: "second" },
  });
  const errors = collectErrors(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await agentRow(page).click();
    // First page in flight: one Loading… leaf.
    await expect(hintRow(page, "Loading…")).toHaveCount(1);
    await expect(sessionRows(page)).toHaveCount(2, { timeout: 30_000 });
    await expect(hintRow(page, "Loading…")).toHaveCount(0);

    // Loading more keeps the two rows and swaps only the leaf.
    await loadMoreRow(page).click();
    await expect(hintRow(page, "Loading more…")).toHaveCount(1);
    await expect(sessionRows(page)).toHaveCount(2);
    // The failed second page keeps both accumulated rows and offers a retry.
    await expect(hintRow(page, "Couldn't load more")).toHaveCount(1, { timeout: 30_000 });
    await expect(sessionRows(page)).toHaveCount(2);
    expect(await sessionRows(page).locator("[data-role='row-label']").allTextContents()).toEqual(["History 03", "History 02"]);
    await expect(hintRow(page, "Loading more…")).toHaveCount(0);

    // Collapse and re-expand re-derives the state: the page error is gone.
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(0);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(2, { timeout: 30_000 });
    await expect(hintRow(page, "Couldn't load more")).toHaveCount(0);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a first-page error, an empty live list and a cold folder each show their own leaf (HIST-03)", async ({ page }) => {
  const failing = await startHistoryServer({ env: { HISTORY_SESSIONS: "2", HISTORY_LIST_FAIL: "first" } });
  const empty = await startHistoryServer({ env: { HISTORY_SESSIONS: "0" } });
  const cold = await startHistoryServer({});
  try {
    await openChat(page, failing.server.url, failing.project);
    await agentRow(page).click();
    await expect(hintRow(page, "Couldn't load history")).toHaveCount(1, { timeout: 30_000 });
    await expect(sessionRows(page)).toHaveCount(0);
    // A collapse and re-expand re-requests instead of carrying the old state.
    await agentRow(page).click();
    await expect(hintRow(page, "Couldn't load history")).toHaveCount(0);
    await agentRow(page).click();
    await expect(hintRow(page, "Couldn't load history")).toHaveCount(1, { timeout: 30_000 });
    await failing.dispose();

    await page.goto("about:blank");
    await openChat(page, empty.server.url, empty.project);
    await agentRow(page).click();
    await expect(hintRow(page, "No sessions for this folder")).toHaveCount(1, { timeout: 30_000 });
    await expect(sessionRows(page)).toHaveCount(0);
    await empty.dispose();

    // Cold: no capability, no local entries, no chat, no consent. The agent
    // cannot be spawned without consent, so the branch asks up front instead of
    // showing a dead "No history yet" row.
    await page.goto("about:blank");
    await openHistoryProject(page, cold.server.url, cold.project);
    await agentRow(page).click();
    await expect(consentRow(page)).toHaveCount(1);
    await expect(hintRow(page, "No history yet")).toHaveCount(0);
    await expect(sessionRows(page)).toHaveCount(0);
    await expect(consentRow(page).locator("[data-role='row-desc']")).toHaveText("No local sessions for this folder yet.");
    expect(await cold.pids()).toEqual([]);
  } finally {
    await failing.dispose().catch(() => {});
    await empty.dispose().catch(() => {});
    await cold.dispose();
  }
});

test("a back/forward-cache pagehide leaves the Agents view and its bridge alive (57 IN-04)", async ({ page }) => {
  const ctx: HistoryServerContext = await startHistoryServer({ env: { HISTORY_SESSIONS: "2", HISTORY_PAGE: "2" } });
  const errors = collectErrors(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    // A page entering the bfcache is paused, not destroyed: pagehide fires with
    // persisted=true and the restored document must keep working.
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    });
    await agentRow(page).click();
    await expect(agentRow(page)).toHaveAttribute("aria-expanded", "true");
    await expect(sessionRows(page)).toHaveCount(2);
    expect(errors.pageErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("Refresh on a collapsed live agent expands it and lists without an error (quick-261128-esv)", async ({ page }) => {
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "3", HISTORY_PAGE: "2" } });
  const frames = sentFrames(page);
  const errors = collectErrors(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect.poll(() => ctx.pids(), { timeout: 20_000 }).toHaveLength(1);
    const agent = agentRow(page);
    await expect(agent).toHaveAttribute("aria-expanded", "false");

    await agent.hover();
    const mark = frames.length;
    await agent.locator("[data-action='refresh-sessions']").click();
    await expect(agent).toHaveAttribute("aria-expanded", "true");
    await expect(sessionRows(page)).toHaveCount(2);
    // A served refresh starts the listing; it is not a refusal.
    await expect(page.locator("#agents-region [data-role='row-status']")).toHaveCount(0);
    await expect.poll(() => ctx.pids(), { timeout: 30_000 }).toHaveLength(2);
    expect(commandsSince(frames, mark)).toContain("agents/refresh");
    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a cold agent row offers no Refresh and still expands (quick-261128-esv)", async ({ page }) => {
  const ctx = await startHistoryServer({});
  const errors = collectErrors(page);
  try {
    await openHistoryProject(page, ctx.server.url, ctx.project);
    const agent = agentRow(page);
    await expect(agent).toHaveAttribute("aria-expanded", "false");
    await expect(agent.locator("[data-action='refresh-sessions']")).toHaveCount(0);

    await agent.click();
    await expect(agent).toHaveAttribute("aria-expanded", "true");
    // Unconsented and cold: the branch asks for consent, it does not list.
    await expect(consentRow(page)).toHaveCount(1);
    await expect(agent.locator("[data-action='refresh-sessions']")).toHaveCount(0);
    expect(await ctx.pids()).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("history expands after Open on a recent project, and without a project the row says why", async ({ page }) => {
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "2", HISTORY_PAGE: "2" } });
  try {
    // A real chat records the capability and the durable consent.
    await openChat(page, ctx.server.url, ctx.project);
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(chooseUrl(new URL(ctx.server.url).origin));
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");

    await agentRow(page).click();
    const status = agentRow(page).locator("[data-role='row-status']");
    await expect(status).toHaveText("Open a project to see its history.");
    // The sentence is not clipped by the rail.
    const rowBox = (await agentRow(page).boundingBox())!;
    const statusBox = (await status.boundingBox())!;
    expect(statusBox.x + statusBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);

    if (await page.locator("#shell-drawer").isHidden()) await page.locator("#projects-toggle").click();
    await page.locator("#recents li [data-role='open-recent']").first().click();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await closeDrawer(page);
    await expect(status).toHaveCount(0);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(2);

    // A reload with a project hint but no chat or resume token binds too.
    await page.evaluate(() => {
      for (const key of Object.keys(sessionStorage)) {
        if (/chat|resume/i.test(key)) sessionStorage.removeItem(key);
      }
    });
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-project", /.+/);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(2);
  } finally {
    await ctx.dispose();
  }
});
