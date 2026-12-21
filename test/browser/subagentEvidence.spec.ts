import { test, expect } from "@playwright/test";
import {
  makeCard,
  makeChild,
  makeSnapshot,
  openOverviewRenderer,
  type CardSummary,
  type OverviewSnapshot,
} from "./support/overviewHarness.js";

/** 56-17: these specs drive the browser renderer; the host-supplied surface
 * fact must suppress the overview row cancel (the browser refuses the intent). */
function browserSnapshot(
  rev: number,
  cards: readonly CardSummary[],
  extra: Partial<OverviewSnapshot> = {},
): OverviewSnapshot {
  return makeSnapshot(rev, cards, { surface: "browser", ...extra });
}

function cards(collapsed = false, idleHidden = true) {
  const children = [
    makeChild("worker", { title: "Worker with a deliberately long name for narrow views", needsInput: true, cancelPermitted: true, hidden: collapsed }),
    makeChild("nested", { depth: 2, ancestorTitles: ["Root", "Worker"], ancestorIds: ["worker"], hidden: collapsed }),
    makeChild("ig:root", { title: "Inactive subagents (2)", stateLabel: undefined, workStateTag: "idle", idleGroupId: "ig:root", idleGroup: { groupId: "ig:root", label: "Inactive subagents (2)", count: 2 }, hidden: collapsed }),
    ...["idle1", "idle2"].map((id) => makeChild(id, { workStateTag: "idle", stateLabel: "Idle · finished", idleGroupId: "ig:root", hidden: collapsed || idleHidden })),
  ];
  return [makeCard("root", { title: "Root", children, descendantSummary: "1 subagent needs input" }), makeCard("other", { primary: "needs-input" })];
}

for (const theme of ["normal", "high-contrast"] as const) {
  for (const width of [240, 320, 480] as const) {
    test(`${theme} ${width}px: nested navigation and idle interactions`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width, height: 400 }, forcedColors: theme === "high-contrast" ? "active" : "none" });
      const r = await openOverviewRenderer(ctx);
      try {
        if (theme === "high-contrast") {
          await r.page.addStyleTag({ content: ":root{--vscode-list-activeSelectionBackground:#123456;--vscode-focusBorder:#00ff00;--vscode-editorWarning-foreground:#ffaa00}" });
        }
        await r.snapshot(browserSnapshot(1, cards(), { selection: { t: "conversation", chatId: "other" } }));
        const main = r.page.locator(".card[data-chat-id='root'] .card-main");
        const disclosure = r.page.locator(".card[data-chat-id='root'] .card-disclosure");
        const worker = r.page.locator(".child-row[data-child-id='worker'] .child-row-main");
        const nested = r.page.locator(".child-row[data-child-id='nested']");
        await main.focus();
        await r.page.keyboard.press("ArrowDown");
        await expect(disclosure).toBeFocused();
        await r.page.keyboard.press("Enter");
        expect((await r.sent()).some(m => m.command === "overview/toggle-expand" && m.childId === "worker")).toBe(true);
        await r.snapshot(browserSnapshot(2, cards(true)));
        await expect(worker).toBeHidden();
        await disclosure.focus();
        await r.page.keyboard.press("Space");
        await r.snapshot(browserSnapshot(3, cards()));
        await expect(worker).toBeVisible();
        await worker.focus();
        await r.page.keyboard.press("Enter");
        expect((await r.sent()).some(m => m.command === "overview/select-child" && m.childId === "worker")).toBe(true);
        await expect(worker).toBeFocused();
        await expect(nested).toHaveAttribute("aria-description", /Root › Worker/);
        await expect(r.page.locator(".child-row[data-child-id='worker'] .child-input-dot")).toBeVisible();
        const group = r.page.locator(".child-row[data-child-id='ig:root'] .child-row-main");
        await group.focus();
        await r.page.keyboard.press("Enter");
        expect((await r.sent()).some(m => m.command === "overview/toggle-idle-group" && m.childId === "ig:root")).toBe(true);
        await r.snapshot(browserSnapshot(4, cards(false, false)));
        await expect(r.page.locator(".child-row[data-child-id='idle1']")).toBeVisible();
        // 56-17: the cancel-capable row renders no row-level cancel or
        // confirmation, and navigating it posts no refused intent.
        const cancel = r.page.locator(".child-row[data-child-id='worker'] .child-cancel");
        await expect(cancel).toHaveCount(0);
        await expect(r.page.locator(".child-row[data-child-id='worker'] .child-cancel-confirm")).toHaveCount(0);
        await worker.focus();
        await r.page.keyboard.press("Enter");
        expect((await r.sent()).some(m => m.command === "overview/child-cancel")).toBe(false);
        const rowBox = await r.page.locator(".child-row[data-child-id='worker'] .child-row-main").boundingBox();
        expect(rowBox).not.toBeNull();
        expect(rowBox!.x).toBeGreaterThanOrEqual(0);
        expect(rowBox!.x + rowBox!.width).toBeLessThanOrEqual(width + 1);
        expect(await r.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
        expect(r.pageErrors()).toEqual([]);
      } finally {
        await ctx.close();
      }
    });
  }
}
