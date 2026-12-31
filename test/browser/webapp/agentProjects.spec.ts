// The Agents pane over several projects, and a switch over a slow connection:
// real server, real agents, real Chromium.
import { expect } from "@playwright/test";
import { mkdir, realpath, rm } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { openChat } from "./support/openChat";
import { closeDrawer } from "./support/agentsRegion";
import { openHistoryProject, startHistoryServer } from "./support/historyFixture";
import { collectErrors } from "./support/pageErrors";
import { sentFrames } from "./support/frames";
import { test, tempDir } from "./support/serverHarness";
import { STANDARD } from "./support/timeouts";
import { settleWindow } from "../support/waits.js";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: STANDARD });

// The server answers to loopback names only; "localhost" leads through the proxy
// of the test with the slow connection.
test.use({ launchOptions: { args: ["--host-resolver-rules=MAP localhost 127.0.0.2"] } });

const chats = (page: import("@playwright/test").Page) => page.locator("#running-region [data-role='running-card']:visible");

test("another project's agents list their sessions here, and opening one goes there", async ({ page }) => {
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "3", HISTORY_PAGE: "2" } });
  const other = await realpath(await tempDir("acp-history-other-"));
  const errors = collectErrors(page);
  const sent = sentFrames(page);
  try {
    await openHistoryProject(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='agents-projects'] [data-role='agent-group-head']:visible")).toHaveCount(0);
    const openId = (await page.locator("#app").getAttribute("data-project"))!;
    // A second saved project; nobody opened a chat there.
    const otherId = await page.evaluate(async directory => {
      const response = await fetch("/api/projects/select", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ directory }) });
      return ((await response.json()) as { projectId: string }).projectId;
    }, other);
    await page.reload();
    await closeDrawer(page);
    const group = page.locator(`[data-role='agents-project'][data-project-id="${otherId}"]`);
    const own = page.locator(`[data-role='agents-project'][data-project-id="${openId}"]`);
    const toggle = group.locator("[data-role='agent-group-toggle']");
    await expect(own.locator("[data-role='agent-group-mark']")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    // Expanding the project shows its agents and starts nothing.
    await toggle.press("ArrowRight");
    const agent = group.locator("[data-role='agents-row'][data-kind='agent']");
    await expect(agent).toHaveCount(1);
    expect(await ctx.pids()).toEqual([]);
    await agent.click();
    await group.locator("[data-role='agents-row']:is([data-kind='hint'],[data-kind='load-more'])", { hasText: "Grant access" }).click();
    await group.getByRole("button", { name: "Grant discovery access" }).click();
    const sessions = group.locator("[data-role='agents-row'][data-kind='session']");
    await expect(sessions).toHaveCount(2);
    await expect(own.locator("[data-role='agents-row'][data-kind='session']")).toHaveCount(0);
    await group.locator("[data-role='agents-row']", { hasText: "Load more" }).click();
    await expect(sessions).toHaveCount(3);
    const left = async (selector: string): Promise<number> => (await page.locator(selector).first().boundingBox())!.x;
    expect(await left("[data-role='agents-project-body']:visible .row-chevron")).toBeGreaterThan(await left("[data-role='agents-project'] [data-role='agent-group-toggle'] svg") + 8);
    if (process.env.AGENTS_SHOT !== undefined) await page.screenshot({ path: process.env.AGENTS_SHOT });

    // Folding it ends its connection; unfolding shows the same list again.
    await toggle.click();
    await expect(sessions).toHaveCount(0);
    await toggle.click();
    await expect(sessions).toHaveCount(3);

    const order = await page.locator("[data-role='agents-project']").evaluateAll(found => found.map(el => (el as HTMLElement).dataset.projectId));
    const from = sent.length;
    await sessions.first().click();
    await expect(page.locator("#app")).toHaveAttribute("data-project", otherId, { timeout: 15_000 });
    await expect(chats(page)).toHaveCount(1);
    await expect(page.locator("#chat-region [data-role='composer-input']")).toBeVisible();
    // The pane is as it was: the same order, the same agent expanded with its sessions.
    await expect(sessions).toHaveCount(3);
    await expect(own.locator("[data-role='agents-row'][data-kind='agent']")).toHaveCount(1);
    expect(await page.locator("[data-role='agents-project']").evaluateAll(found => found.map(el => (el as HTMLElement).dataset.projectId))).toEqual(order);
    // The chat was opened once, by the connection of that project.
    expect(sent.slice(from).filter(frame => frame.command === "agents/open-session").map(frame => frame.projectId)).toEqual([otherId]);
    expect(errors.pageErrors).toEqual([]);
  } finally {
    await ctx.dispose();
    await rm(other, { recursive: true, force: true });
  }
});

test("a switch changes the chat pane alone: the lists stay, and nothing claims that no project is open", async ({ page }) => {
  const DELAY_MS = 150;
  const ctx = await startHistoryServer();
  const target = new URL(ctx.server.url);
  let slow = false;
  const proxy = createServer(near => {
    const far = connect(Number(target.port), "127.0.0.1");
    for (const [from, to] of [[near, far], [far, near]] as const) {
      // One fixed delay per connection keeps the order of its bytes.
      const wait = slow ? DELAY_MS : 0;
      from.on("data", data => setTimeout(() => { if (!to.destroyed) to.write(data); }, wait));
      from.on("close", () => setTimeout(() => to.destroy(), wait));
      from.on("error", () => {});
    }
  });
  await new Promise<void>(resolve => proxy.listen(Number(target.port), "127.0.0.2", resolve));
  const second = join(ctx.configDir, "second");
  await mkdir(second);
  try {
    target.hostname = "localhost";
    await openChat(page, target.href, ctx.project);
    const other = await page.context().newPage();
    await openChat(other, new URL("/", target).href, second);
    await other.close();
    await page.bringToFront();
    await expect(chats(page)).toHaveCount(2);
    const counts = await page.locator("[data-role='overview-counts-text']").textContent();
    // What every painted frame of the switch shows.
    await page.evaluate(() => {
      const seen: { chats: number; projects: number; counts: string; title: string }[] = [];
      (window as unknown as { seen: typeof seen }).seen = seen;
      const visible = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)].filter(el => el.offsetParent !== null);
      const look = (): void => {
        seen.push({
          chats: visible("#running-region [data-role='running-card']").length,
          projects: visible("[data-role='agents-project'] [data-role='agent-group-head']").length,
          counts: visible("[data-role='overview-counts-text']").map(el => el.textContent ?? "").join(),
          title: visible("#chat-region .acp-empty h2, #chat-region .acp-empty h3, #chat-region .acp-empty-title").map(el => el.textContent ?? "").join(),
        });
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    slow = true;
    await page.locator("#running-region .other-card a[data-role='card-main']").click();
    await expect(page.locator("#shell-project-name")).toHaveText("second", { timeout: 20_000 });
    await expect(page.locator("[data-opening]")).toHaveCount(0, { timeout: 20_000 });
    await expect(page.locator("[data-role='agent-group'][data-open='true'] [data-role='running-card'][data-selected='true']")).toHaveCount(1, { timeout: 20_000 });
    await expect(page.locator("#chat-region .acp-empty:visible")).toHaveCount(0);
    const seen = await page.evaluate(() => (window as unknown as { seen: { chats: number; projects: number; counts: string; title: string }[] }).seen);
    expect([...new Set(seen.map(frame => frame.chats))]).toEqual([2]);
    expect([...new Set(seen.map(frame => frame.projects))]).toEqual([2]);
    expect([...new Set(seen.map(frame => frame.counts))]).toEqual([counts]);
    const titles = [...new Set(seen.map(frame => frame.title))].filter(title => title !== "");
    expect(titles).toEqual([expect.stringMatching(/^Opening /)]);
  } finally {
    proxy.close();
    await ctx.dispose();
  }
});

test("a long list keeps its place in a switch, and scrolls afterwards", async ({ page }) => {
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "60", HISTORY_PAGE: "60" } });
  const second = join(ctx.configDir, "second");
  await mkdir(second);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    const other = await page.context().newPage();
    await openChat(other, new URL("/", ctx.server.url).href, second);
    await other.close();
    await expect(chats(page)).toHaveCount(2);
    await page.locator(`[data-role='agents-project'] [data-role='agent-group-toggle'][aria-expanded="false"]`).click();
    const agents = page.locator("[data-role='agents-row'][data-kind='agent']:visible");
    await expect(agents).toHaveCount(2);
    await agents.nth(1).click();
    const sessions = page.locator("[data-role='agents-row'][data-kind='session']:visible");
    await expect(sessions).toHaveCount(60);
    const scroller = page.locator("[data-role='agents-projects']");
    const top = (): Promise<number> => scroller.evaluate(el => el.scrollTop);
    await scroller.evaluate(el => { el.scrollTop = 600; });
    const row = await page.evaluate(() => {
      const box = document.querySelector("[data-role='agents-projects']")!.getBoundingClientRect();
      const at = document.elementFromPoint(box.left + 80, box.top + box.height / 2)!.closest<HTMLElement>("[data-role='agents-row'][data-kind='session']")!;
      const { x, y } = at.getBoundingClientRect();
      return { x: x + 60, y: y + 8, text: at.innerText };
    });
    const project = await page.locator("#shell-project-name").textContent();
    await page.mouse.click(row.x, row.y);
    await expect(page.locator("#shell-project-name")).not.toHaveText(project!, { timeout: 15_000 });
    await expect(sessions.filter({ hasText: "open in Chat" })).toHaveCount(1);
    await expect(sessions).toHaveCount(60);
    expect(Math.abs(await top() - 600)).toBeLessThanOrEqual(2);
    await page.mouse.wheel(0, 200);
    await expect.poll(top).toBeGreaterThan(750);
    await settleWindow(page, 500, "the agents list keeps its scroll position after a wheel");
    expect(await top()).toBeGreaterThan(750);

    // Letters typed in the list filter it, over all projects; the filter stays in a switch.
    const input = page.locator("#agents-region [data-role='pane-filter-input']");
    await expect(input).toBeHidden();
    await sessions.filter({ hasText: "open in Chat" }).focus();
    const running = async (): Promise<number> => (await page.locator("#running-region").boundingBox())!.y;
    const below = await running();
    await page.keyboard.type("07");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("07");
    await expect(sessions).toHaveCount(1);
    await expect(agents).toHaveCount(1);
    await expect(page.locator("[data-role='agents-project']:visible")).toHaveCount(1);
    expect(await running(), "what is below stays there").toBe(below);
    await input.fill("no such session");
    await expect(page.locator("#agents-region [data-role='pane-filter-none']")).toBeVisible();
    await input.fill("history agent");
    await expect(agents).toHaveCount(2);
    await input.fill("07 second");
    await expect(sessions).toHaveCount(1);
    await input.press("Enter");
    await expect(sessions).toContainText("open in Chat");
    await expect(input).toHaveValue("07 second");
    await page.locator("#running-region .other-card a[data-role='card-main']").first().click();
    await expect(page.locator("#shell-project-name")).toHaveText(project!, { timeout: 15_000 });
    await expect(input).toHaveValue("07 second");
    await expect(sessions).toHaveCount(1);
    expect(Math.abs(await running() - below)).toBeLessThanOrEqual(1);
    if (process.env.AGENTS_SHOT !== undefined) await page.screenshot({ path: process.env.AGENTS_SHOT });
    await input.press("Escape");
    await expect(sessions).toHaveCount(60);
    await input.press("Escape");
    await expect(input).toBeHidden();
    await expect(page.locator("#agents-filter")).toBeFocused();
  } finally {
    await ctx.dispose();
  }
});
