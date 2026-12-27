// 06.2-25: interaction/options forms in a REAL Chromium browser against the
// built production renderer — native group semantics (fieldset/legend,
// radios), linked errors with first-invalid focus, shared session-option
// pickers, and DOM-identity/selection retention through unrelated updates.
import { test, expect } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";

async function chat(r: Renderer, overrides: Record<string, unknown> = {}) {
  await r.showChat({
    chatId: "c1",
    bannerTitle: "agent",
    sessionOptions: { source: "none" },
    ...overrides,
  });
}

function formCard(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "elicitation", interactionId: "i1", mode: "form", message: "Pick",
    fields: [
      { name: "flavor", label: "Flavor", control: "select", required: false, options: [{ value: "mint", label: "mint" }, { value: "vanilla", label: "vanilla" }], defaultValue: "vanilla" },
      { name: "note", label: "Note", control: "text", required: true, minLength: 3 },
    ],
    required: ["note"],
    ...overrides,
  };
}

async function pushInteractions(r: Renderer, interactions: Record<string, unknown>[]) {
  await r.receive({ t: "interactions", chatId: "c1", interactions, settled: [], autoApprove: false });
}

function assertNoErrors(r: Renderer) {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

test.describe("U03 interaction forms (built renderer)", () => {
  test("native radio group identity, selected state and linked errors with first-invalid focus", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await pushInteractions(r, [formCard()]);
      const fs = r.page.locator("fieldset", { has: r.page.locator("legend", { hasText: "Flavor" }) });
      await expect(fs).toHaveCount(1);
      const radios = fs.locator('input[type="radio"]');
      await expect(radios).toHaveCount(2);
      await expect(radios.first()).toHaveAttribute("name", /:i1:flavor$/);
      await expect(radios.nth(1)).toBeChecked(); // defaultValue vanilla

      const note = r.page.locator('[data-field-name="note"]');
      await expect(note).toBeVisible();
      await expect(r.page.locator(`label[for="${await note.getAttribute("id")}"]`)).toHaveText("Note *");
      await r.page.locator(".elicitation-card").getByRole("button", { name: "Send" }).click();
      const err = r.page.locator(`[id="${await note.getAttribute("aria-describedby")}"]`);
      await expect(err).toHaveText("Note is required.");
      await expect(note).toHaveAttribute("aria-invalid", "true");
      await expect(note).toHaveAttribute("aria-describedby", /err-\d+-i1-note/);
      await expect(note).toBeFocused(); // rejection focuses the first invalid field
      // nothing was sent — the display error is not authority
      expect((await r.sent()).filter((m) => m.command === "chat/elicitation-answer")).toEqual([]);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("unrelated updates preserve the focused field, its value and node identity", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await pushInteractions(r, [formCard()]);
      const note = r.page.locator('[data-field-name="note"]');
      await note.click();
      await note.fill("ab"); // below minLength
      await r.page.locator(".elicitation-card").getByRole("button", { name: "Send" }).click();
      await expect(r.page.locator(`[id="${await note.getAttribute("aria-describedby")}"]`)).toHaveText("Enter a valid value.");
      // mark the live node; unrelated pushes must keep THAT node mounted
      await note.evaluate((el) => { (window as unknown as { __formEl: unknown }).__formEl = el; });
      await r.receive({ t: "session-meta", chatId: "c1", bannerTitle: "agent", usage: { used: 10, size: 100 } });
      await r.receive({ t: "interactions", chatId: "c1", interactions: [formCard()], settled: [], autoApprove: false });
      expect(await note.evaluate((el) => (window as unknown as { __formEl: unknown }).__formEl === el)).toBe(true);
      await expect(note).toHaveValue("ab");
      await expect(note).toBeFocused();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("native radio selection sends a primitive answer after the error clears", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await pushInteractions(r, [formCard()]);
      await r.page.locator('input[type="radio"][value="mint"]').check();
      await r.page.locator('[data-field-name="note"]').fill("hello world");
      await r.page.locator(".elicitation-card").getByRole("button", { name: "Send" }).click();
      const msg = await r.waitForMessage((m) => m.command === "chat/elicitation-answer");
      expect(msg.content).toEqual({ flavor: "mint", note: "hello world" });
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });
});

// --- U04: options/status stability (06.2-25 Task 2) ---

const OPTS = {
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
      id: "temp", name: "Temperature", category: "thought_level", currentValue: "low",
      values: [{ value: "low", label: "Low" }, { value: "high", label: "High" }],
    },
  ],
};

async function meta(r: Renderer, payload: Record<string, unknown>) {
  await r.receive({ t: "session-meta", chatId: "c1", bannerTitle: "agent", usage: null, ...payload });
}

test.describe("U04 options/status stability (built renderer)", () => {
  test("panel shared pickers keep canonical grouping, identity and focus through unrelated pushes", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r, { sessionOptions: OPTS });
      await r.page.locator("[data-role='options-opener']").click();
      const panel = r.page.locator("[data-role=options-panel]");
      await expect(panel).toBeVisible();
      const modePicker = panel.locator(".model-picker[data-config-id='mode']");
      const mode = modePicker.locator(".model-picker-input");
      await expect(mode).toHaveAttribute("aria-label", "Mode");
      await expect(modePicker.locator(".model-picker-group")).toHaveText(["Power"]);
      await expect(modePicker.locator(".model-picker-option")).toHaveCount(3);
      await mode.click();
      await modePicker.locator(".model-picker-option")
        .filter({ has: r.page.locator(".model-picker-option-label", { hasText: "Build" }) }).click();
      await r.waitForMessage((m) => m.command === "chat/option-select" && m.configId === "mode" && m.value === "b");
      await mode.focus();
      await r.page.evaluate(() => { (window as unknown as { __sel: unknown }).__sel = document.activeElement; });
      // unrelated push: sibling value changes; mode pick stays pending
      await meta(r, { sessionOptions: { source: "configOptions", options: [
        OPTS.options[0],
        { id: "temp", name: "Temperature", category: "thought_level", currentValue: "high",
          values: [{ value: "low", label: "Low" }, { value: "high", label: "High" }] },
      ] } });
      expect(await mode.evaluate((el) => (window as unknown as { __sel: unknown }).__sel === el)).toBe(true);
      await expect(mode).toBeFocused();
      await expect(mode).toHaveValue("Build");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("status-bar picker keeps DOM identity and focus through usage and options pushes", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r, { sessionOptions: OPTS });
      const input = r.page.locator("[data-role='status-bar'] .model-picker[data-config-id='mode'] .model-picker-input");
      await input.focus();
      await r.page.evaluate(() => { (window as unknown as { __sel: unknown }).__sel = document.activeElement; });
      await meta(r, { usage: { used: 10, size: 100 } });
      await meta(r, { sessionOptions: { source: "configOptions", options: [
        { ...OPTS.options[0], currentValue: "a" }, OPTS.options[1],
      ] } });
      expect(await input.evaluate((el) => (window as unknown as { __sel: unknown }).__sel === el)).toBe(true);
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("Ask");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("a genuinely removed panel picker hands focus to the next same-component picker", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r, { sessionOptions: OPTS });
      await r.page.locator("[data-role='options-opener']").click();
      await r.page.locator("[data-role=options-panel] .model-picker[data-config-id='temp'] .model-picker-input").focus();
      await meta(r, { sessionOptions: { source: "configOptions", options: [OPTS.options[0]] } });
      await expect(r.page.locator("[data-role=options-panel] .model-picker[data-config-id='mode'] .model-picker-input")).toBeFocused();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });
});

// --- 43-03: form/URL state cards (built renderer) ---

const URL_CARD = {
  kind: "elicitation", interactionId: "u1", mode: "url", message: "Sign in here",
  url: "https://agent.example.com/auth?token=abc", urlHost: "agent.example.com",
  urlOpenable: true, elicitationId: "el-1",
};

test.describe("43-03 form and URL state cards (built renderer)", () => {
  test("D-13: url warnings are visible before consent and Open stays enabled", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await pushInteractions(r, [{ ...URL_CARD, urlWarnings: ["non-https", "userinfo"] }]);
      const warning = r.page.locator(".url-warning");
      await expect(warning).toBeVisible();
      await expect(warning).toContainText("not HTTPS");
      await expect(warning).toContainText("before the site name");
      await expect(r.page.getByRole("button", { name: "Open in browser" })).toBeEnabled();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("several questions: a tab for each, the question itself, and what an option means", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      const options = [{ value: "a", label: "A", description: "The first one" }, { value: "b", label: "B" }];
      await pushInteractions(r, [formCard({
        fields: [
          { name: "question_0", label: "Colour", help: "Which colour do you want?", control: "select", required: true, options },
          { name: "question_0_custom", label: "Other", control: "text", required: false },
          { name: "question_1", label: "Size", help: "Which size do you want?", control: "select", required: false, options },
        ],
        required: ["question_0"],
      })]);
      const card = r.page.locator(".elicitation-card");
      const tabs = card.getByRole("tab");
      await expect(tabs).toHaveText(["Colour *", "Size"]);
      await expect(card.getByText("Which colour do you want?")).toBeVisible();
      await expect(card.getByText("The first one").first()).toBeVisible();
      await expect(card.getByText("Which size do you want?")).toBeHidden();
      await tabs.first().press("ArrowRight");
      await expect(tabs.nth(1)).toBeFocused();
      await expect(card.getByText("Which size do you want?")).toBeVisible();
      await card.getByRole("radio", { name: "B" }).check();
      await expect(tabs.nth(1)).toHaveText("Size ✓");
      await card.getByRole("button", { name: "Send" }).click();
      await expect(tabs.first()).toHaveText("Colour !");
      await expect(card.getByText("Which colour do you want?")).toBeVisible();
      await card.getByRole("radio", { name: "A" }).check();
      await card.getByRole("button", { name: "Send" }).click();
      const answer = (await r.sent()).find((m) => m.command === "chat/elicitation-answer");
      expect(answer?.content).toEqual({ question_0: "a", question_1: "b" });
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });
});
