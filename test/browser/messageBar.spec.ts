// 2C: the message bar in real Chromium against the built production renderer.
// Layout truth the fake DOM cannot give: the bar is the last row below the
// status bar, its overlay opens upward and is not clipped, an option error shows
// a marker on the picker plus an entry, and a timeline error row gets a
// Jump to entry that scrolls to it.
import { test, expect } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";
import { barEntry, barLine, openMessages } from "./support/messageBar.js";

const CHAT = "c1";
const OPTIONS = {
  source: "configOptions",
  options: [
    { id: "mode", name: "Mode", category: "mode", currentValue: "a",
      values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
  ],
};

async function chat(r: Renderer): Promise<void> {
  await r.showChat({ chatId: CHAT, sessionOptions: OPTIONS });
  await expect(r.page.locator("[data-role='message-bar']")).toBeVisible();
}

async function box(r: Renderer, selector: string) {
  const b = await r.page.locator(selector).first().boundingBox();
  expect(b, selector).not.toBeNull();
  return b!;
}

test("the bar is the last row of the app, below the status bar", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 500 } });
  const r = await openRenderer(ctx);
  try {
    await chat(r);
    const bar = await box(r, "[data-role='message-bar']");
    const status = await box(r, "[data-role='status-bar']");
    const composer = await box(r, ".composer");
    const app = await box(r, "#app");
    expect(bar.y).toBeGreaterThanOrEqual(status.y + status.height - 1);
    expect(Math.abs(bar.y + bar.height - (app.y + app.height))).toBeLessThanOrEqual(2);
    expect(bar.height).toBeLessThan(40);
    expect(Math.abs(bar.x - composer.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(bar.width - composer.width)).toBeLessThanOrEqual(1);
    await expect(barLine(r.page)).toHaveText("No current messages");
    await expect(r.page.locator("[data-role='message-bar'] .mbar-toggle")).toBeVisible();
    const lastRole = await r.page.evaluate(() => (document.querySelector("#app")!.lastElementChild as HTMLElement).dataset.role);
    expect(lastRole).toBe("message-bar");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("the bar's right edge tracks the composer card with the scrollbar gutter", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 500 } });
  const r = await openRenderer(ctx);
  try {
    await chat(r);
    await r.page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    // Pin a nonzero gutter so the check does not depend on the platform scrollbar paint.
    await r.page.evaluate(() => {
      (document.getElementById("app") as HTMLElement).style.setProperty("--chat-scrollbar-width", "14px");
    });
    const bar = await box(r, "[data-role='message-bar']");
    const composer = await box(r, ".composer");
    // Quiet: the bar stays a full row aligned with the composer card.
    expect(bar.x).toBeCloseTo(composer.x, 1);
    expect(bar.x + bar.width).toBeCloseTo(composer.x + composer.width, 1);
    await r.receive({
      t: "message/set",
      message: {
        key: "option-rejected:c1",
        code: "option.rejected",
        scope: { kind: "app" },
        severity: "warning",
        lifetime: "sticky",
        text: "Heads up",
        dismissible: true,
        createdAt: Date.now(),
        owner: "host",
      },
    });
    await expect(barLine(r.page)).toContainText("Heads up");
    await r.page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await r.page.evaluate(() => {
      (document.getElementById("app") as HTMLElement).style.setProperty("--chat-scrollbar-width", "14px");
    });
    const full = await box(r, "[data-role='message-bar']");
    const composerNow = await box(r, ".composer");
    expect(full.x).toBeCloseTo(composerNow.x, 1);
    expect(full.x + full.width).toBeCloseTo(composerNow.x + composerNow.width, 1);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("opening the list clears the line so content and controls are not shown twice", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    await chat(r);
    const line = barLine(r.page);
    await expect(line).toHaveText("No current messages");
    await expect(r.page.locator("[data-role='message-bar'] .mbar-line .mbar-quiet")).toHaveCount(1);
    const list = await openMessages(r.page);
    await expect(list).toContainText("No current messages");
    await expect(line).toHaveText("");
    await expect(r.page.locator("[data-role='message-bar'] .mbar-toggle")).toBeVisible();
    await r.page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(line).toHaveText("No current messages");
    await expect(r.page.locator("[data-role='message-bar'] .mbar-line .mbar-quiet")).toHaveCount(1);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("the overlay opens upward and is not clipped", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    await chat(r);
    for (let i = 0; i < 12; i++) {
      await r.receive({ t: "op", chatId: CHAT, rev: 2 + i,
        op: { kind: "append", item: { type: "notice", id: `e${i}`, text: `failure number ${i}`, tone: "error" } } });
    }
    const list = await openMessages(r.page);
    const bar = await box(r, "[data-role='message-bar']");
    const open = await list.boundingBox();
    expect(open).not.toBeNull();
    expect(open!.y + open!.height).toBeLessThanOrEqual(bar.y + 1);
    expect(open!.y).toBeGreaterThanOrEqual(0);
    expect(open!.height).toBeGreaterThan(40);
    // Not clipped by a scroll container: the element at the list's centre,
    // and at its last visible entry, is the list itself or something inside it.
    const hit = await r.page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      return el !== null && el.closest("[data-role='message-list']") !== null;
    }, { x: open!.x + open!.width / 2, y: open!.y + open!.height / 2 });
    expect(hit).toBe(true);
    const entry = await barEntry(r.page, "failure number 11");
    await expect(entry).toBeVisible();
    await r.page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("an option error shows a marker on the picker and an entry; no text sits in the status bar", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    await chat(r);
    await r.receive({
      t: "message/set",
      message: {
        key: `option-rejected:${CHAT}`,
        code: "option.rejected",
        scope: { kind: "field", chatId: CHAT, field: "option:mode" },
        severity: "error",
        lifetime: "sticky",
        text: "Couldn't set Mode: rejected by agent. Reverted.",
        dismissible: true,
        createdAt: Date.now(),
        owner: "host",
      },
    });
    const text = "Couldn't set Mode: rejected by agent. Reverted.";
    await expect(barLine(r.page)).toContainText(text);
    const marker = r.page.locator("[data-role='status-bar'] .mbar-marker");
    await expect(marker).toHaveCount(1);
    await expect(marker).toBeVisible();
    // The marker sits right after the picker it belongs to.
    const adjacent = await r.page.evaluate(() => {
      const m = document.querySelector("[data-role='status-bar'] .mbar-marker")!;
      const prev = m.previousElementSibling as HTMLElement | null;
      return prev !== null && (prev.matches("select, [data-config-id]") || prev.querySelector("select, [data-config-id]") !== null);
    });
    expect(adjacent).toBe(true);
    await expect(r.page.locator("[data-role='status-bar']")).not.toContainText(text);
    await expect(await barEntry(r.page, text)).toBeVisible();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("a timeline error row gets a Jump to entry that scrolls to it", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    const items: Record<string, unknown>[] = [
      { type: "notice", id: "boom", text: "prompt failed: boom", tone: "error" },
      ...Array.from({ length: 60 }, (_, i) => ({ type: "notice", id: `n${i}`, text: `row ${i}` })),
    ];
    await r.showChat({ chatId: CHAT, sessionOptions: OPTIONS });
    await r.receive({ t: "snapshot", chatId: CHAT, rev: 1, items });
    // A snapshot replay raises no record (history, not news); a live append does.
    await r.receive({ t: "op", chatId: CHAT, rev: 2, op: { kind: "remove", id: "boom" } });
    await r.receive({ t: "op", chatId: CHAT, rev: 3, op: { kind: "append", item: { type: "notice", id: "late", text: "prompt failed: late", tone: "error" } } });
    await r.receive({ t: "op", chatId: CHAT, rev: 4, op: { kind: "append", item: { type: "notice", id: "tail", text: "tail row" } } });
    await r.page.evaluate(() => {
      const t = document.querySelector("[data-role='timeline']") as HTMLElement;
      t.scrollTop = 0;
    });
    const row = r.page.locator("[data-id='late']");
    const inView = () => row.evaluate((el) => {
      const t = document.querySelector("[data-role='timeline']") as HTMLElement;
      const a = el.getBoundingClientRect();
      const b = t.getBoundingClientRect();
      return a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
    });
    expect(await inView()).toBe(false);
    await expect(barLine(r.page)).toContainText("prompt failed: late");
    await (await openMessages(r.page)).getByRole("button", { name: "Jump to" }).first().click();
    await expect.poll(inView).toBe(true);
    await expect(barLine(r.page)).not.toContainText("prompt failed: late");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("Jump to on a message of another chat asks the host to open that chat, then scrolls to its row", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    await chat(r);
    const key = "agent.crashed:c2";
    await r.receive({
      t: "message/set",
      message: {
        key,
        code: "agent.crashed",
        scope: { kind: "chat", chatId: "c2" },
        severity: "error",
        lifetime: "sticky",
        text: "The agent stopped unexpectedly.",
        needsAction: true,
        dismissible: true,
        createdAt: Date.now(),
        owner: "host",
        anchor: { kind: "timeline", rowId: "crash" },
      },
    });
    await (await openMessages(r.page)).getByRole("button", { name: "Jump to" }).first().click();
    await expect.poll(async () => (await r.sent()).some((m) => m.command === "message/action" && m.key === key && m.actionId === "open-chat")).toBe(true);
    // The host answers by showing the other chat; the row is then scrolled into view.
    const items: Record<string, unknown>[] = [
      { type: "notice", id: "crash", text: "agent stopped", tone: "error" },
      ...Array.from({ length: 60 }, (_, i) => ({ type: "notice", id: `m${i}`, text: `row ${i}` })),
    ];
    await r.showChat({ chatId: "c2", sessionOptions: OPTIONS });
    await r.receive({ t: "snapshot", chatId: "c2", rev: 1, items });
    await expect.poll(() => r.page.locator("[data-id='crash']").evaluate((el) => {
      const t = document.querySelector("[data-role='timeline']") as HTMLElement;
      const a = el.getBoundingClientRect();
      const b = t.getBoundingClientRect();
      return a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
    })).toBe(true);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

const SAMPLE_MESSAGE = {
  key: "mbar-row-click:test",
  code: "internal.unexpected",
  scope: { kind: "app" },
  severity: "warning",
  lifetime: "sticky",
  text: "Heads up",
  dismissible: true,
  createdAt: Date.now(),
  owner: "host",
};

test("a click in the middle of the bar toggles the list and D-32 floors hold at 240/320 px", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    await chat(r);
    await r.receive({ t: "message/set", message: SAMPLE_MESSAGE });
    await expect(barLine(r.page)).toContainText("Heads up");
    const bar = await box(r, "[data-role='message-bar']");
    const list = r.page.locator("[data-role='message-list']");
    const toggle = r.page.locator("[data-role='message-bar'] .mbar-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    // Click the middle of the row (the plain line text, not a button).
    await r.page.mouse.click(bar.x + bar.width / 2, bar.y + bar.height / 2);
    await expect(list).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");

    // A second middle click closes the list again.
    await r.page.mouse.click(bar.x + bar.width / 2, bar.y + bar.height / 2);
    await expect(list).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    // D-32 floors: no page-level horizontal overflow and the bar stays inside
    // the viewport at the VS Code sidebar and narrow-mobile floors.
    for (const width of [240, 320]) {
      await r.page.setViewportSize({ width, height: 400 });
      await r.page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const metrics = await r.page.evaluate(() => {
        const rect = document.querySelector("[data-role='message-bar']")!.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          viewport: window.innerWidth,
        };
      });
      expect(metrics.overflow, `no page overflow at ${width}px`).toBeLessThanOrEqual(0);
      expect(metrics.left, `bar left at ${width}px`).toBeGreaterThanOrEqual(-0.5);
      expect(metrics.right, `bar right at ${width}px`).toBeLessThanOrEqual(metrics.viewport + 0.5);
    }
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("the chat-column bar matches the composer box and its upward list has a popup radius", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 500 } });
  const r = await openRenderer(ctx);
  try {
    await chat(r);
    await r.receive({ t: "message/set", message: SAMPLE_MESSAGE });
    await expect(barLine(r.page)).toContainText("Heads up");
    // The renderer harness has no VS Code theme sheet; supply the border token
    // the way the panel does so the real `--ui-border` resolves.
    await r.page.evaluate(() => document.documentElement.style.setProperty("--vscode-panel-border", "rgb(69, 71, 90)"));
    await r.page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

    const measure = () => r.page.evaluate(() => {
      const info = (selector: string) => {
        const el = document.querySelector(selector) as HTMLElement | null;
        if (el === null) return null;
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          radius: style.borderTopLeftRadius,
          borderTopWidth: style.borderTopWidth,
          borderRightWidth: style.borderRightWidth,
          borderBottomWidth: style.borderBottomWidth,
          borderLeftWidth: style.borderLeftWidth,
        };
      };
      return { bar: info("[data-role='message-bar']"), composer: info(".composer"), bottom: info("[data-role='bottom']") };
    });
    const m = await measure();
    expect(m.bar).not.toBeNull();
    expect(m.composer).not.toBeNull();
    expect(m.bottom).not.toBeNull();
    // Same chat width as the composer box (±1px).
    expect(Math.abs(m.bar!.left - m.composer!.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.bar!.right - m.composer!.right)).toBeLessThanOrEqual(1);
    // Composer's box look: 12px sheet radius and a 1px border on all sides.
    expect(m.bar!.radius).toBe(m.composer!.radius);
    expect(parseFloat(m.bar!.radius)).toBeGreaterThan(0);
    expect(m.bar!.borderTopWidth).toBe("1px");
    expect(m.bar!.borderRightWidth).toBe("1px");
    expect(m.bar!.borderBottomWidth).toBe("1px");
    expect(m.bar!.borderLeftWidth).toBe("1px");
    // Small gap above the bar instead of touching the bottom block.
    expect(Math.abs((m.bar!.top - m.bottom!.bottom) - 4)).toBeLessThanOrEqual(1);

    // The upward list is a floating popup with a non-zero radius, no bottom
    // border (one line with the bar) and no gap where it meets the bar.
    const list = await openMessages(r.page);
    const listInfo = await r.page.evaluate(() => {
      const el = document.querySelector("[data-role='message-list']") as HTMLElement;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        radius: style.borderTopLeftRadius,
        borderBottomWidth: style.borderBottomWidth,
        bottom: rect.bottom,
        height: rect.height,
      };
    });
    expect(listInfo.height).toBeGreaterThan(0);
    expect(parseFloat(listInfo.radius)).toBeGreaterThan(0);
    expect(listInfo.borderBottomWidth).toBe("0px");
    expect(listInfo.bottom).toBeGreaterThanOrEqual(m.bar!.top - 0.5);
    expect(listInfo.bottom).toBeLessThanOrEqual(m.bar!.top + 1.5);
    await r.page.keyboard.press("Escape");
    await expect(list).toBeHidden();

    // Floors at the sidebar / narrow floors with a message present.
    for (const width of [240, 320]) {
      await r.page.setViewportSize({ width, height: 400 });
      await r.page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const narrow = await measure();
      expect(Math.abs(narrow.bar!.left - narrow.composer!.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(narrow.bar!.right - narrow.composer!.right)).toBeLessThanOrEqual(1);
      const overflow = await r.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `no page overflow at ${width}px`).toBeLessThanOrEqual(0);
    }

    // Forced colours keeps the border visible.
    await r.page.emulateMedia({ forcedColors: "active" });
    const forced = await r.page.evaluate(() => {
      const el = document.querySelector("[data-role='message-bar']") as HTMLElement;
      const style = getComputedStyle(el);
      return { width: style.borderTopWidth, style: style.borderTopStyle, color: style.borderTopColor };
    });
    expect(forced.width).toBe("1px");
    expect(forced.style).toBe("solid");
    expect(forced.color.toLowerCase()).not.toBe("rgba(0, 0, 0, 0)");
    await r.page.emulateMedia({ forcedColors: "none" });
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
