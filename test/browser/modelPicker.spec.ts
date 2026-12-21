// 39-03: the shared model combobox in a REAL Chromium browser against the
// built production renderer — filter, Enter-without-navigation, the keyboard
// model, the pinned Current row, the empty/Clear state, favorites, the
// two-stage Escape and push survival on both surfaces. Counts are scoped to
// `.model-picker-option`; the pinned Current row is asserted separately.
import { test, expect, type Locator } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";

/** 40 synthetic models; the filter fixture needs a non-ASCII-free, unique hit. */
const SHORT_MODELS = Array.from({ length: 40 }, (_, i) => ({
  value: `m${i}`,
  label: i === 3 ? "Claude Sonnet 4.5" : `Model ${i}`,
  group: i < 20 ? "Anthropic" : "Other",
}));

/** m9 carries a long name so the width assertions can prove it fits. */
const MODELS = SHORT_MODELS.map((m) =>
  m.value === "m9" ? { ...m, label: "Anthropic Claude Opus 4.6 Extended Context Preview" } : m);

const MODEL_OPTIONS = {
  source: "configOptions",
  options: [
    {
      id: "model", name: "Model", category: "model", currentValue: "m0",
      values: MODELS,
    },
  ],
};

const SHORT_OPTIONS = {
  ...MODEL_OPTIONS,
  options: [{ ...MODEL_OPTIONS.options[0], values: SHORT_MODELS }],
};

async function chat(r: Renderer, overrides: Record<string, unknown> = {}) {
  await r.showChat({ chatId: "c1", bannerTitle: "agent", sessionOptions: MODEL_OPTIONS, ...overrides });
}

async function openPanel(r: Renderer): Promise<void> {
  await r.page.locator("[data-role='options-opener']").click();
  await expect(r.page.locator("[data-role=options-panel]")).toBeVisible();
}

const panelInput = (r: Renderer) => r.page.locator("[data-role=options-panel] .model-picker-input");
const panelList = (r: Renderer) => r.page.locator("[data-role=options-panel] .model-picker-list");
const panelOptions = (r: Renderer) => r.page.locator("[data-role=options-panel] .model-picker-option");
const panelPin = (r: Renderer) => r.page.locator("[data-role=options-panel] .model-picker-option-current");
const barInput = (r: Renderer) => r.page.locator("[data-role='status-bar'] .model-picker-input");
const barList = (r: Renderer) => r.page.locator("[data-role='status-bar'] .model-picker-list");

const optionRow = (r: Renderer, surface: "[data-role=options-panel]" | "[data-role='status-bar']", label: string) =>
  r.page.locator(`${surface} .model-picker-option`)
    .filter({ has: r.page.locator(".model-picker-option-label", { hasText: label }) });

const labelOf = (row: Locator) => row.locator(".model-picker-option-label");

async function meta(r: Renderer, payload: Record<string, unknown>) {
  await r.receive({ t: "session-meta", chatId: "c1", bannerTitle: "agent", usage: null, ...payload });
}

function assertNoErrors(r: Renderer) {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

test.describe("39-03 model combobox (built renderer)", () => {

  test("(6) two-stage Escape: the list closes first, the panel only on the second press", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await openPanel(r);
      await panelInput(r).click();
      await expect(panelInput(r)).toHaveAttribute("aria-expanded", "true");
      await panelInput(r).press("Escape");
      await expect(panelInput(r)).toHaveAttribute("aria-expanded", "false");
      await expect(panelList(r)).toBeHidden();
      await expect(r.page.locator("[data-role=options-panel]")).toBeAttached();
      await panelInput(r).press("Escape");
      await expect(r.page.locator("[data-role=options-panel]")).toHaveCount(0);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(7) a session-meta push keeps the query, the open list and the active selection", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await openPanel(r);
      await panelInput(r).click();
      await panelInput(r).fill("son");
      await expect(r.page.locator('[data-role=options-panel] [role="option"]')).toHaveCount(2);
      await expect(panelOptions(r)).toHaveCount(1);
      await meta(r, {
        sessionOptions: {
          source: "configOptions",
          options: [{ ...MODEL_OPTIONS.options[0], currentValue: "m7" }],
        },
      });
      await expect(panelInput(r)).toHaveValue("son");
      await expect(panelList(r)).toBeVisible();
      await expect(panelOptions(r)).toHaveCount(1);
      await expect(labelOf(panelPin(r))).toHaveText("Model 7");
      await expect(panelInput(r)).toBeFocused();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(8) the status-bar picker survives a push with query, node identity and focus intact", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await r.page.evaluate(() => {
        (window as unknown as { __picker: unknown }).__picker = document.querySelector("[data-role='status-bar'] .model-picker");
      });
      await barInput(r).click();
      await barInput(r).fill("son");
      await expect(barList(r)).toBeVisible();
      await meta(r, {
        sessionOptions: {
          source: "configOptions",
          options: [{ ...MODEL_OPTIONS.options[0], currentValue: "m7" }],
        },
      });
      expect(await r.page.locator("[data-role='status-bar'] .model-picker")
        .evaluate((el) => el === (window as unknown as { __picker: unknown }).__picker)).toBe(true);
      await expect(barInput(r)).toHaveValue("son");
      await expect(barList(r)).toBeVisible();
      await barInput(r).press("Enter");
      await r.waitForMessage((m) => m.command === "chat/option-select" && m.value === "m3");
      await expect(barInput(r)).toHaveValue("Claude Sonnet 4.5");
      await expect(barList(r)).toBeHidden();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(9) narrow panes keep the bar picker inline and the panel's own picker", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 240, height: 400 } });
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await openPanel(r);
      // The refreshed composer no longer folds the picker away below 280px: it stays reachable inline.
      await expect(r.page.locator("[data-role='status-bar'] .model-picker")).toBeVisible();
      await expect(r.page.locator("[data-role=options-panel] .model-picker")).toBeVisible();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(10) the status-bar overlay escapes [data-role='bottom']'s clip and stays hit-testable (CR-01)", async ({ browser }) => {
    for (const viewport of [{ width: 1280, height: 720 }, { width: 1000, height: 560 }]) {
      const ctx = await browser.newContext({ viewport });
      const r = await openRenderer(ctx);
      try {
        await chat(r);
        await barInput(r).click();
        await expect(barList(r)).toBeVisible();
        const bottomBox = await r.page.locator("[data-role='bottom']").boundingBox();
        const inputBox = await barInput(r).boundingBox();
        const listBox = await barList(r).boundingBox();
        expect(bottomBox).not.toBeNull();
        expect(inputBox).not.toBeNull();
        expect(listBox).not.toBeNull();
        // The fixed overlay never shrinks below its input and never crosses
        // the viewport's right edge (the input itself now fills the bar's
        // free width, so a long label usually needs no extra growth).
        expect(listBox!.width).toBeGreaterThanOrEqual(inputBox!.width - 0.5);
        expect(listBox!.x).toBeGreaterThanOrEqual(inputBox!.x - 1);
        expect(listBox!.x + listBox!.width).toBeLessThanOrEqual(viewport.width + 0.5);
        // The fixed overlay must sit fully inside the viewport (it can extend
        // above \[data-role='bottom'\]'s top edge), never behind the clipping ancestor.
        expect(listBox!.y).toBeGreaterThanOrEqual(0);
        expect(listBox!.y + listBox!.height).toBeLessThanOrEqual(viewport.height);
        const firstOption = r.page.locator("[data-role='status-bar'] .model-picker-option").first();
        const hit = await firstOption.evaluate((row) => {
          const rect = row.getBoundingClientRect();
          const el = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return el !== null && (row === el || row.contains(el));
        });
        expect(hit, "the first option must be reachable by pointer at its centre").toBe(true);
        const longRow = optionRow(r, "[data-role='status-bar']", "Anthropic Claude Opus 4.6 Extended Context Preview");
        await expect(longRow).toHaveCount(1);
        const labelFits = await labelOf(longRow).evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
        expect(labelFits, "a long model name must not be ellipsized").toBe(true);
        assertNoErrors(r);
      } finally {
        await ctx.close();
      }
    }
  });

  test("(11) an outside click closes the bar list while a row click still commits (WR-03)", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await barInput(r).click();
      await barInput(r).fill("son");
      await expect(barList(r)).toBeVisible();
      await r.page.locator("[data-role='composer-input']").click();
      await expect(barList(r)).toBeHidden();

      await barInput(r).click();
      await barInput(r).fill("son");
      await expect(barList(r)).toBeVisible();
      await optionRow(r, "[data-role='status-bar']", "Claude Sonnet 4.5").click();
      await r.waitForMessage((m) => m.command === "chat/option-select" && m.value === "m3");
      await expect(barInput(r)).toHaveValue("Claude Sonnet 4.5");
      await expect(barList(r)).toBeHidden();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(12) an outside click to the right of the picker band is inert", async ({ browser }) => {
    const viewport = { width: 1280, height: 720 };
    const ctx = await browser.newContext({ viewport });
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await barInput(r).click();
      await barInput(r).fill("son");
      await expect(barList(r)).toBeVisible();
      const inputBox = await barInput(r).boundingBox();
      const listBox = await barList(r).boundingBox();
      expect(inputBox).not.toBeNull();
      expect(listBox).not.toBeNull();
      const nx = Math.min(viewport.width - 8, inputBox!.x + inputBox!.width + 200);
      const ny = Math.max(8, listBox!.y - 40);
      const outside = await r.page.evaluate(
        ([x, y]) => document.elementFromPoint(x, y)?.closest(".model-picker") === null,
        [nx, ny] as const,
      );
      expect(outside, "the probe point must be outside the picker").toBe(true);
      await r.page.mouse.click(nx, ny);
      await expect(barList(r)).toBeHidden();
      expect((await r.sent()).filter((m) => m.command === "chat/option-select")).toHaveLength(0);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(14) Clear keeps the bar picker open, focused and repopulated", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await barInput(r).click();
      await barInput(r).fill("zzzzzz");
      await expect(r.page.locator("[data-role='status-bar'] .model-picker-empty")).toHaveText("No models match");
      await expect(r.page.locator("[data-role='status-bar'] .model-picker-option")).toHaveCount(0);
      await r.page.locator("[data-role='status-bar'] .model-picker-clear").click();
      await expect(barList(r)).toBeVisible();
      await expect(r.page.locator("[data-role='status-bar'] .model-picker-option")).toHaveCount(40);
      await expect(barInput(r)).toBeFocused();
      await expect(barInput(r)).toHaveValue("");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(15) a message-area click right of the picker band is inert", async ({ browser }) => {
    const viewport = { width: 1280, height: 720 };
    const ctx = await browser.newContext({ viewport });
    const r = await openRenderer(ctx);
    try {
      // Short labels keep the list at its input's width, leaving a probe band
      // to the right that the pre-fix viewport-wide overlay used to swallow.
      await chat(r, { sessionOptions: SHORT_OPTIONS });
      // Unfiltered: the list is at its 240 px max height, so it reaches up into
      // the message area where the pre-fix viewport-wide overlay swallowed the click.
      await barInput(r).click();
      await expect(barList(r)).toBeVisible();
      await expect(r.page.locator("[data-role='status-bar'] .model-picker-option")).toHaveCount(40);
      const inputBox = await barInput(r).boundingBox();
      const listBox = await barList(r).boundingBox();
      const bottomBox = await r.page.locator("[data-role='bottom']").boundingBox();
      expect(inputBox).not.toBeNull();
      expect(listBox).not.toBeNull();
      expect(bottomBox).not.toBeNull();
      const nx = Math.min(viewport.width - 8, inputBox!.x + inputBox!.width + 700);
      const ny = listBox!.y + 20;
      expect(nx, "the probe must be right of the picker band").toBeGreaterThan(inputBox!.x + inputBox!.width);
      expect(ny, "the probe must be above [data-role='bottom'], in the message area").toBeLessThan(bottomBox!.y);
      expect(listBox!.x + listBox!.width, "the overlay must not reach the probe").toBeLessThan(nx);
      const outside = await r.page.evaluate(
        ([x, y]) => document.elementFromPoint(x, y)?.closest(".model-picker") === null,
        [nx, ny] as const,
      );
      expect(outside, "the probe point must be outside the picker").toBe(true);
      await r.page.mouse.click(nx, ny);
      await expect(barList(r)).toBeHidden();
      expect((await r.sent()).filter((m) => m.command === "chat/option-select")).toHaveLength(0);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(16) a long inline model label carries the full value in title", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await openPanel(r);
      await panelInput(r).click();
      // Panel content width at the default viewport ellipsizes long ids; the
      // full value stays recoverable on the option label's title (§4/§8).
      const row = optionRow(r, "[data-role=options-panel]", "Anthropic Claude Opus 4.6 Extended Context Preview");
      await expect(row).toHaveCount(1);
      await expect(labelOf(row)).toHaveAttribute("title", "Anthropic Claude Opus 4.6 Extended Context Preview");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(17) the status-bar model control keeps a usable width and holds a long name", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 560 } });
    const r = await openRenderer(ctx);
    try {
      await chat(r, {
        sessionOptions: {
          source: "configOptions",
          options: [{ ...MODEL_OPTIONS.options[0], currentValue: "m9" }],
        },
      });
      const input = barInput(r);
      const picker = r.page.locator("[data-role='status-bar'] .model-picker");
      const opener = r.page.locator("[data-role='status-bar'] [data-role='options-opener']");
      await expect(input).toHaveValue("Anthropic Claude Opus 4.6 Extended Context Preview");
      const [inputBox, pickerBox, openerBox] = await Promise.all([
        input.boundingBox(), picker.boundingBox(), opener.boundingBox(),
      ]);
      expect(inputBox).not.toBeNull();
      expect(pickerBox).not.toBeNull();
      expect(openerBox).not.toBeNull();
      // The refreshed ghost picker keeps its own width next to the opener (it no longer absorbs
      // the row's free width): the field holds the whole name as its value and stays usable.
      expect(inputBox!.width).toBeGreaterThan(120);
      expect(pickerBox!.x + pickerBox!.width).toBeLessThanOrEqual(openerBox!.x);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(20) the composer picker width follows its displayed value", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 560 } });
    const r = await openRenderer(ctx);
    try {
      const longName = "Anthropic Claude Opus 4.6 Extended Context Preview";
      await chat(r, {
        sessionOptions: {
          source: "configOptions",
          options: [
            { ...MODEL_OPTIONS.options[0], currentValue: "m9" },
            {
              id: "thought", name: "Thought", category: "thought_level", currentValue: "low",
              values: [{ value: "low", label: "Low" }, { value: "high", label: "High" }],
            },
          ],
        },
      });
      const shortInput = r.page.locator("[data-role='status-bar'] .model-picker[data-config-id='thought'] .model-picker-input");
      const longInput = r.page.locator("[data-role='status-bar'] .model-picker[data-config-id='model'] .model-picker-input");
      await expect(shortInput).toHaveValue("Low");
      await expect(longInput).toHaveValue(longName);
      const [shortBox, longBox] = await Promise.all([shortInput.boundingBox(), longInput.boundingBox()]);
      expect(shortBox).not.toBeNull();
      expect(longBox).not.toBeNull();
      expect(shortBox!.width, "a short value shrinks below the old 120px floor").toBeLessThan(100);
      expect(longBox!.width, "a long value expands to fit its text").toBeGreaterThan(shortBox!.width + 100);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });


  test("(18) non-Model pickers use the shared combobox, group headers and no favorites", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r, {
        sessionOptions: {
          source: "configOptions",
          options: [
            {
              id: "mode", name: "Mode", category: "mode", currentValue: "a",
              values: [
                { value: "a", label: "Ask" },
                { value: "b", label: "Build" },
                { value: "c", label: "Code", group: "Power" },
              ],
            },
            {
              id: "thought", name: "Thought", category: "thought_level", currentValue: "low",
              values: [{ value: "low", label: "Low" }, { value: "high", label: "High" }],
            },
          ],
        },
      });
      const barMode = r.page.locator("[data-role='status-bar'] .model-picker[data-config-id='mode']");
      const modeInput = barMode.locator(".model-picker-input");
      await expect(modeInput).toHaveValue("Ask");
      await expect(r.page.locator("[data-role='status-bar'] .model-picker-star")).toHaveCount(0);
      await modeInput.click();
      const list = barMode.locator(".model-picker-list");
      await expect(list).toBeVisible();
      await expect(barMode.locator(".model-picker-group")).toHaveText(["Power"]);
      await barMode.locator(".model-picker-option")
        .filter({ has: r.page.locator(".model-picker-option-label", { hasText: "Build" }) }).click();
      await r.waitForMessage((m) => m.command === "chat/option-select" && m.configId === "mode" && m.value === "b");
      await expect(modeInput).toHaveValue("Build");
      await expect(list).toBeHidden();

      await openPanel(r);
      const panelMode = r.page.locator("[data-role=options-panel] .model-picker[data-config-id='mode']");
      await expect(panelMode.locator(".model-picker-star")).toHaveCount(0);
      await expect(panelMode.locator(".model-picker-group")).toHaveText(["Power"]);
      await panelMode.locator(".model-picker-input").click();
      await expect(panelMode.locator(".model-picker-list")).toBeVisible();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(19) the status-bar Mode picker opens upward above its input and commits option-select", async ({ browser }) => {
    const sessions = [
      {
        source: "configOptions",
        options: [
          {
            id: "mode", name: "Mode", category: "mode", currentValue: "ask",
            values: [{ value: "ask", label: "Ask" }, { value: "code", label: "Code" }],
          },
        ],
      },
      {
        source: "modes",
        currentId: "ask",
        available: [{ id: "ask", name: "Ask" }, { id: "code", name: "Code" }],
      },
    ];
    for (const sessionOptions of sessions) {
      const viewport = { width: 1000, height: 560 };
      const ctx = await browser.newContext({ viewport });
      const r = await openRenderer(ctx);
      try {
        await chat(r, { sessionOptions });
        const mode = r.page.locator("[data-role='status-bar'] .model-picker[data-config-id='mode']");
        const input = mode.locator(".model-picker-input");
        const list = mode.locator(".model-picker-list");
        await expect(input).toHaveValue("Ask");
        await input.click();
        await expect(list).toBeVisible();
        const [inputBox, listBox] = await Promise.all([input.boundingBox(), list.boundingBox()]);
        expect(inputBox).not.toBeNull();
        expect(listBox).not.toBeNull();
        // Drop-up: the list's bottom edge stops at/above the input's top edge,
        // and the whole list stays inside the viewport.
        expect(listBox!.y + listBox!.height, "Mode list must open upward")
          .toBeLessThanOrEqual(inputBox!.y + 1);
        expect(listBox!.y).toBeLessThan(inputBox!.y);
        expect(listBox!.y).toBeGreaterThanOrEqual(0);
        expect(listBox!.y + listBox!.height).toBeLessThanOrEqual(viewport.height);
        await optionRow(r, "[data-role='status-bar']", "Code").click();
        await r.waitForMessage((m) => m.command === "chat/option-select" && m.configId === "mode" && m.value === "code");
        await expect(input).toHaveValue("Code");
        await expect(list).toBeHidden();
        assertNoErrors(r);
      } finally {
        await ctx.close();
      }
    }
  });
});
