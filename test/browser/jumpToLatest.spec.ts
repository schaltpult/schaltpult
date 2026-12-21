// 37-02 (UXR-03/UXR-03b): the deliberate return-to-latest control in real
// Chromium. Every claim here is layout truth the fake DOM cannot expose: a
// detached reader must not move when content lands, one activation must reach
// the true bottom, the cue must appear and clear, mounting must cost no
// layout, and precedence must be byte-identical to the pre-phase behavior.
import { test, expect, type Page } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";
import { rowTop, topStraddlingRow } from "./support/timelineRows.js";

const CHAT = "c1";
const ROW_COUNT = 80;

function items(): Record<string, unknown>[] {
  return Array.from({ length: ROW_COUNT }, (_, i) => ({ type: "notice", id: `n${i}`, text: `row ${i}` }));
}

function assertNoErrors(r: Renderer): void {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

async function rowPitch(page: Page): Promise<number> {
  return (await rowTop(page, "n1")) - (await rowTop(page, "n0"));
}

async function metrics(page: Page): Promise<{ clientHeight: number; scrollHeight: number; scrollTop: number }> {
  return page.evaluate(() => {
    const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
    return {
      clientHeight: timeline.clientHeight,
      scrollHeight: timeline.scrollHeight,
      scrollTop: timeline.scrollTop,
    };
  });
}

async function disableNativeAnchoring(page: Page): Promise<void> {
  await page.evaluate(() => {
    (document.querySelector("[data-role=\"timeline\"]") as HTMLElement).style.overflowAnchor = "none";
  });
}

/** Scroll by the REAL row pitch (height + margin), not the border-box height. */
async function scrollToRow(page: Page, index: number, pitch: number, baseline: number): Promise<void> {
  await page.evaluate(({ i, p, b }) => {
    const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
    timeline.scrollTop = b + i * p;
  }, { i: index, p: pitch, b: baseline });
}

async function appendNotice(r: Renderer, rev: number, id = "appended"): Promise<void> {
  await r.receive({
    t: "op", chatId: CHAT, rev,
    op: { kind: "append", item: { type: "notice", id, text: `row ${id}` } },
  });
}

/** An index whose content above exceeds one viewport, leaving room below. */
function targetIndex(clientHeight: number, pitch: number): number {
  return Math.ceil(clientHeight / pitch) + 2;
}

/** Boots the fixture: pinned at the bottom of an overflowing transcript. */
async function boot(r: Renderer): Promise<void> {
  await r.showChat({ chatId: CHAT });
  await r.receive({ t: "snapshot", chatId: CHAT, rev: 1, items: items() });
  await expect(r.page.locator(`[data-id="n${ROW_COUNT - 1}"]`)).toHaveCount(1);
  await disableNativeAnchoring(r.page);
}

test("detached reader gets no snap and the pill is visible", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 480 } });
  const r = await openRenderer(ctx);
  try {
    await boot(r);
    const pill = r.page.locator(".jump-to-latest");
    const before = await metrics(r.page);
    expect(before.scrollHeight, "fixture must overflow the timeline").toBeGreaterThan(before.clientHeight);
    const pitch = await rowPitch(r.page);
    const baseline = await rowTop(r.page, "n0");
    await scrollToRow(r.page, targetIndex(before.clientHeight, pitch), pitch, baseline);
    await expect(pill).toBeVisible();

    const at = await metrics(r.page);
    const straddling = await topStraddlingRow(r.page);
    await appendNotice(r, 2);
    await expect(r.page.locator('[data-id="appended"]')).toHaveCount(1);
    await expect(pill).toBeVisible();

    const after = await metrics(r.page);
    expect(after.scrollTop, "appended content never moves the detached reader").toBe(at.scrollTop);
    expect(await topStraddlingRow(r.page), "the top row is unchanged").toBe(straddling);
    assertNoErrors(r);
  } finally { await ctx.close(); }
});

test("one action return reaches the true bottom", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 480 } });
  const r = await openRenderer(ctx);
  try {
    await boot(r);
    const pill = r.page.locator(".jump-to-latest");
    const before = await metrics(r.page);
    const pitch = await rowPitch(r.page);
    const baseline = await rowTop(r.page, "n0");
    await scrollToRow(r.page, targetIndex(before.clientHeight, pitch), pitch, baseline);
    await expect(pill).toBeVisible();

    await pill.click();
    const after = await metrics(r.page);
    expect(Math.abs(after.scrollTop - (after.scrollHeight - after.clientHeight)),
      "one activation clamps to the bottom").toBeLessThanOrEqual(1);
    await expect(pill).toBeHidden();
    assertNoErrors(r);
  } finally { await ctx.close(); }
});

test("cue appears on below-viewport growth and clears on return or manual scroll", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 480 } });
  const r = await openRenderer(ctx);
  try {
    await boot(r);
    const pill = r.page.locator(".jump-to-latest");
    const cue = r.page.locator(".jump-to-latest-cue");
    const before = await metrics(r.page);
    const pitch = await rowPitch(r.page);
    const baseline = await rowTop(r.page, "n0");
    await scrollToRow(r.page, targetIndex(before.clientHeight, pitch), pitch, baseline);
    await expect(pill).toBeVisible();
    await expect(cue).toBeHidden();

    await appendNotice(r, 2, "cue1");
    await expect(r.page.locator('[data-id="cue1"]')).toHaveCount(1);
    await expect(cue).toBeVisible();
    await expect(cue).toHaveText("New activity below");
    await expect(pill).toHaveAttribute("aria-label", "New activity below — jump to latest message");

    // Manual return within the 40 px pin edge clears the cue.
    await r.page.evaluate(() => {
      const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
      timeline.scrollTop = timeline.scrollHeight - timeline.clientHeight;
    });
    await expect(pill).toBeHidden();
    await expect(cue).toBeHidden();

    // Detach again, land activity, and return with one activation.
    await scrollToRow(r.page, targetIndex(before.clientHeight, pitch), pitch, baseline);
    await expect(pill).toBeVisible();
    await appendNotice(r, 3, "cue2");
    await expect(r.page.locator('[data-id="cue2"]')).toHaveCount(1);
    await expect(cue).toBeVisible();
    await pill.click();
    await expect(cue).toBeHidden();
    await expect(pill).toBeHidden();
    assertNoErrors(r);
  } finally { await ctx.close(); }
});

test("mounting the pill costs no layout and stays inside .middle", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 480 } });
  const r = await openRenderer(ctx);
  try {
    await boot(r);
    const pill = r.page.locator(".jump-to-latest");
    await expect(pill).toBeHidden();
    const before = await metrics(r.page);
    const topBefore = await rowTop(r.page, "n0");

    const before2 = await metrics(r.page);
    const pitch = await rowPitch(r.page);
    const baseline = await rowTop(r.page, "n0");
    await scrollToRow(r.page, targetIndex(before2.clientHeight, pitch), pitch, baseline);
    await expect(pill).toBeVisible();

    const after = await metrics(r.page);
    expect(after.scrollHeight, "the overlay consumes no layout").toBe(before.scrollHeight);
    expect(await rowTop(r.page, "n0"), "row tops are unchanged").toBe(topBefore);

    const boxes = await r.page.evaluate(() => {
      const pillEl = document.querySelector(".jump-to-latest") as HTMLElement;
      const middle = pillEl.parentElement as HTMLElement;
      return { pill: pillEl.getBoundingClientRect().toJSON(), middle: middle.getBoundingClientRect().toJSON() };
    });
    expect(boxes.pill.right, "no horizontal overflow").toBeLessThanOrEqual(boxes.middle.right + 1);
    expect(boxes.pill.left).toBeGreaterThanOrEqual(boxes.middle.left - 1);
    assertNoErrors(r);
  } finally { await ctx.close(); }
});

test("focus follows the activation modality", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 480 } });
  const r = await openRenderer(ctx);
  try {
    await boot(r);
    const pill = r.page.locator(".jump-to-latest");
    const before = await metrics(r.page);
    const pitch = await rowPitch(r.page);
    const baseline = await rowTop(r.page, "n0");

    // Keyboard: Enter lands focus on the newest row, never the unmounting pill.
    await scrollToRow(r.page, targetIndex(before.clientHeight, pitch), pitch, baseline);
    await expect(pill).toBeVisible();
    await pill.focus();
    await r.page.keyboard.press("Enter");
    await expect(pill).toBeHidden();
    const keyboard = await r.page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const style = el === null ? null : getComputedStyle(el);
      return {
        id: el?.dataset.id ?? null,
        tag: el?.tagName ?? null,
        tabindex: el?.getAttribute("tabindex") ?? null,
        focusVisible: el?.matches(":focus-visible") ?? false,
        outlineStyle: style?.outlineStyle ?? "none",
        outlineWidth: style?.outlineWidth ?? "0px",
      };
    });
    expect(keyboard.id, "focus lands in the content").toBe(`n${ROW_COUNT - 1}`);
    expect(keyboard.tag).toBe("DIV");
    expect(keyboard.tabindex).toBe("-1");
    expect(keyboard.focusVisible, "keyboard focus is :focus-visible").toBe(true);
    expect(keyboard.outlineStyle, "the reading target shows an outline").not.toBe("none");
    expect(keyboard.outlineWidth, "the outline is not zero width").not.toBe("0px");

    // Pointer: clicking the pill never moves focus.
    await r.page.locator("[data-role='composer-input']").focus();
    await scrollToRow(r.page, targetIndex(before.clientHeight, pitch), pitch, baseline);
    await expect(pill).toBeVisible();
    await pill.click();
    await expect(pill).toBeHidden();
    const pointer = await r.page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.role ?? null);
    expect(pointer, "pointer activation leaves the previous focus alone").toBe("composer-input");

    // Mixed modality: the pill was already keyboard-focused, then clicked —
    // it is hidden by the activation, so focus must land in the content.
    await scrollToRow(r.page, targetIndex(before.clientHeight, pitch), pitch, baseline);
    await expect(pill).toBeVisible();
    await pill.focus();
    await pill.click();
    await expect(pill).toBeHidden();
    const mixed = await r.page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return { id: el?.dataset.id ?? null, hidden: el?.classList.contains("jump-to-latest") ?? false };
    });
    expect(mixed.hidden, "focus never stays on the hidden control").toBe(false);
    expect(mixed.id, "focus lands in the content").toBe(`n${ROW_COUNT - 1}`);
    assertNoErrors(r);
  } finally { await ctx.close(); }
});

test("a card appended into the timeline re-derives the control without a scroll", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 480 } });
  const r = await openRenderer(ctx);
  try {
    await boot(r); // pinned at the bottom
    const pill = r.page.locator(".jump-to-latest");
    await expect(pill).toBeHidden();
    const before = await metrics(r.page);

    await r.receive({
      t: "recovery", chatId: CHAT, kind: "open-failed",
      agentName: "demo-agent", agentDisplayName: "Demo Agent", cwd: "/workspace/repo",
    });
    await expect(r.page.locator("[data-role=recovery-card]")).toBeVisible();
    // The card is a direct \[data-role='timeline'\] write: no scroll event, no burst.
    await expect(pill).toBeVisible();
    const after = await metrics(r.page);
    expect(after.scrollTop, "the reader is never moved by the card").toBe(before.scrollTop);
    assertNoErrors(r);
  } finally { await ctx.close(); }
});

test("growing the composer re-derives the control without a scroll", async ({ browser }) => {
  // 45vh composer cap − the default composer height must exceed the 40px pin
  // edge; 480 leaves exactly 40px of growth, 600 leaves ~94px.
  const ctx = await browser.newContext({ viewport: { width: 360, height: 600 } });
  const r = await openRenderer(ctx);
  try {
    await boot(r); // pinned at the bottom
    const pill = r.page.locator(".jump-to-latest");
    await expect(pill).toBeHidden();
    const before = await metrics(r.page);

    // Keyboard growth on the resize handle is the bundled resize path; no
    // scroll event fires, only the timeline box shrinks.
    await r.page.locator("[data-role='composer-resize']").focus();
    for (let i = 0; i < 40; i++) await r.page.keyboard.press("ArrowUp");

    await expect(pill).toBeVisible();
    const after = await metrics(r.page);
    expect(after.clientHeight, "the transcript viewport lost height").toBeLessThan(before.clientHeight);
    assertNoErrors(r);
  } finally { await ctx.close(); }
});

test("precedence is unchanged with the control present", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 480 } });
  const r = await openRenderer(ctx);
  try {
    await boot(r);
    const pill = r.page.locator(".jump-to-latest");
    const before = await metrics(r.page);
    const index = targetIndex(before.clientHeight, await rowPitch(r.page));
    const unseen = `n${index}`;

    // Detach first so the pill is present when the snapshot lands.
    await r.page.evaluate(() => {
      (document.querySelector("[data-role=\"timeline\"]") as HTMLElement).scrollTop = 0;
    });
    await expect(pill).toBeVisible();

    await r.receive({
      t: "snapshot", chatId: CHAT, rev: 2, items: items(), firstUnseenItemId: unseen,
    });
    await expect(r.page.locator(`[data-id="${unseen}"]`)).toHaveCount(1);
    const unseenOffset = await r.page.evaluate((rowId) => {
      const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
      const row = document.querySelector(`[data-id="${rowId}"]`) as HTMLElement;
      return row.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
    }, unseen);
    expect(Math.abs(unseenOffset), "first-unseen still lands at the viewport top").toBeLessThanOrEqual(1);

    // A pinned chat still follows an append with the control present.
    await r.page.evaluate(() => {
      const timeline = document.querySelector("[data-role=\"timeline\"]") as HTMLElement;
      timeline.scrollTop = timeline.scrollHeight;
    });
    await expect(pill).toBeHidden();
    await appendNotice(r, 3, "follow");
    await expect(r.page.locator('[data-id="follow"]')).toHaveCount(1);
    const after = await metrics(r.page);
    expect(Math.abs(after.scrollTop - (after.scrollHeight - after.clientHeight)),
      "pinned follow is unchanged").toBeLessThanOrEqual(1);
    await expect(pill).toBeHidden();
    assertNoErrors(r);
  } finally { await ctx.close(); }
});

test("the round icon button is centred over the column on the composer edge at any width", async ({ browser }) => {
  for (const width of [1920, 390]) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 } });
    const r = await openRenderer(ctx);
    try {
      await boot(r);
      const pill = r.page.locator(".jump-to-latest");
      await r.page.evaluate(() => {
        (document.querySelector("[data-role='timeline']") as HTMLElement).scrollTop = 0;
      });
      await expect(pill).toBeVisible();
      const boxes = await r.page.evaluate(() => {
        const box = (selector: string) => {
          const rect = document.querySelector(selector)!.getBoundingClientRect();
          return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
        };
        return {
          pill: box(".jump-to-latest"),
          composer: box(".composer"),
          bottom: box("[data-role='bottom']"),
          app: box("#app"),
        };
      });
      expect(boxes.pill.width, `pill width at ${width}`).toBeLessThanOrEqual(40);
      expect(boxes.pill.height).toBeLessThanOrEqual(40);
      expect(Math.abs(boxes.pill.width - boxes.pill.height)).toBeLessThanOrEqual(1);
      const pillCentre = boxes.pill.x + boxes.pill.width / 2;
      const composerCentre = boxes.composer.x + boxes.composer.width / 2;
      expect(Math.abs(pillCentre - composerCentre), `pill centred over column at ${width}`).toBeLessThanOrEqual(1.5);
      const pillMiddle = boxes.pill.y + boxes.pill.height / 2;
      expect(Math.abs(pillMiddle - boxes.bottom.y), `pill centred on the composer edge at ${width}`).toBeLessThanOrEqual(2);
      const hit = await r.page.evaluate(() => {
        const rect = document.querySelector(".jump-to-latest")!.getBoundingClientRect();
        const el = document.elementFromPoint(rect.x + rect.width / 2, rect.bottom - 4);
        return el?.closest(".jump-to-latest") !== null;
      });
      expect(hit, `the pill's lower half paints over the composer block at ${width}`).toBe(true);
      await expect(pill).toHaveAttribute("title", "Jump to latest");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  }
});
