// 34-03 (QMD-01, UI-SPEC §2/§4): question-body Markdown in interaction cards,
// measured in real Chromium. The fake DOM proves markup and focus retention;
// only a browser can prove wrapping, internal scrolling and remote images
// rendering as links rather than auto-loading <img> elements.
import { test, expect, type Browser, type Page } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";
import { renderMarkdown } from "../../src/timeline/markdown.js";

const LONG_TOKEN = "t".repeat(120);
const CODE_LINE = "z".repeat(60);
const TABLE_TOKEN = "u".repeat(40);

const BODY = [
  "A paragraph that should wrap inside a narrow card without widening it.",
  "",
  "- first bullet",
  "- second bullet",
  "",
  `An unbroken token: ${LONG_TOKEN}`,
  "",
  "```",
  CODE_LINE,
  "```",
  "",
  `| ${TABLE_TOKEN} | ${TABLE_TOKEN} | ${TABLE_TOKEN} | ${TABLE_TOKEN} |`,
  "| --- | --- | --- | --- |",
  `| ${TABLE_TOKEN} | ${TABLE_TOKEN} | ${TABLE_TOKEN} | ${TABLE_TOKEN} |`,
  "",
  "> a quoted line",
  "",
  "[a link](https://example.com/doc)",
  "",
  "![wide](https://example.com/wide.svg)",
  "",
  "![pixel](https://example.com/pixel.svg)",
].join("\n");

const WIDE_IMG = "https://example.com/wide.svg";
const PIXEL_IMG = "https://example.com/pixel.svg";

// UI-SPEC §2/§4 rules read --vscode-* values; the harness shell serves
// PANEL_STYLES only (styles.ts declares no :root defaults), so without this
// every `var()` border is invalid at computed-value time and measures 0px.
const THEME_VARS =
  ":root{--vscode-panel-border:#888;--vscode-textLink-foreground:#4daafc;" +
  "--vscode-focusBorder:#fff;--vscode-textCodeBlock-background:#111;" +
  "--vscode-editor-background:#000;--vscode-panel-background:#000;--vscode-foreground:#fff;}";

async function chat(r: Renderer, overrides: Record<string, unknown> = {}): Promise<void> {
  await r.showChat({ chatId: "c1", bannerTitle: "agent", sessionOptions: { source: "none" }, ...overrides });
}

async function pushInteractions(r: Renderer, interactions: Record<string, unknown>[]): Promise<void> {
  await r.receive({ t: "interactions", chatId: "c1", interactions, settled: [], autoApprove: false });
}

function formCard(messageHtml: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "elicitation",
    interactionId: "q1",
    mode: "form",
    message: "Question body",
    messageHtml,
    fields: [],
    required: [],
    ...overrides,
  };
}

/** Two animation frames: let layout settle after a push before measuring. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

async function openCard(browser: Browser, width: number, forcedColors = false): Promise<Renderer> {
  const ctx = await browser.newContext({
    viewport: { width, height: 400 },
    ...(forcedColors ? { forcedColors: "active" as const } : {}),
  });
  const r = await openRenderer(ctx);
  // Deterministic route if a regression emits <img>; no request is expected.
  await r.page.route(WIDE_IMG, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="10"></svg>' }));
  await r.page.route(PIXEL_IMG, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>' }));
  await r.page.addStyleTag({ content: THEME_VARS });
  await chat(r);
  await pushInteractions(r, [formCard(renderMarkdown(BODY))]);
  await r.page.waitForFunction(() => {
    const wide = document.querySelector('.card-message a[href="https://example.com/wide.svg"]');
    const pixel = document.querySelector('.card-message a[href="https://example.com/pixel.svg"]');
    return wide !== null && pixel !== null;
  });
  await settle(r.page);
  return r;
}

/** Horizontal overflow of every surface that must never scroll sideways, plus
 * the geometry of the table, link markdown and rules the contract measures. */
async function probe(page: Page) {
  return page.evaluate(() => {
    const one = <T extends Element>(sel: string): T => {
      const el = document.querySelector(sel);
      if (el === null) throw new Error(`missing ${sel}`);
      return el as T;
    };
    const over = (el: HTMLElement) => el.scrollWidth - el.clientWidth;
    const message = one<HTMLElement>(".card-message");
    const table = one<HTMLElement>(".card-message table");
    const pre = one<HTMLElement>(".card-message pre");
    const wide = one<HTMLAnchorElement>('.card-message a[href="https://example.com/wide.svg"]');
    const pixel = one<HTMLAnchorElement>('.card-message a[href="https://example.com/pixel.svg"]');
    const link = one<HTMLElement>('.card-message a[href^="http"]');
    const blockquote = one<HTMLElement>(".card-message blockquote");
    const cell = one<HTMLElement>(".card-message td");
    const style = (el: Element) => getComputedStyle(el);
    return {
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      surfaces: {
        body: over(document.body),
        timeline: over(one<HTMLElement>("[data-role='timeline']")),
        slot: over(one<HTMLElement>("[data-role=interaction-slot]")),
        card: over(one<HTMLElement>(".elicitation-card")),
        message: over(message),
      },
      table: { scrollWidth: table.scrollWidth, clientWidth: table.clientWidth },
      pre: { scrollWidth: pre.scrollWidth, clientWidth: pre.clientWidth },
      images: document.querySelectorAll(".card-message img").length,
      wide: { text: wide.textContent ?? "" },
      pixel: { text: pixel.textContent ?? "" },
      linkUnderline: style(link).textDecorationLine,
      rules: {
        pre: parseFloat(style(pre).borderTopWidth),
        blockquote: parseFloat(style(blockquote).borderLeftWidth),
        cell: parseFloat(style(cell).borderTopWidth),
      },
    };
  });
}

function assertNoErrors(r: Renderer): void {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

test("240px card: wrapped Markdown with no horizontal overflow and a pre that scrolls inside the card", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 240, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    await chat(r);
    await pushInteractions(r, [formCard(renderMarkdown(BODY))]);
    await settle(r.page);

    const p = await probe(r.page);
    expect(p.page, "no page-level horizontal overflow").toBeLessThanOrEqual(1);
    for (const [name, excess] of Object.entries(p.surfaces)) {
      expect(excess, `${name} does not scroll sideways`).toBeLessThanOrEqual(1);
    }
    expect(p.pre.scrollWidth, "the long pre scrolls horizontally inside the card").toBeGreaterThan(p.pre.clientWidth);

    // The prose wrapped rather than being clipped: the 120-char token fits the card.
    const token = await r.page.locator(".card-message p", { hasText: "An unbroken token" }).evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(token.scrollWidth - token.clientWidth, "the unbroken token wraps instead of overflowing").toBeLessThanOrEqual(1);

    assertNoErrors(r);
  } finally {
    await ctx.close();
  }
});

for (const width of [240, 320, 480]) {
  for (const forcedColors of [false, true]) {
    test(`width ${width}${forcedColors ? " forced colors" : ""}: no horizontal overflow, internal table scroll, remote images as links`, async ({ browser }) => {
      const r = await openCard(browser, width, forcedColors);
      try {
        const p = await probe(r.page);
        const cellName = `${width}${forcedColors ? " forced-colo(u)rs" : ""}`;

        expect(p.page, `${cellName}: no page-level horizontal overflow`).toBeLessThanOrEqual(1);
        for (const [name, excess] of Object.entries(p.surfaces)) {
          expect(excess, `${cellName}: ${name} does not scroll sideways`).toBeLessThanOrEqual(1);
        }
        expect(p.table.scrollWidth, `${cellName}: the wide table scrolls horizontally inside the card`)
          .toBeGreaterThan(p.table.clientWidth);
        expect(p.pre.scrollWidth, `${cellName}: the long pre scrolls horizontally inside the card`)
          .toBeGreaterThan(p.pre.clientWidth);

        // Remote images render as links with their alt text; no <img> loads.
        expect(p.images, `${cellName}: remote markdown images emit no img tag`).toBe(0);
        expect(p.wide.text, `${cellName}: the wide image renders its alt text as link text`).toBe("wide");
        expect(p.pixel.text, `${cellName}: the pixel image renders its alt text as link text`).toBe("pixel");

        // Non-colour cues that survive forced high contrast.
        expect(p.linkUnderline, `${cellName}: the link is underlined`).toContain("underline");
        expect(p.rules.pre, `${cellName}: the pre keeps a drawn border`).toBeGreaterThan(0);
        expect(p.rules.blockquote, `${cellName}: the blockquote keeps a drawn rule`).toBeGreaterThan(0);
        expect(p.rules.cell, `${cellName}: table cells keep a drawn border`).toBeGreaterThan(0);

        assertNoErrors(r);
      } finally {
        await r.page.context().close();
      }
    });
  }
}

test("keyboard: the link, every pre and every table are reachable with a visible focus ring", async ({ browser }) => {
  const r = await openCard(browser, 320);
  try {
    // tabindex="0" on every scrollable region (UI-SPEC §4 / WCAG 2.1.1).
    const tabindex = await r.page.evaluate(() => ({
      pre: Array.from(document.querySelectorAll(".card-message pre")).map((el) => el.getAttribute("tabindex")),
      table: Array.from(document.querySelectorAll(".card-message table")).map((el) => el.getAttribute("tabindex")),
    }));
    expect(tabindex.pre).toEqual(["0"]);
    expect(tabindex.table).toEqual(["0"]);

    // The link is in the tab order and keeps the browser's default focus ring.
    await r.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    let linkFocused = false;
    for (let i = 0; i < 120 && !linkFocused; i += 1) {
      await r.page.keyboard.press("Tab");
      linkFocused = await r.page.evaluate(
        () => document.activeElement === document.querySelector('.card-message a[href^="http"]'),
      );
    }
    expect(linkFocused, "Tab reaches the Markdown link").toBe(true);
    const linkOutline = await r.page.evaluate(
      () => getComputedStyle(document.querySelector('.card-message a[href^="http"]')!).outlineStyle,
    );
    expect(linkOutline, "the link shows a focus ring").not.toBe("none");

    // pre/table: focus is driven by the keyboard, so :focus-visible applies.
    for (const sel of [".card-message pre", ".card-message table"]) {
      await r.page.locator(sel).focus();
      await r.page.keyboard.press("Shift+Tab");
      await r.page.keyboard.press("Tab");
      const ring = await r.page.evaluate((s) => {
        const el = document.querySelector(s)!;
        const cs = getComputedStyle(el);
        return {
          focused: document.activeElement === el,
          outlineStyle: cs.outlineStyle,
          outlineWidth: cs.outlineWidth,
        };
      }, sel);
      expect(ring.focused, `${sel} keeps keyboard focus`).toBe(true);
      expect(ring.outlineStyle, `${sel} draws a focus ring`).not.toBe("none");
      expect(ring.outlineWidth, `${sel} draws a focus ring width`).not.toBe("0px");
    }

    assertNoErrors(r);
  } finally {
    await r.page.context().close();
  }
});

test("keyboard: a short code block that does not scroll is not a tab stop (IN-03)", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    await chat(r);
    await pushInteractions(r, [formCard(renderMarkdown("```\nconst x = 1;\n```"))]);
    await settle(r.page);

    const state = await r.page.evaluate(() => {
      const pre = document.querySelector(".card-message pre") as HTMLElement;
      return { tabindex: pre.getAttribute("tabindex"), overflows: pre.scrollWidth > pre.clientWidth };
    });
    expect(state.overflows, "the short pre does not scroll").toBe(false);
    expect(state.tabindex, "a non-scrolling pre is not a tab stop").toBeNull();
    assertNoErrors(r);
  } finally {
    await ctx.close();
  }
});

test("settled card: an overflowing pre is tagged as a keyboard tab stop", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 240, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    await chat(r);
    await r.receive({
      t: "interactions",
      chatId: "c1",
      interactions: [],
      settled: [],
      settledElicitations: [{
        kind: "elicitation",
        interactionId: "s1",
        mode: "form",
        message: "Settled question",
        messageHtml: renderMarkdown("```\n" + "z".repeat(60) + "\n```"),
        outcome: "accept",
      }],
      autoApprove: false,
    });
    await settle(r.page);

    const state = await r.page.evaluate(() => {
      const pre = document.querySelector(".elicitation-card.frozen .card-message pre") as HTMLElement | null;
      if (pre === null) return null;
      return { overflows: pre.scrollWidth > pre.clientWidth, tabindex: pre.getAttribute("tabindex") };
    });
    expect(state, "settled card body mounted").not.toBeNull();
    expect(state!.overflows, "the settled pre scrolls").toBe(true);
    expect(state!.tabindex, "a scrolling settled pre is a tab stop").toBe("0");
    assertNoErrors(r);
  } finally {
    await ctx.close();
  }
});

test("a duplicate interactions push preserves focus and horizontal scroll inside the body (WR-01)", async ({ browser }) => {
  const r = await openCard(browser, 320);
  try {
    // Focus a Markdown link and scroll the long pre away from 0.
    await r.page.evaluate(() => {
      (document.querySelector('.card-message a[href^="http"]') as HTMLElement).focus();
      const pre = document.querySelector(".card-message pre") as HTMLElement;
      pre.scrollLeft = pre.scrollWidth - pre.clientWidth - 1;
    });
    const before = await r.page.evaluate(() => ({
      focused: document.activeElement === document.querySelector('.card-message a[href^="http"]'),
      scrollLeft: (document.querySelector(".card-message pre") as HTMLElement).scrollLeft,
    }));
    expect(before.focused, "precondition: the body link owns focus").toBe(true);
    expect(before.scrollLeft, "precondition: the pre is scrolled away from 0").toBeGreaterThan(0);

    // The host re-announces the same immutable card body.
    await pushInteractions(r, [formCard(renderMarkdown(BODY))]);
    await settle(r.page);

    const after = await r.page.evaluate(() => ({
      focused: document.activeElement === document.querySelector('.card-message a[href^="http"]'),
      scrollLeft: (document.querySelector(".card-message pre") as HTMLElement).scrollLeft,
    }));
    expect(after.focused, "focus inside the body survives a duplicate push").toBe(true);
    expect(after.scrollLeft, "horizontal scroll inside the body survives a duplicate push").toBe(before.scrollLeft);
    assertNoErrors(r);
  } finally {
    await r.page.context().close();
  }
});

test("reveal: a timeline measurably away from its end scrolls to the end and keeps the focused control", async ({ browser }) => {
  const r = await openCard(browser, 320);
  try {
    await r.page.locator(".elicitation-card .opts button").first().focus();
    expect(await r.page.evaluate(() => document.activeElement === document.querySelector(".elicitation-card .opts button")))
      .toBe(true);

    // Real item shape: only `type: "agent"` rows render (`agent_message` is dropped).
    for (let i = 0; i < 40; i += 1) {
      await r.receive({
        t: "op",
        chatId: "c1",
        rev: i + 1,
        op: { kind: "append", item: { type: "agent", id: `m${i}`, text: `row ${i}`, html: `<p>row ${i}</p>` } },
      });
    }
    await settle(r.page);
    await r.page.evaluate(() => { (document.querySelector("[data-role='timeline']") as HTMLElement).scrollTop = 0; });
    await settle(r.page);

    // Precondition: a no-op handler must fail this row, so the range is real
    // and the viewport is away from the end before the reveal is posted.
    const before = await r.page.evaluate(() => {
      const t = document.querySelector("[data-role='timeline']") as HTMLElement;
      return { range: t.scrollHeight - t.clientHeight, top: t.scrollTop };
    });
    expect(before.range, "the timeline has a non-zero scroll range").toBeGreaterThan(0);
    expect(before.top, "the timeline is not at its end before the reveal")
      .toBeLessThan(before.range - 1);

    await r.receive({ t: "reveal", chatId: "c1" });

    await expect.poll(() => r.page.evaluate(() => {
      const t = document.querySelector("[data-role='timeline']") as HTMLElement;
      return t.scrollTop >= t.scrollHeight - t.clientHeight - 1;
    }), { message: "the reveal scrolls the timeline to the content end" }).toBe(true);
    expect(await r.page.evaluate(() => document.activeElement === document.querySelector(".elicitation-card .opts button")),
      "the reveal never moves focus").toBe(true);

    assertNoErrors(r);
  } finally {
    await r.page.context().close();
  }
});
