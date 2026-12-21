// Extracted from ./modelPicker.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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

function assertNoErrors(r: Renderer) {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

test.describe("39-03 model combobox (built renderer)", () => {
  test("(1) filter narrows and Enter commits the first match with no prior arrow press", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await openPanel(r);
      await panelInput(r).click();
      await panelInput(r).fill("son 4.5");
      await expect(r.page.locator('[data-role=options-panel] [role="option"]')).toHaveCount(2);
      await expect(panelOptions(r)).toHaveCount(1);
      await expect(labelOf(panelOptions(r).first())).toHaveText("Claude Sonnet 4.5");
      await expect(panelPin(r)).toHaveCount(1);
      await expect(panelPin(r)).toHaveAttribute("aria-current", "true");
      await expect(labelOf(panelPin(r))).toHaveText("Model 0");
      await panelInput(r).press("Enter");
      const msg = await r.waitForMessage((m) => m.command === "chat/option-select" && m.value === "m3");
      expect(msg.configId).toBe("model");
      await expect(panelList(r)).toBeHidden();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(2) keyboard model: active row follows Arrow/Home/End and Escape closes the list", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await openPanel(r);
      await panelInput(r).click();
      await expect(panelList(r)).toBeVisible();
      const active = r.page.locator("[data-role=options-panel] .model-picker-option-active");
      await expect(labelOf(active.first())).toHaveText("Model 0");
      let activeId = await active.first().getAttribute("id");
      await expect(panelInput(r)).toHaveAttribute("aria-activedescendant", activeId!);

      await panelInput(r).press("ArrowDown");
      await expect(labelOf(active.first())).toHaveText("Model 1");
      activeId = await active.first().getAttribute("id");
      await expect(panelInput(r)).toHaveAttribute("aria-activedescendant", activeId!);

      await panelInput(r).press("End");
      await expect(labelOf(active.first())).toHaveText("Model 39");
      await panelInput(r).press("Home");
      await expect(labelOf(active.first())).toHaveText("Model 0");

      await panelInput(r).press("Escape");
      await expect(panelList(r)).toBeHidden();
      expect(await panelInput(r).getAttribute("aria-activedescendant")).toBeNull();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(3) the pinned Current row survives a non-matching query and click closes without selecting", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await openPanel(r);
      await panelInput(r).click();
      await panelInput(r).fill("son");
      await expect(panelOptions(r)).toHaveCount(1);
      await expect(panelPin(r)).toHaveCount(1);
      await expect(labelOf(panelPin(r))).toHaveText("Model 0");
      await panelPin(r).locator(".model-picker-option-label").click();
      await expect(panelList(r)).toBeHidden();
      expect((await r.sent()).filter((m) => m.command === "chat/option-select")).toHaveLength(0);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(4) no match shows the empty state and Clear; Enter posts nothing", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await openPanel(r);
      await panelInput(r).click();
      await panelInput(r).fill("zzz");
      await expect(r.page.locator("[data-role=options-panel] .model-picker-empty")).toHaveText("No models match");
      await expect(r.page.locator("[data-role=options-panel] .model-picker-clear")).toBeVisible();
      await expect(panelOptions(r)).toHaveCount(0);
      await expect(panelPin(r)).toHaveCount(1);
      await panelInput(r).press("Enter");
      expect((await r.sent()).filter((m) => m.command === "chat/option-select")).toHaveLength(0);
      await r.page.locator("[data-role=options-panel] .model-picker-clear").click();
      await expect(panelOptions(r)).toHaveCount(40);
      await expect(panelPin(r)).toHaveCount(0);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(5) the star emits the intent while the list stays open; the host echo renders the group", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await openPanel(r);
      await panelInput(r).click();
      const row = optionRow(r, "[data-role=options-panel]", "Claude Sonnet 4.5");
      await expect(row).toHaveCount(1);
      await row.locator(".model-picker-star").click();
      const echoed = await r.waitForMessage((m) => m.command === "chat/option-favorite" && m.favorite === true);
      expect(echoed.value).toBe("m3");
      await expect(panelList(r)).toBeVisible();
      await r.receive({ t: "model-favorites", chatId: "c1", favorites: { model: ["m3"] } });
      await expect(r.page.locator("[data-role=options-panel] .model-picker-group").filter({ hasText: "Favorites" })).toHaveCount(1);
      await expect(optionRow(r, "[data-role=options-panel]", "Claude Sonnet 4.5").locator(".model-picker-star"))
        .toHaveAttribute("aria-pressed", "true");
      await expect(panelList(r)).toBeVisible();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("(13) non-primary and touch presses on a row are inert; a primary click commits", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await barInput(r).click();
      await barInput(r).fill("son");
      await expect(barList(r)).toBeVisible();
      const row = optionRow(r, "[data-role='status-bar']", "Claude Sonnet 4.5");
      await expect(row).toHaveCount(1);

      await row.click({ button: "right" });
      expect((await r.sent()).filter((m) => m.command === "chat/option-select")).toHaveLength(0);
      await expect(barList(r)).toBeVisible();
      await expect(barInput(r)).toHaveValue("son");

      // Synthetic middle press: a real middle click pastes the X11 primary
      // selection into the focused input, an OS artifact unrelated to the guard.
      await row.dispatchEvent("pointerdown", { pointerType: "mouse", button: 1, isPrimary: true, pointerId: 6 });
      expect((await r.sent()).filter((m) => m.command === "chat/option-select")).toHaveLength(0);
      await expect(barList(r)).toBeVisible();
      await expect(barInput(r)).toHaveValue("son");

      await row.dispatchEvent("pointerdown", { pointerType: "touch", button: 0, isPrimary: true, pointerId: 7 });
      expect((await r.sent()).filter((m) => m.command === "chat/option-select")).toHaveLength(0);
      await expect(barList(r)).toBeVisible();
      await expect(barInput(r)).toHaveValue("son");

      await row.click();
      await r.waitForMessage((m) => m.command === "chat/option-select" && m.value === "m3");
      await expect(barInput(r)).toHaveValue("Claude Sonnet 4.5");
      await expect(barList(r)).toBeHidden();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

});
