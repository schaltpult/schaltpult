// Round 3 item 6: the composer reason line sits fully inside the composer frame
// and the needs-answer link focuses the pending request's first control.
import { test, expect } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";

const PERMISSION = {
  kind: "permission",
  interactionId: "p1",
  title: "Edit file",
  toolKind: "edit",
  rawInput: "{}",
  locations: [],
  options: [
    { optionId: "allow", name: "Allow once", kind: "allow_once" },
    { optionId: "reject", name: "Reject", kind: "reject" },
  ],
};

test("the reason line is inside the composer and its link focuses the pending card", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 600 } });
  const r = await openRenderer(ctx);
  try {
    await r.showChat({ chatId: "c1", sessionOptions: { source: "none" } });
    await r.receive({ t: "interactions", chatId: "c1", interactions: [PERMISSION], settled: [], autoApprove: false });
    await r.receive({ t: "turn", chatId: "c1", phase: "waiting", ready: true });
    const reason = r.page.locator(".composer-reason");
    const link = reason.locator("button.composer-reason-link");
    await expect(link).toHaveText("Needs your answer above");
    await expect(link).toBeVisible();
    const geometry = await r.page.evaluate(() => {
      const rect = (selector: string) => {
        const box = document.querySelector(selector)!.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
      };
      return {
        composer: rect(".composer"),
        reason: rect(".composer-reason"),
        link: rect(".composer-reason-link"),
      };
    });
    for (const box of [geometry.reason, geometry.link]) {
      expect(box.top, `reason inside composer: ${JSON.stringify(geometry)}`).toBeGreaterThanOrEqual(geometry.composer.top - 0.5);
      expect(box.bottom, `reason inside composer: ${JSON.stringify(geometry)}`).toBeLessThanOrEqual(geometry.composer.bottom + 0.5);
      expect(box.left).toBeGreaterThanOrEqual(geometry.composer.left - 0.5);
      expect(box.right).toBeLessThanOrEqual(geometry.composer.right + 0.5);
    }

    await link.focus();
    await r.page.keyboard.press("Enter");
    const focused = await r.page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      return {
        text: active?.textContent ?? "",
        inCard: active?.closest(".permission-card") !== null,
      };
    });
    expect(focused.inCard, "focus landed inside the open request card").toBe(true);
    expect(focused.text).toBe("Allow once");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
