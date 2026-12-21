// Extracted from ./forms.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.2-25: interaction/options forms in a REAL Chromium browser against the
// built production renderer — native group semantics (fieldset/legend,
// radios), linked errors with first-invalid focus, and DOM-identity/selection
// retention through unrelated updates. Native select popup + screen-reader
// acceptance stay a pending live gate.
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

test.describe("43-03 form and URL state cards (built renderer)", () => {

  test("a 4+ mixed-field form reviews exact values, Back preserves them, Confirm sends once", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await pushInteractions(r, [{
        kind: "elicitation", interactionId: "f1", mode: "form", message: "Detail",
        fields: [
          { name: "confirm", label: "Confirm", control: "checkbox", required: false, defaultValue: false },
          { name: "level", label: "Level", control: "select", required: false, options: [{ value: "low", label: "low" }, { value: "high", label: "high" }], defaultValue: "low" },
          { name: "count", label: "Count", control: "number", required: false, defaultValue: 3 },
          { name: "note", label: "Note", control: "text", required: false },
        ],
        required: [],
      }]);
      await r.page.locator('[data-field-name="note"]').fill("extra");
      const card = r.page.locator(".elicitation-card");
      await card.getByRole("button", { name: "Send" }).click();
      await expect(card).toContainText("You are sending:");
      await expect(card).toContainText("Confirm: false");
      await expect(card).toContainText("Level: low");
      await expect(card).toContainText("Count: 3");
      await expect(card).toContainText("Note: extra");
      await card.getByRole("button", { name: "Back" }).click();
      await expect(card).not.toContainText("You are sending:");
      await expect(r.page.locator('[data-field-name="note"]')).toHaveValue("extra");
      await expect(r.page.locator('[data-field-name="count"]')).toHaveValue("3");
      await card.getByRole("button", { name: "Send" }).click();
      await card.getByRole("button", { name: "Confirm" }).click();
      const msg = await r.waitForMessage((m) => m.command === "chat/elicitation-answer");
      expect(msg.content).toEqual({ confirm: false, level: "low", count: 3, note: "extra" });
      expect((await r.sent()).filter((m) => m.command === "chat/elicitation-answer")).toHaveLength(1);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("D-06: unsupported required fields name the gap and leave accept disabled", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await pushInteractions(r, [formCard({ unsupportedRequired: ["secret"] })]);
      const card = r.page.locator(".elicitation-card");
      await expect(card).toContainText("secret");
      await expect(card.getByRole("button", { name: "Send" })).toBeDisabled();
      await expect(card.getByRole("button", { name: "Decline" })).toBeEnabled();
      await expect(card.getByRole("button", { name: "Cancel" })).toBeEnabled();
      await expect(r.page.locator('[data-field-name="note"]')).toBeDisabled();
      expect((await r.sent()).filter((m) => m.command === "chat/elicitation-answer")).toEqual([]);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });
});
