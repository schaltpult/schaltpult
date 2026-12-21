// UI-06 in the REAL production bundle: a session-meta push carrying usage
// (the in-place path a live turn uses) must move the context footer; the
// show-chat tail (resume/open path) must render it on mount.
import { test, expect } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";

const USAGE = { used: 84137, size: 1000000 };

test("in-place session-meta usage push updates the footer", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await r.showChat({});
    const footer = r.page.locator("[data-role='ctx-footer']");
    await expect(footer).toHaveText("Context unavailable");

    // What the panel posts when the aggregate's usage field changes mid-turn.
    await r.receive({
      t: "session-meta",
      chatId: "c1",
      bannerTitle: "agent",
      usage: USAGE,
      sessionOptions: { source: "none" },
      availableCommands: null,
      autoApprove: false,
    });
    await expect(footer).toHaveText("Context 84k/1m (8%)");
    await expect(footer).toHaveAttribute("title", "Context 84k/1m (8%)");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("usage on the show-chat tail renders on mount (resume path)", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await r.showChat({ usage: USAGE });
    await expect(r.page.locator("[data-role='ctx-footer']")).toHaveText("Context 84k/1m (8%)");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
