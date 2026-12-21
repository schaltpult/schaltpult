// Round 3 item 1: the shared chat fill. At 1920px and 390px the transcript
// rows and the composer span the chat region between its inline gutters.
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";

const ROWS_AGENT = join(process.cwd(), "test/browser/webapp/support/round2RowsAgent.ts");

const rowsServer = () => agentServer({
  configPrefix: "acp-column-config-",
  projectPrefix: "acp-column-project-",
  cleanup: false,
  agents: [{ key: "rows", displayName: "Rows Agent", args: [ROWS_AGENT], env: { NODE_NO_WARNINGS: "1" } }],
});

async function openRows(page: Page, url: string, project: string): Promise<void> {
  await openChat(page, url, project, "rows");
  const composer = page.locator("textarea[data-role='composer-input']");
  await expect(composer).toBeEnabled();
  await composer.fill("show the rows");
  await composer.press("Enter");
  const summary = page.locator("#app .tool-run-summary").first();
  await expect(summary).toBeVisible({ timeout: 20_000 });
  await summary.click();
  await expect(page.locator("#app .row.tool").first()).toBeVisible();
  await expect(page.locator("#app .row.md:not(.thought)").first()).toBeVisible();
}

type Box = { left: number; right: number; width: number };
type Geometry = { region: Box; row: Box; composer: Box };

async function geometry(page: Page): Promise<Geometry> {
  return page.evaluate(() => {
    const rect = (selector: string): Box => {
      const box = document.querySelector(selector)!.getBoundingClientRect();
      return { left: box.left, right: box.right, width: box.width };
    };
    return {
      region: rect("#chat-region"),
      row: rect("#app .row.md:not(.thought)"),
      composer: rect("#app .composer[data-presentation='refreshed']"),
    };
  });
}

test("the chat fills the region at wide and narrow widths", async ({ page }) => {
  const ctx = await rowsServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await openRows(page, ctx.server.url, ctx.project);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const wide = await geometry(page);
    for (const box of [wide.row, wide.composer]) {
      expect(box.width, `wide box fills the region: ${JSON.stringify(box)}`).toBeGreaterThan(wide.region.width - 60);
      expect(box.left).toBeGreaterThanOrEqual(wide.region.left);
      expect(box.right).toBeLessThanOrEqual(wide.region.right + 1);
    }
    expect(Math.abs(wide.row.left - wide.composer.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(wide.row.right - wide.composer.right)).toBeLessThanOrEqual(1);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const narrow = await geometry(page);
    for (const box of [narrow.row, narrow.composer]) {
      expect(box.width, `narrow box fills the region: ${JSON.stringify(box)}`).toBeGreaterThan(narrow.region.width - 60);
      expect(box.left).toBeGreaterThanOrEqual(narrow.region.left);
      expect(box.right).toBeLessThanOrEqual(narrow.region.right + 1);
    }
    expect(Math.abs(narrow.row.left - narrow.composer.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(narrow.row.right - narrow.composer.right)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("the chat head shares the composer gutters and cards match its width across wide windows", async ({ page }) => {
  const ctx = await rowsServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await openRows(page, ctx.server.url, ctx.project);
    for (const width of [1920, 3840]) {
      await page.setViewportSize({ width, height: width === 3840 ? 2160 : 1080 });
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const m = await page.evaluate(() => {
        const rect = (el: Element) => el.getBoundingClientRect();
        const head = document.querySelector("#chat-region-head")!;
        const visible = [...head.querySelectorAll("button")].filter(b => rect(b).width > 0);
        return {
          title: rect(document.querySelector("#chat-region-title")!).left,
          actionsRight: Math.max(...visible.map(b => rect(b).right)),
          composer: rect(document.querySelector("#app .composer[data-presentation='refreshed']")!).toJSON(),
          tool: rect(document.querySelector("#app .row.tool")!).toJSON(),
          thought: rect(document.querySelector("#app .row.thought")!).toJSON(),
          toolRun: rect(document.querySelector("#app .tool-run")!).toJSON(),
          region: rect(document.querySelector("#chat-region")!).toJSON(),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(Math.abs(m.title - m.composer.left), `head title aligned with the composer at ${width}`).toBeLessThanOrEqual(12);
      expect(Math.abs(m.actionsRight - m.composer.right), `head actions end with the composer at ${width}`).toBeLessThanOrEqual(12);
      expect(m.composer.width, `composer fills the chat at ${width}`).toBeGreaterThan(m.region.width - 60);
      for (const box of [m.tool, m.thought, m.toolRun]) {
        expect(Math.abs(box.width - m.composer.width), `card width matches the composer at ${width}`).toBeLessThanOrEqual(2);
        expect(Math.abs(box.left - m.composer.left), `card left edge matches the composer at ${width}`).toBeLessThanOrEqual(1);
        expect(Math.abs(box.right - m.composer.right), `card right edge matches the composer at ${width}`).toBeLessThanOrEqual(1);
        expect(box.left).toBeGreaterThanOrEqual(m.region.left);
        expect(box.right).toBeLessThanOrEqual(m.region.right);
      }
      expect(m.overflow, `no page overflow at ${width}`).toBeLessThanOrEqual(0);
    }
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
