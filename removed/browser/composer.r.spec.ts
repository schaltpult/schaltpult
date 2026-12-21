// Extracted from ./composer.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.2-24: the mounted composer in a REAL Chromium browser against the built
// production renderer — accessible naming/help, send semantics, focus
// retention across same-chat updates, and per-chat draft restoration on
// switching. Unit coverage stays on the shared fake DOM (Mocha).
import { test, expect } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";

async function chat(r: Renderer, overrides: Record<string, unknown> = {}) {
  await r.showChat({
    chatId: "c1",
    bannerTitle: "agent",
    availableCommands: [{ name: "build", description: "Build it" }],
    ...overrides,
  });
}

function assertNoErrors(r: Renderer) {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

test.describe("U02 composer (built renderer)", () => {
  test("stable accessible name + persistent keyboard help survive placeholder churn", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      const input = r.page.locator("[data-role='composer-input']");
      await expect(input).toHaveAttribute("aria-label", "Message");
      const helpId = await input.getAttribute("aria-describedby");
      expect(helpId).toContain("composer-help");
      await expect(r.page.locator(`[id="${helpId}"]`)).toHaveText(
        "Enter to send; Shift+Enter for a new line. Type / for commands. Esc stops the running agent turn.");
      // Placeholder churn (banner rename) must not touch the name/help.
      await r.receive({ t: "session-meta", chatId: "c1", bannerTitle: "renamed", usage: null });
      await expect(input).toHaveAttribute("aria-label", "Message");
      await expect(r.page.locator(`[id="${helpId}"]`)).toBeAttached();
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  // 38-01/38-02 (UXR-06): the Stop affordance names its Escape shortcut only
  // while a turn is running; idle removes both attributes again.
  test("the running Stop carries title + aria-keyshortcuts; idle drops both", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      const btn = r.page.locator("[data-role='composer-btn']");
      await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true });
      await expect(btn).toHaveText("Stop");
      await expect(btn).toHaveAttribute("title", "Stop agent turn (Esc)");
      await expect(btn).toHaveAttribute("aria-keyshortcuts", "Escape");
      await r.receive({ t: "turn", chatId: "c1", phase: "idle", ready: true });
      await expect(btn).not.toHaveAttribute("title");
      await expect(btn).not.toHaveAttribute("aria-keyshortcuts");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("switching restores per-chat drafts verbatim", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r, { draft: "draft in c1" });
      await expect(r.page.locator("[data-role='composer-input']")).toHaveValue("draft in c1");
      await r.showChat({ chatId: "c2", draft: "other draft" });
      await expect(r.page.locator("[data-role='composer-input']")).toHaveValue("other draft");
      await r.showChat({ chatId: "c1", draft: "draft in c1" });
      await expect(r.page.locator("[data-role='composer-input']")).toHaveValue("draft in c1");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });
});
