// The Chats pane over several projects: real server, real Chromium.
import { READY } from "../support/copy.js";
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect, type Page } from "@playwright/test";
import { realpath } from "node:fs/promises";
import { clickHeaderMenu } from "./support/headerMenu";
import { composer, typePrompt } from "./support/composer";
import { openChat } from "./support/openChat";
import { test, tempDir } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { STANDARD } from "./support/timeouts";
import { nextFrames } from "../support/waits.js";
import { installVisibilityShim, setVisibility } from "./support/visibility";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: STANDARD });

const app = (page: Page) => page.locator("#app");
const projectOf = async (page: Page): Promise<string> => (await app(page).getAttribute("data-project"))!;
const group = (page: Page, projectId: string) => page.locator(`[data-role='agent-group'][data-project-id="${projectId}"]`);

/** Two tabs of one browser, each with a chat in its own project. */
async function twoChats(page: Page, options: { prepareOther?: (other: Page) => Promise<void> } = {}) {
  const ctx = await agentServer({
    configPrefix: "acp-groups-",
    agents: [{ key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT] }],
  });
  const make = async (name: string): Promise<string> => realpath(await tempDir(`acp-groups-${name}-`));
  const [one, two] = [await make("a"), await make("b")];
  await openChat(page, ctx.server.url, one);
  const oneId = await projectOf(page);
  await expect(page.locator("[data-role='agent-group-head']:visible")).toHaveCount(0);
  await expect(page.locator(".overview-list [data-role='running-card']")).toHaveCount(1);
  const other = await page.context().newPage();
  if (options.prepareOther !== undefined) await options.prepareOther(other);
  await openChat(other, new URL("/", ctx.server.url).href, two);
  const twoId = await projectOf(other);
  return { server: ctx.server, dispose: ctx.dispose, other, oneId, twoId };
}

test("activity times stand in one column on every kind of card", async ({ page }) => {
  const t = await twoChats(page);
  try {
    for (const tab of [page, t.other]) await typePrompt(tab, "hello");
    await expect(page.locator("#running-region .card-time")).toHaveCount(2, { timeout: 20_000 });
    for (const density of ["compact", "comfortable", "dense", "extra-dense"]) {
      const { ends, cut, apart } = await page.evaluate(value => {
        document.getElementById("app")!.dataset.density = value;
        const end = (card: Element): number => card.querySelector(".card-time")!.getBoundingClientRect().right;
        const own = document.querySelector("#running-region .card:not(.other-card)")!;
        const ends = [end(document.querySelector("#running-region .other-card")!), end(own)];
        // The same card with subagents, and then waiting for an answer.
        const chevron = document.createElement("button");
        chevron.className = "card-disclosure";
        chevron.textContent = "▸";
        own.querySelector(".card-menu")!.before(chevron);
        ends.push(end(own));
        const state = own.querySelector<HTMLElement>(".card-state")!;
        const detail = own.querySelector<HTMLElement>(".card-detail")!;
        const before = [state.dataset.primary!, state.textContent!, detail.textContent!, detail.hidden] as const;
        [state.dataset.primary, state.textContent, detail.textContent, detail.hidden] = ["needs-input", "Needs input", "1 permission", false];
        ends.push(end(own));
        const middle = (part: Element): number => { const box = part.getBoundingClientRect(); return (box.top + box.bottom) / 2; };
        const apart = Math.max(...[detail, own.querySelector(".card-time")!].map(part => Math.abs(middle(part) - middle(state))));
        const cut = detail.scrollWidth > detail.clientWidth;
        [state.dataset.primary, state.textContent, detail.textContent, detail.hidden] = before;
        chevron.remove();
        return { ends, cut, apart };
      }, density);
      for (const at of ends) expect(Math.abs(at - ends[0]!), `${density}: ${ends.join(", ")}`).toBeLessThanOrEqual(0.5);
      expect(cut, `${density}: the request is readable`).toBe(false);
      expect(apart, `${density}: state, request and time share a line`).toBeLessThan(4);
    }
  } finally { await t.dispose(); }
});

test("other projects appear as groups, and a click switches to the chat", async ({ page }) => {
  const t = await twoChats(page);
  try {
    // By name: the first directory sorts first, and the open one is only marked.
    await expect(page.locator("[data-role='agent-group']:visible")).toHaveCount(2);
    expect(await page.locator("[data-role='agent-group']:visible").evaluateAll(all => all.map(one => (one as HTMLElement).dataset.projectId))).toEqual([t.oneId, t.twoId]);
    await expect(group(page, t.oneId).locator("[data-role='agent-group-mark']")).toBeVisible();
    await expect(group(page, t.twoId).locator("[data-role='agent-group-mark']")).toBeHidden();
    await expect(page.locator("[data-role='overview-counts-text']")).toHaveText("2 open");
    const row = group(page, t.twoId).locator(".other-card a[data-role='card-main']");
    await expect(row).toHaveAccessibleName(/Ready.*project acp-groups-b-.*Opens the project\./);
    await expect(group(page, t.twoId).locator("[data-role='card-menu']")).toHaveCount(0);

    if (process.env.GROUPS_SHOT !== undefined) await page.screenshot({ path: process.env.GROUPS_SHOT });
    // A title typed in the other tab arrives while this one renames its chat.
    await group(page, t.oneId).locator("[data-role='card-main']").focus();
    await page.keyboard.press("F2");
    await page.locator(".card-rename").fill("half a na");
    await t.other.locator("[data-role='agent-group'][data-open='true'] [data-role='card-main']").focus();
    await t.other.keyboard.press("F2");
    await t.other.locator(".card-rename").fill("Release notes");
    await t.other.keyboard.press("Enter");
    await expect(row.locator("[data-role='card-title']")).toHaveText("Release notes");
    await expect(page.locator(".card-rename")).toBeFocused();
    await expect(page.locator(".card-rename")).toHaveValue("half a na");
    await page.keyboard.press("Escape");

    // Arrow keys cross the border of a group; Left and Right fold it.
    await page.keyboard.press("ArrowDown");
    const header = group(page, t.twoId).locator("[data-role='agent-group-toggle']");
    await expect(header).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(header).toHaveAttribute("aria-expanded", "false");
    await expect(row).toBeHidden();
    await expect(header).toContainText(READY);
    await page.reload();
    await expect(header).toHaveAttribute("aria-expanded", "false");
    await header.press("ArrowRight");
    await expect(row).toBeVisible();

    await row.click();
    await expect(app(page)).toHaveAttribute("data-project", t.twoId, { timeout: 15_000 });
    await expect(composer(page)).toBeFocused();
    await expect(group(page, t.oneId).locator(".other-card")).toHaveCount(1);
    await expect(group(page, t.twoId).locator("[data-role='running-card'].selected [data-role='card-title']")).toHaveText("Release notes");
  } finally {
    await t.server.dispose();
  }
});

test("a chat of another project shows unread and clears when read there", async ({ page }) => {
  const t = await twoChats(page, { prepareOther: installVisibilityShim });
  try {
    const row = group(page, t.twoId).locator(".other-card a[data-role='card-main']");
    const weight = () => row.locator("[data-role='card-title']").evaluate(el => getComputedStyle(el).fontWeight);
    await expect(row).toBeVisible();
    await t.other.bringToFront();
    await composer(t.other).click();
    await expect(row).not.toHaveAccessibleName(/new activity/i, { timeout: 20_000 });

    // The tab is hidden while the answer arrives: nothing there acknowledges it.
    await setVisibility(t.other, "hidden");
    await typePrompt(t.other, "unseen over there");
    await expect(row).toHaveAccessibleName(/new activity/i, { timeout: 20_000 });
    expect(await weight(), "the web app marks an unread title semibold").toBe("600");

    // Reading in the chat's own tab clears the mark in the list of the other project.
    await setVisibility(t.other, "visible");
    await expect(t.other.locator("#app")).toContainText("Smoke stream 2.", { timeout: 20_000 });
    await composer(t.other).click();
    await expect(row).not.toHaveAccessibleName(/new activity/i, { timeout: 20_000 });
    expect(await weight()).toBe("500");

    // Mark as unread and Mark all read stay in step with what the list shows.
    const card = t.other.locator("#running-region [data-role='running-card']:not(.other-card)").first();
    await card.hover();
    await card.locator("button[aria-haspopup='true']").first().click();
    await t.other.getByRole("menuitem", { name: "Mark as unread" }).click();
    await expect(row).toHaveAccessibleName(/new activity/i, { timeout: 20_000 });
    await t.other.getByRole("button", { name: "Mark all read" }).click();
    await expect(row).not.toHaveAccessibleName(/new activity/i, { timeout: 20_000 });
  } finally {
    await t.dispose();
  }
});

test("search, a new tab and a new chat reach the other project", async ({ page }) => {
  const t = await twoChats(page);
  try {
    const row = group(page, t.twoId).locator(".other-card a[data-role='card-main']");
    await expect(row).toBeVisible();
    // A new tab shows the chat at once and leaves this one alone.
    const [tab] = await Promise.all([page.context().waitForEvent("page"), row.click({ modifiers: ["ControlOrMeta"] })]);
    await expect(app(tab)).toHaveAttribute("data-project", t.twoId, { timeout: 15_000 });
    await expect(composer(tab)).toBeVisible();
    expect(new URL(tab.url()).search).toBe("");
    expect(await projectOf(page)).toBe(t.oneId);
    await tab.close();

    // The filter hides rows and whole projects in place, also of a folded project.
    await group(page, t.twoId).locator("[data-role='agent-group-toggle']").click();
    await expect(row).toBeHidden();
    await page.locator("#running-filter").click();
    const filter = page.locator("#running-region [data-role='pane-filter-input']");
    await filter.fill("acp-groups-b");
    await expect(row).toBeVisible();
    await expect(group(page, t.oneId)).toBeHidden();
    await filter.fill("no such chat");
    await expect(page.locator("#running-region [data-role='pane-filter-none']")).toBeVisible();
    await filter.press("Escape");
    await expect(group(page, t.oneId)).toBeVisible();
    await expect(row).toBeHidden();
    await filter.press("Escape");
    await expect(filter).toBeHidden();
    await group(page, t.twoId).locator("[data-role='agent-group-toggle']").click();
    await expect(row).toBeVisible();

    await clickHeaderMenu(page, "Settings");
    await page.locator("#other-subagents").selectOption("all");
    await page.reload();
    await expect(page.locator("#other-subagents")).toHaveValue("all");
    if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();

    await group(page, t.twoId).locator("[data-role='agent-group-new']").click();
    await expect(app(page)).toHaveAttribute("data-project", t.twoId, { timeout: 15_000 });
    await expect(page.locator("#launcher-start")).toBeVisible();
    await nextFrames(page, 2);
    await expect(page.locator("#launcher-start")).toBeVisible();
  } finally {
    await t.server.dispose();
  }
});

test("the pane works at 320 px, and marks what is not current", async ({ page }) => {
  const t = await twoChats(page);
  try {
    const row = group(page, t.twoId).locator(".other-card a[data-role='card-main']");
    await expect(row).toBeVisible();
    await t.server.dispose();
    await expect(row).toHaveAttribute("aria-disabled", "true");
    await expect(row).toBeVisible();
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  } finally {
    await t.server.dispose();
  }
});

test("a request in another project reaches the bell, the strip and one notification of two tabs", async ({ page }) => {
  await page.context().addInitScript(() => {
    const shown: string[] = [];
    class Fake {
      static permission = "granted";
      static requestPermission(): Promise<string> { return Promise.resolve("granted"); }
      onclick = null;
      constructor(_title: string, options: { body: string; tag: string }) { shown.push(`${options.tag} ${options.body}`); }
      close(): void {}
    }
    Object.assign(window, { Notification: Fake, shownNotifications: shown });
    try { localStorage.setItem("schaltpult.notifications", "on"); } catch { /* about:blank */ }
    document.hasFocus = () => false;
  });
  const t = await twoChats(page);
  try {
    await expect(page.locator("#attention")).toHaveAttribute("data-state", "none");
    await composer(t.other).fill("please permission");
    await composer(t.other).press("Enter");
    await expect(page.locator("#attention .acp-chip")).toHaveText("1");
    const strip = page.locator("#pending-requests [data-role='pending-request-row']");
    await expect(strip).toHaveCount(1);
    await expect(strip).toContainText("Project acp-groups-b-");
    const shown = (tab: Page) => tab.evaluate(() => (window as unknown as { shownNotifications: string[] }).shownNotifications);
    await expect.poll(() => shown(page)).toHaveLength(1);
    await expect.poll(() => shown(t.other)).toHaveLength(1);
    const [[one], [two]] = [await shown(page), await shown(t.other)];
    expect(one).toContain("The agent needs your answer (project acp-groups-b-");
    expect(one).toBe(two);

    await page.locator("#attention").click();
    await expect(app(page)).toHaveAttribute("data-project", t.twoId, { timeout: 15_000 });
    await expect(page.locator("#app [data-role='permission-card']")).toContainText("Smoke permission");
  } finally {
    await t.server.dispose();
  }
});
