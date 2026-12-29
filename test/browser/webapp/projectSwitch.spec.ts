// Leaving the project of a live chat for another one in the same tab, and
// coming back: real server, real Chromium.
import { READY } from "../support/copy.js";
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect, type Page } from "@playwright/test";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { composer } from "./support/composer";
import { receivedFrames, sentFrames } from "./support/frames";
import { openChat, startAgent } from "./support/openChat";
import { rowIds, timeline, topRowId } from "./support/readPosition";
import { startServerWith, test, tempDir } from "./support/serverHarness";
import { ROOT_TIMELINE, scrollRowToTop } from "./support/timelineScroll";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { SHORT, STANDARD } from "./support/timeouts";
import { createMarkerReader } from "../../support/serverWaits.js";

async function twoProjects() {
  const configDir = await tempDir("acp-switch-");
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "marker.log");
  const smoke = { command: process.execPath, args: [SMOKE_AGENT] };
  await writeFile(configPath, JSON.stringify({
    smoke: { ...smoke, displayName: SMOKE_AGENT_NAME },
    late: { ...smoke, displayName: "Late Agent", env: { SMOKE_PROGRESS_DELAY_MS: "2500", SMOKE_MARKER: markerPath } },
  }));
  const make = async (name: string): Promise<string> => {
    const dir = await realpath(await tempDir(`acp-switch-${name}-`));
    await writeFile(join(dir, `${name}.txt`), `text of ${name}\n`);
    return dir;
  };
  const [one, two] = [await make("one"), await make("two")];
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, one, two, markerPath };
}

const app = (page: Page) => page.locator("#app");
const projectOf = async (page: Page): Promise<string> => (await app(page).getAttribute("data-project"))!;

/** Choose another project in the Projects drawer of a tab with a chat. */
async function switchTo(page: Page, projectId: string): Promise<void> {
  if (await page.locator("#shell-drawer").isHidden()) await page.locator("#projects-toggle").click();
  await page.locator(`#recents li[data-project-id="${projectId}"] [data-role='open-recent']`).click();
  await expect(app(page)).toHaveAttribute("data-project", projectId, { timeout: 15_000 });
  await expect(app(page)).toHaveAttribute("data-state", "authorized");
}

/** From a chat in one project to a directory the tab has not shown yet. */
async function switchToDirectory(page: Page, directory: string): Promise<void> {
  const before = await projectOf(page);
  await page.locator("#projects-toggle").click();
  await page.locator("#project-form-toggle").click();
  await page.locator("#directory").fill(directory);
  await page.locator("#select-project").click();
  await expect(app(page)).not.toHaveAttribute("data-project", before, { timeout: 15_000 });
  await expect(app(page)).toHaveAttribute("data-project", /.+/);
}

async function openFile(page: Page, name: string): Promise<void> {
  await page.locator("#files-toggle").click();
  await page.locator(`#files-tree [data-path="${name}"]`).click();
  await expect(page.locator("#files-content-path")).toHaveText(name);
}

test("the way back shows the same chat, draft, reading position and file", async ({ page }) => {
  test.setTimeout(STANDARD);
  const ctx = await twoProjects();
  await page.setViewportSize({ width: 1300, height: 420 });
  try {
    await openChat(page, ctx.server.url, ctx.one);
    const one = await projectOf(page);
    for (let index = 0; index < 8; index++) {
      await composer(page).fill(`row ${index}`);
      await composer(page).press("Enter");
    }
    // Every prompt is answered: an answer can take more than one row.
    await expect(timeline(page).locator(":scope > [data-id^='user-']")).toHaveCount(8, { timeout: 30_000 });
    await expect.poll(async () => (await rowIds(page)).at(-1), { timeout: 30_000 }).toMatch(/^agent-/);
    await expect(page.locator("#running-region [data-role='running-card']")).toContainText(READY);
    await openFile(page, "one.txt");
    const rows = await rowIds(page);
    await scrollRowToTop(page, ROOT_TIMELINE, rows.findIndex(id => id.startsWith("user-")) + 4);
    const reading = await topRowId(page);
    // Typed and left at once: nothing may wait for a pause.
    await composer(page).fill("draft of one");
    await switchToDirectory(page, ctx.two);
    const two = await projectOf(page);
    expect(two).not.toBe(one);
    await expect(page.locator("[data-role='agent-group'][data-open='true'] [data-role='running-card']")).toHaveCount(0);
    await expect(page.locator(".other-card")).toHaveCount(1);
    expect(await app(page).textContent()).not.toContain("draft of one");

    await startAgent(page);
    await composer(page).fill("draft of two");
    const frames = receivedFrames(page);
    await switchTo(page, one);
    await expect(composer(page)).toHaveValue("draft of one");
    await expect.poll(() => topRowId(page)).toBe(reading);
    // Files is closed after every page load; it opens where it was.
    await page.locator("#files-toggle").click();
    await expect(page.locator("#files-content-path")).toHaveText("one.txt");
    await expect(page.locator("#files-content [data-role='files-body']")).toHaveText("text of one\n");
    expect(frames.filter(frame => frame.t === "tab/resume").map(frame => frame.status)).toEqual(["resumed"]);
    const views = frames.filter(frame => frame.t === "view");
    expect(new Set(views.map(frame => `${frame.view} ${frame.chatId}`)).size, "nothing else is shown on the way").toBe(1);

    // As fast as the controls allow, several times.
    for (let round = 0; round < 3; round++) {
      await switchTo(page, two);
      await expect(composer(page)).toHaveValue("draft of two");
      await switchTo(page, one);
      await expect(composer(page)).toHaveValue("draft of one");
    }
    expect(new Set(frames.filter(frame => frame.t === "tab/resume").map(frame => frame.status))).toEqual(new Set(["resumed"]));
  } finally { await ctx.server.dispose(); }
});

test("an agent goes on while its project is not shown", async ({ page }) => {
  test.setTimeout(SHORT);
  const ctx = await twoProjects();
  const sent = sentFrames(page);
  try {
    await openChat(page, ctx.server.url, ctx.one, "late");
    const one = await projectOf(page);
    await composer(page).fill("go on without me");
    await composer(page).press("Enter");
    await expect.poll(() => sent.some(frame => frame.command === "chat/send")).toBe(true);
    await switchToDirectory(page, ctx.two);
    const two = await projectOf(page);
    // Barrier: the agent's deferred progress landed while project two is shown.
    await expect.poll(async () => createMarkerReader(ctx.markerPath)()).toContain("prompt-progress-done");
    expect(await projectOf(page)).toBe(two);
    await switchTo(page, one);
    await expect(timeline(page)).toContainText("go on without me");
    await expect(timeline(page)).toContainText("Deferred agent progress.");
    expect(sent.filter(frame => frame.command === "chat/send")).toHaveLength(1);
    expect(sent.some(frame => String(frame.command).includes("stop") || frame.command === "chat/cancel-turn")).toBe(false);
  } finally { await ctx.server.dispose(); }
});

test("a project whose directory is gone leaves the tab where it is", async ({ page }) => {
  test.setTimeout(SHORT);
  const ctx = await twoProjects();
  try {
    await openChat(page, ctx.server.url, ctx.one);
    const one = await projectOf(page);
    await switchToDirectory(page, ctx.two);
    const two = await projectOf(page);
    await switchTo(page, one);
    await expect(composer(page)).toBeVisible();
    await composer(page).fill("still here");
    await page.locator("#projects-toggle").click();
    await expect(page.locator(`#recents li[data-project-id="${two}"] [data-role='open-recent']`)).toBeVisible();
    await rm(ctx.two, { recursive: true });
    await page.locator(`#recents li[data-project-id="${two}"] [data-role='open-recent']`).click();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "refused");
    expect(await projectOf(page)).toBe(one);
    await expect(composer(page)).toHaveValue("still here");
    // A refused switch leaves no trace for the next start of the tab.
    await page.reload();
    await expect(composer(page)).toHaveValue("still here");
    expect(await projectOf(page)).toBe(one);
  } finally { await ctx.server.dispose(); }
});

test("many switches in one document leave nothing of the other project behind", async ({ page }) => {
  test.setTimeout(STANDARD);
  // Every listener on the page itself, and every connection, that is still there.
  await page.addInitScript(() => {
    const live = new Map<string, number>();
    const count = (key: string, by: number): void => { live.set(key, (live.get(key) ?? 0) + by); };
    const known = new WeakMap<object, Set<string>>();
    const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
    const nameOf = (target: unknown): string | undefined =>
      target === window || target === undefined || target === null ? "window" : target === document ? "document" : target === window.visualViewport ? "viewport"
        : target instanceof MediaQueryList ? "media" : target instanceof HTMLElement && target.id === "app" ? "app" : undefined;
    EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, listener: EventListener, options?: AddEventListenerOptions | boolean) {
      const name = nameOf(this);
      if (name !== undefined && listener !== null) {
        const key = `${name} ${type}`;
        const keys = known.get(listener) ?? new Set();
        if (!keys.has(key)) {
          keys.add(key);
          known.set(listener, keys);
          count(key, 1);
          if (typeof options === "object") options.signal?.addEventListener("abort", () => { if (keys.delete(key)) count(key, -1); });
        }
      }
      add.call(this ?? window, type, listener, options);
    } as typeof add;
    EventTarget.prototype.removeEventListener = function (this: EventTarget, type: string, listener: EventListener, options?: EventListenerOptions | boolean) {
      const name = nameOf(this);
      if (name !== undefined && listener !== null && known.get(listener)?.delete(`${name} ${type}`)) count(`${name} ${type}`, -1);
      remove.call(this ?? window, type, listener, options);
    } as typeof remove;
    const sockets: WebSocket[] = [];
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL) { super(url); sockets.push(this); }
    };
    Object.assign(window, {
      leftovers: () => ({
        listeners: Object.fromEntries([...live].filter(([, n]) => n > 0).sort()),
        sockets: sockets.filter(socket => socket.readyState <= 1).length,
        body: document.body.children.length,
        root: document.querySelector("#app")!.children.length,
      }),
    });
  });
  const ctx = await twoProjects();
  const leftovers = () => page.evaluate(() => (window as unknown as { leftovers(): unknown }).leftovers());
  try {
    await openChat(page, ctx.server.url, ctx.one);
    const one = await projectOf(page);
    await composer(page).fill("words of project one");
    await composer(page).press("Enter");
    await expect(timeline(page)).toContainText("words of project one");
    await expect(page.locator("#running-region [data-role='running-card']")).toContainText(READY);
    await openFile(page, "one.txt");
    await switchToDirectory(page, ctx.two);
    const two = await projectOf(page);
    await page.evaluate(() => { (window as unknown as { sameDocument: boolean }).sameDocument = true; });
    await startAgent(page);
    await composer(page).fill("words of project two");
    await composer(page).press("Enter");
    await expect(timeline(page)).toContainText("words of project two");
    // The pane may name chats of project one; nothing else may.
    const strayText = () => page.evaluate(() => {
      const copy = document.body.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("[data-role='agent-group']:not([data-open='true']), #recents").forEach(node => node.remove());
      return copy.textContent ?? "";
    });
    const text = await strayText();
    expect(text).not.toContain("words of project one");
    expect(text).not.toContain("one.txt");

    await switchTo(page, one);
    await expect(timeline(page)).toContainText("words of project one");
    await expect(composer(page)).toBeFocused();
    expect(await strayText()).not.toContain("words of project two");
    const before = await leftovers();
    for (let round = 0; round < 4; round++) {
      await switchTo(page, two);
      await expect(timeline(page)).toContainText("words of project two");
      await switchTo(page, one);
      await expect(timeline(page)).toContainText("words of project one");
    }
    await expect(composer(page)).toBeFocused();
    expect(await leftovers()).toEqual(before);
    // The project that was left stays unfolded in the Agents pane: one more connection.
    expect(before).toMatchObject({ sockets: 2 });
    expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true);
    // One press is one action, not one per app that ever ran.
    await page.keyboard.press("Control+k");
    await expect(page.locator(".palette-input:visible")).toHaveCount(1);
    await page.keyboard.press("Escape");
    // A page load after all this still finds the place.
    await page.reload();
    await expect(timeline(page)).toContainText("words of project one");
  } finally { await ctx.server.dispose(); }
});

test("what is typed while the tab leaves its project is not taken", async ({ page }) => {
  test.setTimeout(SHORT);
  // The server never hears of the leaving, so the tab waits its full second.
  await page.addInitScript(() => {
    const { send } = WebSocket.prototype;
    WebSocket.prototype.send = function (this: WebSocket, data) {
      if (typeof data === "string" && data.includes("tab/release")) { document.documentElement.dataset.leaving = "true"; return; }
      send.call(this, data);
    };
  });
  const ctx = await twoProjects();
  try {
    await openChat(page, ctx.server.url, ctx.one);
    const one = await projectOf(page);
    await switchToDirectory(page, ctx.two);
    const two = await projectOf(page);
    await startAgent(page);
    await switchTo(page, one);
    await expect(composer(page)).toBeFocused();
    await composer(page).fill("draft of one");
    await page.evaluate(() => { delete document.documentElement.dataset.leaving; });
    // Without a click elsewhere the message box keeps the focus, as with a notification.
    await page.locator("#running-region .other-card a[data-role='card-main']").first().evaluate((el: HTMLElement) => el.click());
    await expect(page.locator("html[data-leaving]")).toHaveCount(1);
    expect(await projectOf(page), "still the old picture").toBe(one);
    await expect(composer(page)).toHaveValue("draft of one");
    await page.keyboard.type(" and more");
    expect(await projectOf(page)).toBe(one);
    await expect(composer(page)).toHaveValue("draft of one");
    await expect(app(page)).toHaveAttribute("data-project", two, { timeout: 15_000 });
    await expect(composer(page)).toBeFocused();
    await expect(composer(page)).toHaveValue("");
    await switchTo(page, one);
    await expect(composer(page)).toHaveValue("draft of one");
  } finally { await ctx.server.dispose(); }
});

test("the header shows the git branch, and follows a change", async ({ page }) => {
  test.setTimeout(SHORT);
  const t = await twoProjects();
  const branch = page.locator("#shell-project-branch");
  try {
    await openChat(page, t.server.url, t.one);
    await expect(branch).toBeHidden();
    await mkdir(join(t.one, ".git"));
    await writeFile(join(t.one, ".git", "HEAD"), "ref: refs/heads/main\n");
    await expect(branch).toHaveText("main", { timeout: 8_000 });
    await writeFile(join(t.one, ".git", "HEAD"), `${"a1b2c3d4".repeat(5)}\n`);
    await expect(branch).toHaveText("detached at a1b2c3d", { timeout: 8_000 });
    await switchToDirectory(page, t.two);
    await expect(branch).toBeHidden();
  } finally {
    await t.server.dispose();
  }
});
