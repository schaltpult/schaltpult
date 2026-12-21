// 55-08 (UP-05, UI-SPEC §11 backstop rows E2/E4): the additive byte states
// must not break the shipped one-line chip. Real Chromium proves the 240/320/
// 480 geometry for every chip kind, a 256-character name and two error chips.
import { test, expect } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";
import {
  PENDING_COPY_SENTENCE,
  RESTART_UNAVAILABLE_SENTENCE,
  SNAPSHOT_UNAVAILABLE_SENTENCE,
} from "../../src/webview/attachmentChips.js";

const WIDTHS = [240, 320, 480] as const;
const LONG_NAME = `${"a".repeat(252)}.txt`;
const ERROR = `Couldn't attach broken.txt: the file could not be read at send time (ENOENT).`;

interface Box { left: number; right: number; width: number }
interface ChipMetrics {
  className: string;
  chip: Box;
  chipClientWidth: number;
  chipScrollWidth: number;
  name: Box;
  remove: Box;
  state: (Box & { text: string | null; title: string | null }) | null;
  label: string | null;
}
interface Metrics {
  viewport: number;
  pageOverflow: number;
  chips: ChipMetrics[];
}

const measure = (): Metrics => {
  const box = (el: Element): Box => {
    const rect = el.getBoundingClientRect();
    return { left: rect.left, right: rect.right, width: rect.width };
  };
  const chips = Array.from(document.querySelectorAll(".attachment-chip")) as HTMLElement[];
  return {
    viewport: document.documentElement.clientWidth,
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    chips: chips.map(chip => {
      const name = chip.querySelector(".attach-name") as HTMLElement;
      const remove = chip.querySelector(".attachment-remove") as HTMLElement;
      const state = chip.querySelector(".attach-pending, .attach-unavailable, .attach-error") as HTMLElement | null;
      return {
        className: chip.className,
        chip: box(chip),
        chipClientWidth: chip.clientWidth,
        chipScrollWidth: chip.scrollWidth,
        name: box(name),
        remove: box(remove),
        state: state === null ? null : { ...box(state), text: state.textContent, title: state.getAttribute("title") },
        label: chip.getAttribute("aria-label"),
      };
    }),
  };
};

type Kind = {
  label: string;
  attachments: Array<Record<string, unknown>>;
  span: string | null;
  /** The shipped Reading… span carries no title and is not in the a11y name. */
  spanTitle?: string | null;
  spanInLabel?: boolean;
};

const KINDS: Kind[] = [
  { label: "ready", attachments: [{ id: "k-ready", name: "ready.txt", size: 2_048 }], span: null },
  { label: "reading", attachments: [{ id: "k-read", name: "reading.txt", size: 2_048, pending: true }], span: "Reading…", spanTitle: null, spanInLabel: false },
  { label: "pending copy", attachments: [{ id: "k-pend", name: "pending.txt", size: 2_048, state: "pending", reason: "copy" }], span: PENDING_COPY_SENTENCE },
  { label: "unavailable snapshot", attachments: [{ id: "k-snap", name: "gone.txt", size: 2_048, state: "unavailable", reason: "snapshot" }], span: SNAPSHOT_UNAVAILABLE_SENTENCE },
  { label: "unavailable restart", attachments: [{ id: "k-restart", name: "old.txt", size: 2_048, state: "unavailable", reason: "restart" }], span: RESTART_UNAVAILABLE_SENTENCE },
  { label: "error", attachments: [{ id: "k-error", name: "broken.txt", size: 2_048, error: ERROR }], span: ERROR },
  { label: "256-char name", attachments: [{ id: "k-long", name: LONG_NAME, size: 2_048, state: "unavailable", reason: "snapshot" }], span: SNAPSHOT_UNAVAILABLE_SENTENCE },
  {
    label: "two error chips",
    attachments: [
      { id: "k-e1", name: "one.txt", size: 1_024, error: ERROR },
      { id: "k-e2", name: "two.txt", size: 1_024, error: ERROR },
    ],
    span: ERROR,
  },
];

for (const width of WIDTHS) {
  test(`chip states hold their one-line geometry at ${width}px`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 600 } });
    const r = await openRenderer(ctx);
    try {
      await r.showChat({ chatId: "c1" });
      for (const kind of KINDS) {
        await r.receive({
          t: "chat-attachments",
          chatId: "c1",
          supported: true,
          attachments: kind.attachments,
        });
        await expect(r.page.locator(".attachment-chip")).toHaveCount(kind.attachments.length);
        const m = await r.page.evaluate(measure);
        expect(m.viewport).toBe(width);
        expect(m.pageOverflow, `${kind.label}: no horizontal page scroll`).toBeLessThanOrEqual(1);
        expect(m.chips).toHaveLength(kind.attachments.length);
        for (const chip of m.chips) {
          expect(chip.chipScrollWidth, `${kind.label}: chip content fits`).toBeLessThanOrEqual(chip.chipClientWidth + 1);
          expect(chip.name.width, `${kind.label}: name keeps non-zero width`).toBeGreaterThan(0);
          expect(chip.remove.width, `${kind.label}: Remove keeps its 20px target`).toBeGreaterThanOrEqual(19);
          expect(chip.remove.left, `${kind.label}: Remove starts inside the chip`).toBeGreaterThanOrEqual(chip.chip.left - 1);
          expect(chip.remove.right, `${kind.label}: Remove ends inside the chip`).toBeLessThanOrEqual(chip.chip.right + 1);
          expect(chip.remove.right, `${kind.label}: Remove ends inside the viewport`).toBeLessThanOrEqual(m.viewport + 1);
          if (kind.span === null) {
            expect(chip.state).toBeNull();
          } else {
            expect(chip.state, `${kind.label}: state span rendered`).not.toBeNull();
            expect(chip.state!.text).toBe(kind.span);
            expect(chip.state!.title).toBe(kind.spanTitle === undefined ? kind.span : kind.spanTitle);
            expect(chip.state!.right, `${kind.label}: span ends inside the chip`).toBeLessThanOrEqual(chip.chip.right + 1);
            if (kind.spanInLabel !== false) expect(chip.label ?? "", `${kind.label}: full text in aria-label`).toContain(kind.span);
          }
        }
      }
      expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}
