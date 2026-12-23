// R2-6 (F12/F16/F17/F18): the rail's shared cards and agent rows, plus the
// launcher's card meta and button copy. CSS only for the shared rail; real
// server + real Chromium.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat, openProject, startAgent } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


const agentDefinition = (displayName: string) => ({
  command: process.execPath,
  args: [SMOKE_AGENT],
  displayName,
});

type AgentMap = Record<string, ReturnType<typeof agentDefinition>>;

async function railServer(extra: AgentMap = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-r2-rail-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-r2-rail-project-")));
  await writeFile(configPath, JSON.stringify({
    alpha: agentDefinition("Alpha Agent"),
    beta: agentDefinition("Beta Agent"),
    smoke: agentDefinition("Smoke Agent"),
    // A prompt's one update arrives after the switch has presented chat 1.
    slow: { ...agentDefinition("Slow Agent"), env: { SMOKE_PROGRESS_DELAY_MS: "1500" } },
    ...extra,
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof railServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const cards = (page: Page) => page.locator("#running-region .card");
const card = (page: Page, index = 0) => cards(page).nth(index);
const agentRows = (page: Page) => page.locator("#agents-region .agents-row.agents-agent");

async function prompt(page: Page, text: string): Promise<void> {
  await expect(composer(page)).toBeEnabled();
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Visible circular marks in one card: the unread span plus the state dot. */
const dotCount = (locator: ReturnType<typeof card>) => locator.evaluate(el => {
  const unread = el.querySelector(".card-status > .unread-dot");
  const state = el.querySelector(".card-status > .card-state");
  const unreadVisible = unread !== null
    && getComputedStyle(unread).display !== "none"
    && unread.getBoundingClientRect().width > 0;
  const dot = state === null ? null : getComputedStyle(state, "::before");
  const stateVisible = dot !== null
    && dot.content !== "none" && dot.content !== "normal"
    && Number.parseFloat(dot.width) > 0 && Number.parseFloat(dot.height) > 0;
  return (unreadVisible ? 1 : 0) + (stateVisible ? 1 : 0);
});

const rowBackgrounds = (page: Page) => page.evaluate(() => {
  const rows = [...document.querySelectorAll("#agents-region .agents-row.agents-agent")] as HTMLElement[];
  return rows.slice(0, 2).map(row => getComputedStyle(row).backgroundColor);
});

test("with no conversation the rail drops its duplicate start and count, and agent rows rest unhighlighted", async ({ page }) => {
  const ctx: Ctx = await railServer();
  try {
    await openProject(page, ctx.server.url, ctx.project);
    // R2-6 (F12): the heading and sentence stay; the rail's own start button
    // and the "0 open" restatement go. The chat head's New and the rail "+"
    // remain the two entry points.
    await expect(page.locator("#running-region .overview-empty-title")).toHaveText("No open conversations");
    await expect(page.locator("#running-region .overview-start")).toBeHidden();
    await expect(page.locator("#running-region .overview-counts-text")).toBeHidden();
    await expect(page.locator("#new-conversation")).toBeVisible();
    await expect(page.locator("#running-new")).toBeVisible();

    // R2-6 (F17): the definition rows do not repeat the executable path.
    await expect(agentRows(page)).toHaveCount(4);
    for (const row of await agentRows(page).all()) {
      await expect(row.locator(".row-desc")).toBeHidden();
      expect((await row.innerText()).includes(process.execPath)).toBe(false);
    }

    // R2-6 (F17): the snapshot's focused row is not a selection.
    const mocha = await rowBackgrounds(page);
    expect(mocha).toHaveLength(2);
    expect(mocha[0]).toBe(mocha[1]);

    // R2-6 (F17): with no saved split the region is content-sized, so Running
    // agents keeps the rest of the rail.
    const sizing = await page.evaluate(() => {
      const region = document.querySelector("#agents-region") as HTMLElement;
      const rail = document.querySelector("#shell-rail") as HTMLElement;
      const list = document.querySelector("#agents-region .agents-list") as HTMLElement;
      return {
        region: region.getBoundingClientRect().height,
        rail: rail.getBoundingClientRect().height,
        client: list.clientHeight,
        scroll: list.scrollHeight,
      };
    });
    expect(sizing.region, "content-sized, not half the rail").toBeLessThan(sizing.rail / 2);
    expect(sizing.scroll, "four rows fit").toBeLessThanOrEqual(sizing.client);

    // The same rest state under the light palette.
    await page.evaluate(() => localStorage.setItem("schaltpult.theme", "latte"));
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "latte");
    await openProject(page, ctx.server.url, ctx.project);
    await page.mouse.move(700, 300);
    await expect(agentRows(page)).toHaveCount(4);
    const latte = await rowBackgrounds(page);
    expect(latte).toHaveLength(2);
    expect(latte[0]).toBe(latte[1]);
  } finally { await ctx.dispose(); }
});

test("the agents region caps at a share of the rail and scrolls with many definitions", async ({ page }) => {
  const bulk: AgentMap = {};
  for (let i = 0; i < 24; i += 1) {
    bulk[`bulk${String(i).padStart(2, "0")}`] = agentDefinition(`Bulk Agent ${i}`);
  }
  const ctx = await railServer(bulk);
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await expect(agentRows(page)).toHaveCount(28);
    const sizing = await page.evaluate(() => {
      const region = document.querySelector("#agents-region") as HTMLElement;
      const rail = document.querySelector("#shell-rail") as HTMLElement;
      const list = document.querySelector("#agents-region .agents-list") as HTMLElement;
      return {
        region: region.getBoundingClientRect().height,
        rail: rail.getBoundingClientRect().height,
        client: list.clientHeight,
        scroll: list.scrollHeight,
      };
    });
    expect(sizing.region).toBeLessThanOrEqual(sizing.rail * 0.46);
    expect(sizing.scroll, "the definition list scrolls inside the cap").toBeGreaterThan(sizing.client);
  } finally { await ctx.dispose(); }
});

test("a needs-input card folds its queue summary onto the state line and keeps its height", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx: Ctx = await railServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.server.url, ctx.project);
    const first = card(page);
    await expect(first.locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });
    // Establish the session so the measured Ready card has no detail line.
    await prompt(page, "hello");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2" })).toBeVisible({ timeout: 20_000 });
    await expect(first.locator(".card-state")).toHaveText("Ready", { timeout: 20_000 });
    await expect(first.locator(".card-detail")).toBeHidden();
    const before = await first.evaluate(el => el.getBoundingClientRect().height);

    await prompt(page, "please permission");
    await expect(first.locator(".card-state")).toHaveText("Needs input", { timeout: 20_000 });
    await expect(first.locator(".card-detail")).toHaveText("1 permission");
    const after = await first.evaluate(el => el.getBoundingClientRect().height);
    expect(Math.abs(after - before), `card ${before}px → ${after}px`).toBeLessThanOrEqual(1);

    // The summary rides the state line, marked by a separator.
    const layout = await first.evaluate(el => {
      const state = el.querySelector(".card-state")!.getBoundingClientRect();
      const detail = el.querySelector(".card-detail")!.getBoundingClientRect();
      return {
        centerDelta: Math.abs((state.top + state.height / 2) - (detail.top + detail.height / 2)),
        separator: getComputedStyle(el.querySelector(".card-detail")!, "::before").content,
      };
    });
    expect(layout.centerDelta).toBeLessThanOrEqual(2);
    expect(layout.separator).toContain("·");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an unread card shows one plain status dot and a semibold title", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx: Ctx = await railServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.server.url, ctx.project);
    // Finish one turn first: the launch guard is one in-flight launch per
    // agent, and a presented chat can precede its release.
    await prompt(page, "hello");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2" })).toBeVisible({ timeout: 20_000 });
    await expect(card(page).locator(".card-state")).toHaveText("Ready", { timeout: 20_000 });
    await startAgent(page, "slow");
    await expect(cards(page)).toHaveCount(2, { timeout: 30_000 });
    await expect(card(page, 1).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });

    // Send from the presented second conversation, then leave it before the
    // slow agent's one update arrives.
    await prompt(page, "deferred content");
    await card(page, 0).locator(".card-main").click();
    await expect(page.locator("#chat-region-title")).toHaveText(/^Conversation 1$/);
    const unread = card(page, 1);
    await expect(unread.locator(".card-status > .unread-dot")).not.toHaveAttribute("hidden", /.*/, { timeout: 20_000 });
    await expect(unread.locator(".card-status > .sr-only")).toHaveText("New activity");

    expect(await dotCount(unread), "one visible dot per card").toBe(1);
    expect(await dotCount(card(page, 0)), "one visible dot per card").toBe(1);

    const weight = (locator: ReturnType<typeof card>) =>
      locator.locator(".card-title").evaluate(el => getComputedStyle(el).fontWeight);
    expect(await weight(unread)).toBe("600");
    expect(await weight(card(page, 0))).toBe("500");

    const dot = (locator: ReturnType<typeof card>) => locator.locator(".card-state").evaluate(el => {
      const before = getComputedStyle(el, "::before");
      return {
        content: before.content,
        outlineStyle: before.outlineStyle,
        boxShadow: before.boxShadow,
        elementBoxShadow: getComputedStyle(el).boxShadow,
      };
    });
    const unreadDot = await dot(unread);
    expect(unreadDot.content).not.toBe("none");
    expect(unreadDot.outlineStyle).toBe("none");
    expect(unreadDot.boxShadow).toBe("none");
    expect(unreadDot.elementBoxShadow).toBe("none");
    expect((await dot(card(page, 0))).outlineStyle).toBe("none");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a selected needs-input card keeps the warning edge on a neutral selection", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx: Ctx = await railServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.server.url, ctx.project);
    const first = card(page);
    await expect(first.locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });
    await prompt(page, "please permission");
    await expect(first.locator(".card-state")).toHaveText("Needs input", { timeout: 20_000 });
    await expect(first).toHaveClass(/selected/);

    const styles = await first.evaluate(el => {
      const cs = getComputedStyle(el);
      const state = el.querySelector(".card-state") as HTMLElement;
      const dot = getComputedStyle(state, "::before");
      const probe = (variable: string): string => {
        const node = document.createElement("div");
        node.style.color = `var(${variable})`;
        document.body.appendChild(node);
        const color = getComputedStyle(node).color;
        node.remove();
        return color;
      };
      return {
        background: cs.backgroundColor,
        border: cs.borderTopColor,
        boxShadow: cs.boxShadow,
        stateText: state.textContent ?? "",
        stateColor: getComputedStyle(state).color,
        stateShadow: getComputedStyle(state).boxShadow,
        dotContent: dot.content,
        dotOutline: dot.outlineStyle,
        dotShadow: dot.boxShadow,
        dotWidth: dot.width,
        neutral: probe("--acp-surface-2"),
        borderStrong: probe("--acp-border-strong"),
        warn: probe("--acp-warn-text"),
      };
    });
    expect(styles.background, "selection uses the neutral surface").toBe(styles.neutral);
    expect(styles.border, "selection border is neutral").toBe(styles.borderStrong);
    expect(styles.boxShadow, "needs-input keeps its 3px warning edge").toContain("3px");
    expect(styles.boxShadow).toContain(styles.warn);
    expect(styles.background).not.toBe(styles.warn);
    expect(styles.border).not.toBe(styles.warn);
    expect(styles.stateText).toBe("Needs input");
    expect(styles.stateColor).toBe(styles.warn);
    expect(styles.dotContent).not.toBe("none");
    expect(styles.dotOutline).toBe("none");
    expect(styles.dotShadow).toBe("none");
    expect(styles.dotWidth).toBe("8px");
    expect(styles.stateShadow).toBe("none");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the launcher card meta carries the command as a tooltip and its actions read Start / Cancel", async ({ page }) => {
  const ctx: Ctx = await railServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='launcher']")).toBeVisible();

    await expect(page.locator("#launcher-start")).toHaveText("Start");
    await expect(page.locator("#launcher-cancel")).toHaveText("Cancel");

    const alpha = page.locator('[data-role="launcher-agents"] [role="radio"][data-agent-key="alpha"]');
    await expect(alpha).toHaveCount(1);
    // Round 3: without a description the card's muted second line is the
    // command basename — never the executable path or an argv dump.
    await expect(alpha.locator(".launcher-agent-desc")).toHaveText(process.execPath.split(/[\\/]/).pop() ?? process.execPath);
    const alphaText = await alpha.innerText();
    expect(alphaText).toContain("Alpha Agent");
    expect(alphaText).not.toContain("argument");
    expect(alphaText).not.toContain(process.execPath);
    expect(await page.locator("[data-role='launcher-agents']").innerText()).not.toContain("argument");
    expect(await page.locator("[data-role='launcher-agents']").innerText()).not.toContain(process.execPath);
    // The command stays available as the card's tooltip.
    expect(await alpha.getAttribute("title")).toContain(process.execPath);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the four pane title bands share one baseline at 1440", async ({ page }) => {
  const ctx: Ctx = await railServer();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.server.url, ctx.project);
    await page.locator("#files-toggle").click();
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "column");
    await expect(page.locator("#files-heading")).toBeVisible();

    const geometry = await page.evaluate(() => {
      const ids = ["agents-heading", "running-heading", "chat-region-title", "files-heading"];
      return ids.map(id => {
        const title = document.getElementById(id) as HTMLElement;
        const header = (title.closest(".region-head") ?? title.parentElement) as HTMLElement;
        const rect = title.getBoundingClientRect();
        const band = header.getBoundingClientRect();
        return { id, top: rect.top, height: rect.height, offset: rect.top - band.top, header: band.height };
      });
    });

    // One title band: every header (including its 1px bottom border) is the same
    // 41px box, and every heading is the same 24px box at the same offset inside
    // its band, so the titles read as one line rather than four baselines.
    for (const item of geometry) {
      expect(item.height, `${item.id} title box`).toBeCloseTo(24, 0);
      expect(item.header, `${item.id} header height`).toBeCloseTo(41, 0);
    }
    const offsets = geometry.map(item => item.offset);
    expect(Math.max(...offsets) - Math.min(...offsets), JSON.stringify(geometry)).toBeLessThanOrEqual(1);
    // The rail stacks Running agents below Agents, so only the three titles on
    // the shell body's top line can share an absolute y; those must.
    const topLine = geometry.filter(item => item.id !== "running-heading").map(item => item.top);
    expect(Math.max(...topLine) - Math.min(...topLine), JSON.stringify(geometry)).toBeLessThanOrEqual(1);
  } finally { await ctx.dispose(); }
});

test("the chat content shares the rail's inset at the pane split", async ({ page }) => {
  const ctx: Ctx = await railServer();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.server.url, ctx.project);
    await expect(page.locator("#running-region .card").first()).toBeVisible();
    await expect(page.locator("#chat-region-title")).toBeVisible();

    const geometry = await page.evaluate(() => {
      const rect = (selector: string) =>
        (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
      const split = rect("#rail-resize");
      const region = rect("#chat-region");
      const timeline = document.querySelector("#chat-mount [data-role='timeline']") as HTMLElement;
      const style = getComputedStyle(timeline);
      const box = timeline.getBoundingClientRect();
      const composer = rect("#app .composer[data-presentation='refreshed']");
      const scrollbar = timeline.offsetWidth - timeline.clientWidth;
      return {
        railInset: split.left - rect("#running-region .card").right,
        headInset: rect("#chat-region-title").left - split.right,
        titleLeft: rect("#chat-region-title").left,
        composerLeft: composer.left,
        composerLeftGap: composer.left - region.left,
        composerRightGap: region.right - composer.right,
        timelineInset: box.left - split.right,
        timelineRightGap: region.right - box.right,
        contentLeftGap: box.left - region.left + parseFloat(style.paddingLeft),
        contentRightGap: region.right - box.right + parseFloat(style.paddingRight) + scrollbar,
      };
    });
    expect(geometry.railInset).toBeCloseTo(4, 0);
    // The head shares the composer's gutters; the transcript and composer span
    // the region between them instead of a fixed-width centred column.
    expect(Math.abs(geometry.titleLeft - geometry.composerLeft), "the head title shares the composer's left gutter").toBeLessThanOrEqual(12);
    expect(geometry.headInset).toBeCloseTo(geometry.railInset, 0);
    expect(geometry.timelineInset).toBeCloseTo(geometry.railInset, 0);
    expect(geometry.timelineRightGap, "the scrollbar sits at the chat region's right edge").toBeCloseTo(0, 0);
    expect(geometry.contentLeftGap, "the chat content shares the composer's left gutter").toBeCloseTo(geometry.composerLeftGap, 0);
    expect(geometry.contentRightGap, "the chat content shares the composer's right edge").toBeCloseTo(geometry.composerRightGap, 0);
  } finally { await ctx.dispose(); }
});

test("the running card shares the Running agents heading's left edge", async ({ page }) => {
  const ctx: Ctx = await railServer();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.server.url, ctx.project);
    await expect(cards(page).first()).toBeVisible();

    const geometry = await page.evaluate(() => {
      const rect = (selector: string) =>
        (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
      const card = rect("#running-region .card");
      return {
        heading: rect("#running-heading").x,
        card: card.x,
        // The split-side inset stays the chat's 4px gutter.
        splitInset: rect("#rail-resize").left - card.right,
      };
    });
    expect(geometry.card, "the card's left edge follows the heading's content line").toBe(geometry.heading);
    expect(geometry.splitInset, "the card keeps its 4px split-side inset").toBeCloseTo(4, 0);
  } finally { await ctx.dispose(); }
});
