// "Find in this chat" in the VS Code chat view: folded tools and reasoning,
// going from match to match, folding again, new rows, and the way back.
import { expect, test, type Page } from "@playwright/test";
import { openRenderer, showChild } from "./support/rendererHarness.js";

const escaped = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const tool = (id: string, output: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: "tool", id, toolCallId: `call_${id}`, title: `Run ${id}`, kind: "execute", status: "done", content: "", html: "",
  rawOutput: output, rawOutputHtml: `<pre>${escaped(output)}</pre>`, ...more,
});
const agent = (id: string, html: string, text = html): Record<string, unknown> => ({ type: "agent", id, text, html });

const marks = (page: Page) => page.evaluate(() => {
  const texts = (name: string): string[] => [...(CSS.highlights.get(name) ?? [])].map(range => (range as Range).toString());
  return { all: texts("chat-find").length, current: texts("chat-find-current") };
});
const currentInView = (page: Page) => page.evaluate(() => {
  const [range] = [...(CSS.highlights.get("chat-find-current") ?? [])] as Range[];
  const at = range?.getBoundingClientRect();
  const view = document.querySelector("[data-role=timeline]")!.getBoundingClientRect();
  return at !== undefined && at.height > 0 && at.top >= view.top && at.bottom <= view.bottom;
});

test("unfolds, marks and scrolls to every match, and folds again what it only passed", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 700, height: 500 } });
  const r = await openRenderer(ctx);
  try {
    await r.showChat();
    let rev = 1;
    const push = (item: Record<string, unknown>) => r.receive({ t: "op", chatId: "c1", rev: rev++, op: { kind: "append", item } });
    const long = Array.from({ length: 200 }, (_, line) => line === 20 || line === 180 ? `needle ${line}` : `line ${line}`).join("\n");
    await push(tool("t1", long));
    await push(tool("t2", "nothing here"));
    await push(agent("a1", `<p>${"filler ".repeat(600)}</p>`));
    await push(agent("a2", "<p>a nee<strong>dle</strong> in <em>two</em> parts</p>", "a nee**dle** in *two* parts"));
    await push({ type: "thought", id: "th", text: "my needle thought", html: "<p>my needle thought</p>", createdAt: 1, endedAt: 2 });

    const input = r.page.locator(".find-input");
    const count = r.page.locator("[data-role=find-count]");
    await r.page.locator("textarea").first().focus();
    await r.page.keyboard.press("Alt+k");
    await expect(input).toBeFocused();
    await r.page.keyboard.type("needle");
    // Markdown that splits the word is no match in its source, so a2 is not among them.
    await expect(count).toHaveText(/ of 2/);
    const run = r.page.locator(".tool-run");
    const thought = r.page.locator(".row.thought");
    await expect.poll(() => currentInView(r.page)).toBe(true);
    // Go to the first match of the first row, wherever the search began.
    while (!/^1 of 2, place 1 of 2/.test(await count.textContent() ?? "")) await r.page.keyboard.press("Enter");
    await expect(run).toHaveClass(/open/);
    await expect(thought).not.toHaveClass(/open/);
    expect((await marks(r.page)).current).toEqual(["needle"]);
    expect(await currentInView(r.page)).toBe(true);
    if (process.env.FIND_SHOT) await r.page.screenshot({ path: process.env.FIND_SHOT });
    await r.page.keyboard.press("Enter");
    await expect(count).toHaveText("1 of 2, place 2 of 2");
    expect(await currentInView(r.page)).toBe(true);
    await r.page.keyboard.press("Enter");
    await expect(count).toHaveText("2 of 2");
    await expect(thought).toHaveClass(/open/);
    await expect(run).not.toHaveClass(/open/);
    expect(await currentInView(r.page)).toBe(true);
    await r.page.keyboard.press("Shift+Enter");
    await expect(count).toHaveText("1 of 2, place 2 of 2");

    // New rows are counted; the view stays.
    await push(agent("a3", "<p>another needle</p>"));
    await expect(count).toHaveText("1 of 3, place 2 of 2");
    expect(await currentInView(r.page)).toBe(true);

    await r.page.keyboard.press("Escape");
    await expect(input).toHaveCount(0);
    await expect(r.page.locator("textarea").first()).toBeFocused();
    await expect(run).toHaveClass(/open/);
    expect(await marks(r.page)).toEqual({ all: 0, current: [] });
    expect(r.pageErrors()).toEqual([]);
  } finally { await ctx.close(); }
});

test("finds text over inline marks, says when there is none, and gives way to a panel", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 380, height: 600 } });
  const r = await openRenderer(ctx);
  try {
    await r.showChat();
    await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: agent("a1", "<p>run <code>npm test</code> now</p><p>next</p>", "run npm test now\n\nnext") } });
    await r.page.locator("[data-role=view-menu-toggle]").first().click();
    await r.page.locator("[data-role=find-in-chat]").click();
    const count = r.page.locator("[data-role=find-count]");
    await r.page.keyboard.type("RUN npm test now next");
    await expect(count).toHaveText("1 of 1");
    expect((await marks(r.page)).current[0]?.replace(/\s+/g, " ")).toMatch(/^run npm test now ?next$/);
    const bar = (await r.page.locator(".find-bar").boundingBox())!;
    expect(bar.x).toBeGreaterThanOrEqual(0);
    expect(bar.x + bar.width).toBeLessThanOrEqual(380);
    await r.page.keyboard.type("zz");
    await expect(count).toHaveText("Nothing found");
    expect(await marks(r.page)).toEqual({ all: 0, current: [] });
    await r.page.keyboard.press("Alt+j");
    await expect(r.page.locator(".find-bar")).toHaveCount(0);
    await expect(r.page.locator("[data-role=own-prompts][role=region]")).toBeVisible();
    await r.page.keyboard.press("Alt+k");
    await expect(r.page.locator("[data-role=own-prompts][role=region]")).toHaveCount(0);
    await expect(r.page.locator(".find-input")).toBeFocused();
    expect(r.pageErrors()).toEqual([]);
  } finally { await ctx.close(); }
});

test("searches a subagent's transcript, and leaves the focus there", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 700, height: 500 } });
  const r = await openRenderer(ctx);
  try {
    await r.receive(showChild());
    await r.receive({ t: "snapshot", chatId: "root1", childId: "ch-1", rev: 1, items: [tool("t1", "a needle"), agent("a1", "<p>done</p>")] });
    await r.page.locator("[data-role=view-menu-toggle]").first().click();
    await r.page.locator("[data-role=find-in-chat]").click();
    await r.page.keyboard.type("needle");
    await expect(r.page.locator("[data-role=find-count]")).toHaveText("1 of 1");
    await expect(r.page.locator(".row.tool")).toHaveClass(/open/);
    expect(await currentInView(r.page)).toBe(true);
    await r.page.keyboard.press("Escape");
    await expect(r.page.locator("[data-role=timeline]")).toBeFocused();
    expect(r.pageErrors()).toEqual([]);
  } finally { await ctx.close(); }
});
