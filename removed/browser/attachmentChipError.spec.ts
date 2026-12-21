// UI-REVIEW 29 BLOCKER: a send-time chip error must stay inside the one-line
// chip at narrow panel widths. The defect was layout-only (no wrap, no
// ellipsis, `flex: none` on the reason), so only a real browser can prove the
// fix: the name keeps readable width, the reason ellipsizes, and Remove stays
// inside the chip and the viewport.
import { test, expect } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";

const NAME = "meeting-recording.mp3";
// The exact host-built copy for an audio capability failure (panel.ts).
const ERROR = `Couldn't attach ${NAME}: this agent does not support audio attachments.`;

const WIDTHS = [375, 240] as const;

interface Box {
  left: number;
  right: number;
  width: number;
}

interface ChipMetrics {
  viewport: number;
  chip: Box;
  chipClientWidth: number;
  chipScrollWidth: number;
  name: Box;
  error: Box;
  remove: Box;
  pageOverflow: number;
  errorText: string | null;
  errorTitle: string | null;
  label: string | null;
}

const metrics = (): ChipMetrics => {
  const chip = document.querySelector(".attachment-chip.error") as HTMLElement;
  const name = chip.querySelector(".attach-name") as HTMLElement;
  const error = chip.querySelector(".attach-error") as HTMLElement;
  const remove = chip.querySelector(".attachment-remove") as HTMLElement;
  const box = (el: HTMLElement): Box => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, width: r.width };
  };
  return {
    viewport: document.documentElement.clientWidth,
    chip: box(chip),
    chipClientWidth: chip.clientWidth,
    chipScrollWidth: chip.scrollWidth,
    name: box(name),
    error: box(error),
    remove: box(remove),
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    errorText: error.textContent,
    errorTitle: error.getAttribute("title"),
    label: chip.getAttribute("aria-label"),
  };
};

for (const width of WIDTHS) {
  test(`audio chip error stays inside the chip at ${width}px`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 600 } });
    const r = await openRenderer(ctx);
    try {
      await r.showChat({ chatId: "c1" });
      await r.receive({
        t: "chat-attachments",
        chatId: "c1",
        supported: true,
        attachments: [{ id: "att-a1", name: NAME, size: 1_200_000, error: ERROR }],
      });
      const chip = r.page.locator(".attachment-chip.error");
      await expect(chip).toHaveCount(1);
      const m = await r.page.evaluate(metrics);

      // One line kept: the chip itself never scrolls horizontally.
      expect(m.chipScrollWidth, "chip content fits the chip").toBeLessThanOrEqual(m.chipClientWidth + 1);
      // The reason is clipped to the chip, never wider.
      expect(m.error.width, "error span not wider than the chip").toBeLessThanOrEqual(m.chip.width + 1);
      expect(m.error.right, "error span ends inside the chip").toBeLessThanOrEqual(m.chip.right + 1);
      // A readable filename survives (min-width in em, not zero).
      expect(m.name.width, "filename keeps non-zero width").toBeGreaterThan(0);
      // Remove stays pointer-reachable inside the chip and the viewport.
      expect(m.remove.left, "Remove starts inside the chip").toBeGreaterThanOrEqual(m.chip.left - 1);
      expect(m.remove.right, "Remove ends inside the chip").toBeLessThanOrEqual(m.chip.right + 1);
      expect(m.remove.right, "Remove ends inside the viewport").toBeLessThanOrEqual(m.viewport + 1);
      expect(m.remove.width, "Remove keeps its 20px target").toBeGreaterThanOrEqual(19);
      // No page-level horizontal overflow.
      expect(m.pageOverflow, "no horizontal page scroll").toBeLessThanOrEqual(1);
      // The truncated reason stays available: full text via title and aria-label.
      expect(m.errorText).toBe(ERROR);
      expect(m.errorTitle).toBe(ERROR);
      expect(m.label ?? "").toContain(ERROR);
      expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}
