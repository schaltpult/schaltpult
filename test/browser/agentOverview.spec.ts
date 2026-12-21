// 06.3-10 (AO-15, §16.2 browser group): the overview surface in a real
// Chromium page — width ladder (240/320/480 + a wide secondary-sidebar rung),
// 50-card scroll independence with resize retention, 200% font zoom reflow,
// and the §14.3 keyboard model against real rendered cards.
import { test, expect, type Page } from "@playwright/test";
import {
  makeChild,
  openOverviewRenderer,
  makeCard,
  makeSnapshot,
  type CardSummary,
  type OverviewSnapshot,
  type OverviewRenderer,
} from "./support/overviewHarness.js";
import { reachable } from "./support/reachable.js";

const WIDTHS = [240, 320, 480, 700] as const;

/** 56-17: these specs drive the browser renderer; the host-supplied surface
 * fact must suppress the overview row cancel (the browser refuses the intent). */
function browserSnapshot(
  rev: number,
  cards: readonly CardSummary[],
  extra: Partial<OverviewSnapshot> = {},
): OverviewSnapshot {
  return makeSnapshot(rev, cards, { surface: "browser", ...extra });
}

async function noHorizontalOverflow(page: Page): Promise<void> {
  const over = await page.evaluate(() => {
    const d = document.documentElement;
    return d.scrollWidth - d.clientWidth;
  });
  expect(over, "no page-level horizontal overflow").toBeLessThanOrEqual(1);
}

async function userIntents(r: OverviewRenderer): Promise<Record<string, unknown>[]> {
  return (await r.sent()).filter((m) => m.command !== "overview/ready" && m.command !== "overview/local-ui");
}

/** 21-06 (INSP-05, E1): a card with a depth-1..3 expanded subtree (a1 → a1b
 * → a1b3) — long titles force the ellipsis/cap rules at every width. */
function nestedCards() {
  const long = "Deliberately long subagent title that must ellipsize instead of widening the page";
  const children = [
    makeChild("a1", { title: long, cancelPermitted: true }),
    makeChild("a1b", { depth: 2, ancestorTitles: ["Root card", "a1"], ancestorIds: ["a1"] }),
    makeChild("a1b3", {
      depth: 3,
      ancestorTitles: ["Root card", "a1", "a1b"],
      ancestorIds: ["a1", "a1b"],
      title: long,
    }),
  ];
  return [
    makeCard("root", { title: "Root card", children, descendantSummary: "1 subagent needs input" }),
    makeCard("b", { primary: "needs-input", unread: true }),
  ];
}

for (const width of WIDTHS) {
  test(`width ${width}: cards render, state label and More action reachable, no horizontal overflow`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 400 } });
    const r = await openOverviewRenderer(ctx);
    try {
      await r.snapshot(browserSnapshot(1, [
        makeCard("a", { title: "A conversation with a deliberately long title that must wrap or clamp instead of forcing the page wider" }),
        makeCard("b", { primary: "needs-input", unread: true, draft: true }),
      ], { selection: { t: "conversation", chatId: "b" }, counts: { open: 2, needsInput: 1 } }));
      await expect(r.page.locator(".overview-counts-text")).toHaveText("2 open · 1 needs input");
      await expect(r.page.locator(".card").first().locator(".card-state")).toHaveText("Working");
      await reachable(r.page, r.page.locator(".card-state").first());
      await reachable(r.page, r.page.locator(".card-menu").first());
      await expect(r.page.locator(".card[data-chat-id='b']")).toHaveClass(/selected/);
      const frame = await r.page.evaluate(() => {
        const body = getComputedStyle(document.body);
        const list = document.querySelector("[data-role='overview-list']")!.getBoundingClientRect();
        const doc = document.documentElement;
        return {
          bodyMargin: body.margin,
          bodyPadding: body.padding,
          listRight: list.right,
          viewportRight: doc.clientWidth,
          pageOverflowX: doc.scrollWidth - doc.clientWidth,
        };
      });
      // No host body gutter: the list spans the full viewport width.
      expect(frame.bodyMargin).toBe("0px");
      expect(frame.bodyPadding).toBe("0px");
      expect(Math.abs(frame.listRight - frame.viewportRight)).toBeLessThanOrEqual(1);
      expect(frame.pageOverflowX).toBeLessThanOrEqual(1);
      await noHorizontalOverflow(r.page);
      expect(r.pageErrors()).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}

test("50 cards: full membership, independent list scroll, actions on the 50th card, resize retains selection and draft markers", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    const cards = Array.from({ length: 50 }, (_, i) => makeCard(`c${i}`, { draft: i === 7 }));
    await r.snapshot(browserSnapshot(1, cards, { selection: { t: "conversation", chatId: "c7" } }));
    await expect(r.page.locator(".overview-counts-text")).toHaveText("50 open");
    expect(await r.page.locator(".card").count()).toBe(50);
    // Membership: every chatId rendered exactly once.
    const ids = await r.page.locator(".card").evaluateAll((els) =>
      els.map((el) => (el as HTMLElement).dataset.chatId));
    expect(new Set(ids).size).toBe(50);

    // Independent vertical scroll: the list scrolls, the page does not.
    const listScrolls = await r.page.locator("[data-role='overview-list']").evaluate((el) => el.scrollHeight > el.clientHeight);
    expect(listScrolls, "list scrolls independently").toBe(true);
    // The window itself never scrolls (scrollHeight still reports the clipped
    // region, so probe the real scroll capability instead).
    await r.page.mouse.wheel(0, 300); // a user wheel gesture — the only honest probe
    await r.page.waitForTimeout(50);
    const windowScrolls = await r.page.evaluate(() => window.scrollY !== 0);
    expect(windowScrolls, "no page-level vertical scroll — the list owns it").toBe(false);
    await noHorizontalOverflow(r.page);

    // The 50th card keeps its actions and they are reachable by deliberate scroll.
    const last = r.page.locator(".card[data-chat-id='c49']");
    await reachable(r.page, last.locator(".card-state"));
    await reachable(r.page, last.locator(".card-menu"));
    await expect(last.locator(".card-draft")).toHaveText("");

    // Resizing the pane resets neither selection nor the draft badge (§5.4/§14.1).
    await r.page.setViewportSize({ width: 240, height: 240 });
    await expect(r.page.locator(".card[data-chat-id='c7']")).toHaveClass(/selected/);
    await expect(r.page.locator(".card[data-chat-id='c7'] .card-draft")).toHaveText("Draft");
    await r.page.setViewportSize({ width: 700, height: 800 });
    await expect(r.page.locator(".card[data-chat-id='c7']")).toHaveClass(/selected/);
    await expect(r.page.locator(".card[data-chat-id='c7'] .card-draft")).toHaveText("Draft");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("200% font zoom: cards reflow, state/actions/counts stay reachable, no horizontal overflow", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    await r.snapshot(browserSnapshot(1, [
      makeCard("a", { title: "Long title " + "x".repeat(120) }),
      makeCard("b", { primary: "crashed" }),
      makeCard("c", { primary: "needs-input", unread: true }),
    ]));
    await r.page.addStyleTag({ content: "html{font-size:26px}" }); // ~200% of 13px; user zoom, not DPR
    await reachable(r.page, r.page.locator("[data-role='overview-counts']"));
    await reachable(r.page, r.page.locator(".card-state").first());
    await reachable(r.page, r.page.locator(".card-menu").last());
    await noHorizontalOverflow(r.page);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("keyboard model (§14.3): roving Arrow/Home/End, Enter/Space activation, F2 rename, menu focus restoration", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    await r.snapshot(browserSnapshot(1, [makeCard("a"), makeCard("b"), makeCard("c")]));
    const first = r.page.locator(".card[data-chat-id='a'] .card-main");
    const second = r.page.locator(".card[data-chat-id='b'] .card-main");
    const last = r.page.locator(".card[data-chat-id='c'] .card-main");

    // Roving focus: exactly one activation button owns tabindex 0.
    await first.focus();
    expect(await r.page.locator(".card-main[tabindex='0']").count()).toBe(1);

    await r.page.keyboard.press("ArrowDown");
    await expect(second).toBeFocused();
    await r.page.keyboard.press("End");
    await expect(last).toBeFocused();
    await r.page.keyboard.press("Home");
    await expect(first).toBeFocused();

    // Enter activates the focused card (intent carries the chatId).
    await r.page.keyboard.press("Enter");
    expect((await userIntents(r)).some((m) => m.command === "overview/activate" && m.chatId === "a")).toBe(true);

    // F2 opens the rename input focused; Escape dismisses and restores focus.
    await r.page.keyboard.press("F2");
    const input = r.page.locator(".card[data-chat-id='a'] .card-rename");
    await expect(input).toBeFocused();
    await r.page.keyboard.press("Escape");
    await expect(input).toHaveCount(0);
    await expect(first).toBeFocused();

    // Space on a card activates it too.
    await r.page.keyboard.press(" ");
    expect((await userIntents(r)).filter((m) => m.command === "overview/activate").length).toBeGreaterThanOrEqual(2);

    // Menu: Escape closes and restores focus to the opener (§14.3).
    const menuButton = r.page.locator(".card[data-chat-id='b'] .card-menu");
    await menuButton.click();
    const popup = r.page.locator(".card-menu-popup");
    await expect(popup).toBeVisible();
    await r.page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await expect(menuButton).toBeFocused();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("card-menu keyboard model (6A): menu/menuitem roles, Arrow/Home/End roving, Escape restore, click isolation", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    await r.snapshot(browserSnapshot(1, [makeCard("a", { permittedActions: ["rename", "cancel-turn"] })]));
    const menuButton = r.page.locator(".card[data-chat-id='a'] .card-menu");
    const popup = r.page.locator(".card-menu-popup");

    // Keyboard-open from the More control: first item focused, ARIA menu roles.
    await menuButton.focus();
    await r.page.keyboard.press("Enter");
    await expect(popup).toBeVisible();
    await expect(popup).toHaveAttribute("role", "menu");
    const items = popup.locator('[role="menuitem"]');
    await expect(items).toHaveCount(3); // rename, cancel turn, next needing input
    for (const item of await items.all()) await expect(item).toHaveAttribute("tabindex", "-1");
    await expect(items.first()).toBeFocused();

    // ArrowDown walks forward and wraps; ArrowUp walks back and wraps.
    await r.page.keyboard.press("ArrowDown");
    await expect(items.nth(1)).toBeFocused();
    await r.page.keyboard.press("ArrowDown");
    await expect(items.nth(2)).toBeFocused();
    await r.page.keyboard.press("ArrowDown");
    await expect(items.first()).toBeFocused();
    await r.page.keyboard.press("ArrowUp");
    await expect(items.last()).toBeFocused();
    await r.page.keyboard.press("Home");
    await expect(items.first()).toBeFocused();
    await r.page.keyboard.press("End");
    await expect(items.last()).toBeFocused();

    // Escape closes and returns focus to the opener.
    await r.page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await expect(menuButton).toBeFocused();

    // Choosing an item posts only that action — never the owning card's activate.
    await r.page.keyboard.press("Enter");
    await expect(popup).toBeVisible();
    await popup.locator('[role="menuitem"]', { hasText: "Cancel turn" }).click();
    await expect(popup).toHaveCount(0);
    const sent = await userIntents(r);
    expect(sent.filter((m) => m.command === "overview/cancel-turn")).toEqual([{ command: "overview/cancel-turn", chatId: "a" }]);
    expect(sent.filter((m) => m.command === "overview/activate")).toEqual([]);
    await expect(menuButton).toBeFocused();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("Tab reaches the roving card button and each More control in sequence (§14.3)", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    await r.snapshot(browserSnapshot(1, [makeCard("a"), makeCard("b")]));
    await r.page.keyboard.press("Tab"); // first roving card button
    await expect(r.page.locator(".card[data-chat-id='a'] .card-main")).toBeFocused();
    await r.page.keyboard.press("Tab"); // its More control
    await expect(r.page.locator(".card[data-chat-id='a'] .card-menu")).toBeFocused();
    await r.page.keyboard.press("Tab"); // next card's More control (roving: not its main button)
    await expect(r.page.locator(".card[data-chat-id='b'] .card-menu")).toBeFocused();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

for (const width of [240, 320] as const) {
  test(`width ${width}: status row wraps within .card-status; empty detail/health reserve no height (AO-08 12)`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 400 } });
    const r = await openOverviewRenderer(ctx);
    try {
      const longDetail = "Detail text ".repeat(12);
      await r.snapshot(browserSnapshot(1, [
        makeCard("full", { unread: true, draft: true, detail: longDetail }),
        makeCard("bare"),
      ]));
      const card = r.page.locator(".card[data-chat-id='full']");
      const row = card.locator(".card-status");
      await expect(card.locator(".unread-dot")).toBeVisible();
      await expect(card.locator(".card-draft")).toBeVisible();
      // The badge wraps within the status row — never below it, never its own card-main row.
      const boxes = await row.locator(".card-state, .card-draft").evaluateAll(
        (els) => els.map((el) => (el as HTMLElement).getBoundingClientRect().toJSON()));
      const rowBox = await row.boundingBox();
      const [stateBox, badgeBox] = boxes;
      expect(badgeBox.y).toBeGreaterThanOrEqual(stateBox.y - 0.5);
      expect(badgeBox.y + badgeBox.height).toBeLessThanOrEqual(rowBox!.y + rowBox!.height + 0.5);
      // Two visual lines at most: dot/state line and the badge line.
      expect(badgeBox.y - stateBox.y).toBeLessThanOrEqual(stateBox.height + 1);
      // Empty detail/health collapse to zero height; the bare card is shorter.
      const bare = r.page.locator(".card[data-chat-id='bare']");
      await expect(bare.locator(".card-detail")).toBeHidden();
      await expect(bare.locator(".card-health")).toBeHidden();
      expect(await bare.locator(".card-detail").boundingBox()).toBeNull();
      expect(await bare.locator(".card-health").boundingBox()).toBeNull();
      const fullBox = await card.boundingBox();
      const bareBox = await bare.boundingBox();
      expect(fullBox!.height).toBeGreaterThan(bareBox!.height + 8, "detail text drives card height");
      await noHorizontalOverflow(r.page);
      expect(r.pageErrors()).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}

// --- 21-06 (INSP-05/AC-16): nested rows on the full width ladder, keyboard
// walk through the roving chain, aria exposure, and the contrast rung. ---

for (const width of WIDTHS) {
  test(`nested rows width ${width}: child rows render, no horizontal overflow, no browser cancel, indent caps at 48px`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 400 } });
    const r = await openOverviewRenderer(ctx);
    try {
      await r.snapshot(browserSnapshot(1, nestedCards(), { counts: { open: 2, needsInput: 1, subagents: 3 } }));
      await expect(r.page.locator(".child-row")).toHaveCount(3);
      // Rows render INSIDE the owning card's bordered box, not as loose list siblings.
      const card = r.page.locator(".card[data-chat-id='root']");
      await expect(card.locator(".child-row")).toHaveCount(3);
      const cardBox = await card.boundingBox();
      for (const cid of ["a1", "a1b", "a1b3"]) {
        const rowBox = await card.locator(`.child-row[data-child-id='${cid}']`).boundingBox();
        expect(rowBox).not.toBeNull();
        expect(rowBox!.x, `row ${cid} starts within the card`).toBeGreaterThanOrEqual(cardBox!.x);
        expect(rowBox!.x + rowBox!.width, `row ${cid} ends within the card`)
          .toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1);
      }
      await noHorizontalOverflow(r.page);
      // E1: the depth-3 indent caps at 48px (indent-N classes stop at 3).
      const box = await r.page.locator(".child-row[data-child-id='a1b3']").boundingBox();
      expect(box).not.toBeNull();
      const pad = await r.page.locator(".child-row[data-child-id='a1b3']")
        .evaluate((el) => parseInt(getComputedStyle(el).paddingLeft, 10));
      expect(pad, "indent caps at 48px").toBeLessThanOrEqual(48);
      // 56-17: a cancel-capable row carries no row-level cancel in the browser.
      await expect(r.page.locator(".child-row[data-child-id='a1'] .child-cancel")).toHaveCount(0);
      await expect(r.page.locator(".child-row[data-child-id='a1'] .child-cancel-confirm")).toHaveCount(0);
      // Titles ellipsize: the row's client width stays within the viewport.
      const rowBox = await r.page.locator(".child-row[data-child-id='a1'] .child-row-main").boundingBox();
      expect(rowBox!.x).toBeGreaterThanOrEqual(0);
      expect(rowBox!.x + rowBox!.width).toBeLessThanOrEqual(width + 1);
      expect(r.pageErrors()).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}

test("nested keyboard walk (§14.3 + INSP-05): arrows traverse card → disclosure → child rows → next card; Enter/Space toggle + select", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    await r.snapshot(browserSnapshot(1, nestedCards()));
    const cardMain = r.page.locator(".card[data-chat-id='root'] .card-main");
    const disclosure = r.page.locator(".card[data-chat-id='root'] .card-disclosure");
    const child1 = r.page.locator(".child-row[data-child-id='a1'] .child-row-main");
    const child2 = r.page.locator(".child-row[data-child-id='a1b'] .child-row-main");
    const child3 = r.page.locator(".child-row[data-child-id='a1b3'] .child-row-main");
    const nextCard = r.page.locator(".card[data-chat-id='b'] .card-main");

    await cardMain.focus();
    expect(await r.page.locator("[tabindex='0']").count()).toBeGreaterThanOrEqual(1);
    await r.page.keyboard.press("ArrowDown");
    await expect(disclosure).toBeFocused();
    await r.page.keyboard.press("ArrowDown");
    await expect(child1).toBeFocused();
    await r.page.keyboard.press("ArrowDown");
    await expect(child2).toBeFocused();
    await r.page.keyboard.press("End");
    await expect(nextCard).toBeFocused(); // the chain's last element is the next card
    await r.page.keyboard.press("Home");
    await expect(cardMain).toBeFocused();
    await r.page.keyboard.press("ArrowDown");
    await expect(disclosure).toBeFocused();
    await r.page.keyboard.press("ArrowDown");
    await expect(child1).toBeFocused();
    await r.page.keyboard.press("ArrowUp");
    await expect(disclosure).toBeFocused();

    // Enter on the disclosure posts toggle-expand; the host round-trips a
    // snapshot with rows hidden — aria-expanded flips through the snapshot.
    await r.page.keyboard.press("Enter");
    expect((await userIntents(r)).some((m) => m.command === "overview/toggle-expand" && m.chatId === "root" && m.childId === "a1")).toBe(true);
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    const collapsed = nestedCards();
    collapsed[0].children = collapsed[0].children!.map((c) => ({ ...c, hidden: true }));
    await r.snapshot(browserSnapshot(2, collapsed));
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    for (const cid of ["a1", "a1b", "a1b3"]) {
      await expect(r.page.locator(`.child-row[data-child-id='${cid}']`)).toBeHidden();
    }
    // Re-expand: Space on the disclosure posts toggle-expand again.
    await disclosure.focus();
    await r.page.keyboard.press(" ");
    expect((await userIntents(r)).filter((m) => m.command === "overview/toggle-expand").length).toBeGreaterThanOrEqual(2);
    await r.snapshot(browserSnapshot(3, nestedCards()));
    await expect(child1).toBeVisible();

    // Enter on a child row posts select-child; the host round-trips a
    // child-selection snapshot (the row keeps identity, no selected class
    // renderer-side — selection follows the snapshot).
    await child1.focus();
    await r.page.keyboard.press("Enter");
    expect((await userIntents(r)).some((m) => m.command === "overview/select-child" && m.chatId === "root" && m.childId === "a1")).toBe(true);
    await expect(child1).toBeFocused();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("nested aria exposure (INSP-05): aria-expanded, aria-level per depth, ancestor path on title + aria-description", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    await r.snapshot(browserSnapshot(1, nestedCards()));
    const disclosure = r.page.locator(".card[data-chat-id='root'] .card-disclosure");
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(disclosure).toHaveAttribute("aria-label", "Subagents of Root card");
    // aria-level = depth + 1 at every depth; list/listitem roles kept.
    await expect(r.page.locator(".child-row[data-child-id='a1']")).toHaveAttribute("aria-level", "2");
    await expect(r.page.locator(".child-row[data-child-id='a1b']")).toHaveAttribute("aria-level", "3");
    await expect(r.page.locator(".child-row[data-child-id='a1b3']")).toHaveAttribute("aria-level", "4");
    // The full ancestor path rides title + aria-description at every depth.
    const row = r.page.locator(".child-row[data-child-id='a1b3']");
    await expect(row).toHaveAttribute("aria-description", "Root card › a1 › a1b › Deliberately long subagent title that must ellipsize instead of widening the page");
    expect(await row.evaluate((el) => (el as HTMLElement).title)).toBe("Root card › a1 › a1b › Deliberately long subagent title that must ellipsize instead of widening the page");
    // Child rows keep role=listitem in the SAME list (never tree/treeitem).
    expect(await r.page.locator("[role='tree'], [role='treeitem']").count()).toBe(0);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("high-contrast rung (AC-16): selected/focus/needs-input stay theme-token distinguishable", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    const kids = [
      makeChild("a1", { needsInput: true }),
      makeChild("a2", { unread: true }),
    ];
    await r.snapshot(browserSnapshot(1, [
      makeCard("root", { children: kids }),
      makeCard("b", { primary: "needs-input" }),
    ], { selection: { t: "conversation", chatId: "b" } }));
    await r.page.addStyleTag({ content: ":root{--vscode-list-inactiveSelectionBackground:#123456;--vscode-list-activeSelectionBackground:#0000ff;--vscode-focusBorder:#00ff00;--vscode-editorWarning-foreground:#ffaa00;--vscode-editorWidget-border:#888888}" });
    // Selection via --vscode-list-inactiveSelectionBackground.
    const sel = r.page.locator(".card[data-chat-id='b']");
    expect(await sel.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(18, 52, 86)");
    // Focus via --vscode-focusBorder on the child-row roving control.
    const childBtn = r.page.locator(".child-row[data-child-id='a1'] .child-row-main");
    await childBtn.focus();
    expect(await childBtn.evaluate((el) => getComputedStyle(el).outlineColor)).toBe("rgb(0, 255, 0)");
    // needs-input marker falls back to --vscode-editorWarning-foreground.
    const dot = r.page.locator(".child-row[data-child-id='a1'] .child-input-dot");
    expect(await dot.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(255, 170, 0)");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("card selection is neutral, the needs-input edge is the warning colour, and the state dot is plain", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    await r.page.addStyleTag({ content: ":root{" +
      "--vscode-list-inactiveSelectionBackground:#123456;" +
      "--vscode-list-activeSelectionBackground:#0000ff;" +
      "--vscode-focusBorder:#00ff00;" +
      "--vscode-editorWarning-foreground:#ffaa00;" +
      "--vscode-editorWidget-border:#888888;" +
      "--vscode-panel-border:#333333;" +
      "--vscode-sideBar-background:#111111;" +
      "--vscode-foreground:#eeeeee;" +
      "--vscode-descriptionForeground:#aaaaaa;" +
      "--vscode-button-background:#0078d4;" +
      "--vscode-testing-iconPassed:#00ff00" +
      "}" });
    const cards = [makeCard("selected", { primary: "ready" }), makeCard("attention", { primary: "needs-input" })];
    await r.snapshot(browserSnapshot(1, cards, { selection: { t: "conversation", chatId: "selected" } }));

    const selected = await r.page.locator(".card[data-chat-id='selected']").evaluate((el) => {
      const cs = getComputedStyle(el);
      return { background: cs.backgroundColor, border: cs.borderTopColor, boxShadow: cs.boxShadow };
    });
    expect(selected.background, "selected background is the inactive selection token").toBe("rgb(18, 52, 86)");
    expect(selected.background).not.toBe("rgb(255, 170, 0)");
    expect(selected.border).not.toBe("rgb(255, 170, 0)");
    expect(selected.boxShadow).toContain("2px");
    expect(selected.boxShadow).toContain("rgb(0, 255, 0)");
    expect(selected.boxShadow).not.toContain("rgb(255, 170, 0)");

    const attention = await r.page.locator(".card[data-chat-id='attention']").evaluate((el) => {
      const cs = getComputedStyle(el);
      const state = el.querySelector(".card-state") as HTMLElement;
      const dot = getComputedStyle(state, "::before");
      return {
        boxShadow: cs.boxShadow,
        stateText: state.textContent ?? "",
        stateColor: getComputedStyle(state).color,
        stateShadow: getComputedStyle(state).boxShadow,
        dotContent: dot.content,
        dotOutline: dot.outlineStyle,
        dotShadow: dot.boxShadow,
        dotColor: dot.backgroundColor,
      };
    });
    expect(attention.boxShadow).toContain("3px");
    expect(attention.boxShadow).toContain("rgb(255, 170, 0)");
    expect(attention.stateText).toBe("Needs input");
    expect(attention.stateColor).toBe("rgb(255, 170, 0)");
    expect(attention.stateShadow).toBe("none");
    expect(attention.dotContent).not.toBe("none");
    expect(attention.dotOutline).toBe("none");
    expect(attention.dotShadow).toBe("none");
    expect(attention.dotColor).toBe("rgb(255, 170, 0)");

    // Selection on the attention card keeps the warning edge (attention wins).
    await r.snapshot(browserSnapshot(2, cards, { selection: { t: "conversation", chatId: "attention" } }));
    const selectedAttention = await r.page.locator(".card[data-chat-id='attention']").evaluate((el) => {
      const cs = getComputedStyle(el);
      return { background: cs.backgroundColor, boxShadow: cs.boxShadow };
    });
    expect(selectedAttention.background).toBe("rgb(18, 52, 86)");
    expect(selectedAttention.boxShadow).toContain("3px");
    expect(selectedAttention.boxShadow).toContain("rgb(255, 170, 0)");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

// --- 22-06 (IDLE-02, AC-06): the idle disclosure row in the real renderer —
// chevron, keyboard parity, aria, the width ladder, and selection surviving
// a regroup. All facts ride the host snapshot (snapshot replay only). ---

/** 22-06: an idle-group fixture — the host's wire shape verbatim: a group
 * row (idleGroup summary, count-only label) plus its grouped children
 * (idleGroupId reference, hidden carries the group's expansion), and the
 * parent card's rollup copy. */
function idleGroupCards(children: ReturnType<typeof makeChild>[], groupHidden: boolean) {
  return [
    makeCard("root", {
      children,
      descendantSummary: "1 subagent needs input · 1 with new activity · 1 with a reported error",
    }),
  ];
}

function idleGroupFixture(groupHidden: boolean, groupedChildIds: readonly string[] = ["g1", "g2"]) {
  const groupRow = makeChild("ig:root", {
    title: "Inactive subagents (2)",
    stateLabel: undefined,
    workStateTag: "idle",
    idleGroupId: "ig:root",
    idleGroup: { groupId: "ig:root", label: "Inactive subagents (2)", count: 2 },
  });
  const grouped = groupedChildIds.map((id) => makeChild(id, {
    stateLabel: id === "g2" ? "Idle · error" : "Idle · finished",
    workStateTag: "idle",
    errorTag: id === "g2",
    unread: id === "g1",
    hidden: groupHidden,
    idleGroupId: "ig:root",
  }));
  return idleGroupCards([groupRow, ...grouped], groupHidden);
}

for (const width of WIDTHS) {
  test(`idle group width ${width}: disclosure row renders with chevron and count-only label, unclipped, parent rollup visible`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 400 } });
    const r = await openOverviewRenderer(ctx);
    try {
      await r.snapshot(browserSnapshot(1, idleGroupFixture(true)));
      const groupRow = r.page.locator(".child-row[data-child-id='ig:root']");
      await expect(groupRow).toBeVisible();
      // Chevron (the group row's own disclosure button) + count-only label —
      // no aggregates on the row itself (they ride the parent card).
      await expect(groupRow.locator(".child-row-disclosure")).toBeVisible();
      const title = groupRow.locator(".child-title");
      await expect(title).toHaveText("Inactive subagents (2)");
      // The count-only label is the row's only label and stays unclipped.
      await expect(groupRow.locator(".child-state")).toHaveCount(0);
      expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        "count-only label not clipped at this width").toBe(true);
      const titleBox = await title.boundingBox();
      const rowBox = await groupRow.boundingBox();
      expect(titleBox).not.toBeNull();
      expect(rowBox).not.toBeNull();
      expect(titleBox!.x, "label not clipped at the left").toBeGreaterThanOrEqual(rowBox!.x - 0.5);
      expect(titleBox!.x + titleBox!.width, "label stays inside the row")
        .toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 0.5);
      // Collapsed state: the grouped rows are hidden, the group row is not.
      await expect(r.page.locator(".child-row[data-child-id='g1']")).toBeHidden();
      await expect(r.page.locator(".child-row[data-child-id='g2']")).toBeHidden();
      // The rollup copy rides the PARENT card (never the group row).
      await expect(r.page.locator(".card[data-chat-id='root'] .card-descendant"))
        .toHaveText("1 subagent needs input · 1 with new activity · 1 with a reported error");
      // The group row itself carries no aggregates and a single label.
      await expect(groupRow.locator(".child-row-main")).toHaveText("Inactive subagents (2)");
      await noHorizontalOverflow(r.page);
      expect(r.pageErrors()).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}

test("idle group header aligns its chevron with the row content edge and keeps the sibling row height (AC-06)", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    const groupRow = makeChild("ig:root", {
      title: "Inactive subagents (2)",
      stateLabel: undefined,
      workStateTag: "idle",
      idleGroupId: "ig:root",
      idleGroup: { groupId: "ig:root", label: "Inactive subagents (2)", count: 2 },
    });
    await r.snapshot(browserSnapshot(1, [makeCard("root", { children: [
      makeChild("sibling", { title: "Working child", unread: true }),
      groupRow,
      makeChild("g1", {
        title: "Idle child", stateLabel: "Idle · finished", workStateTag: "idle",
        unread: true, idleGroupId: "ig:root",
      }),
    ] })]));
    const groupTitle = await r.page.locator(".child-row[data-child-id='ig:root'] .child-title").boundingBox();
    const groupBox = await r.page.locator(".child-row[data-child-id='ig:root']").boundingBox();
    const siblingBox = await r.page.locator(".child-row[data-child-id='sibling']").boundingBox();
    const groupContent = await r.page.locator(".child-row[data-child-id='ig:root']")
      .evaluate((el) => el.getBoundingClientRect().x + Number.parseFloat(getComputedStyle(el).paddingLeft));
    const chevron = await r.page.locator(".child-row[data-child-id='ig:root'] .child-row-disclosure").boundingBox();
    expect(groupTitle).not.toBeNull();
    expect(groupBox).not.toBeNull();
    expect(siblingBox).not.toBeNull();
    expect(chevron).not.toBeNull();
    expect(Math.abs(chevron!.x - groupContent), "the chevron starts on the row content edge")
      .toBeLessThanOrEqual(0.5);
    expect(chevron!.width, "the chevron uses the Agents pane's 16px box").toBe(16);
    expect(Math.abs(groupTitle!.x - (groupContent + chevron!.width + 4)),
      "the label follows the chevron by the pane's 4px gap").toBeLessThanOrEqual(0.5);
    expect(groupBox!.height, "header keeps the sibling row height").toBe(siblingBox!.height);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("idle group keyboard parity (AC-06): Tab/arrows reach the group row, Enter/Space post toggle-idle-group, grouped rows reveal with retained outcome labels", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    await r.snapshot(browserSnapshot(1, idleGroupFixture(true)));
    const cardMain = r.page.locator(".card[data-chat-id='root'] .card-main");
    const cardDisclosure = r.page.locator(".card[data-chat-id='root'] .card-disclosure");
    const groupMain = r.page.locator(".child-row[data-child-id='ig:root'] .child-row-main");
    const chevron = r.page.locator(".child-row[data-child-id='ig:root'] .child-row-disclosure");

    // Tab reaches the roving card button; arrows walk to the group row
    // (the collapsed group's rows are hidden — the chain is card → card
    // disclosure → group row → end).
    await r.page.keyboard.press("Tab");
    await expect(cardMain).toBeFocused();
    await r.page.keyboard.press("ArrowDown");
    await expect(cardDisclosure).toBeFocused();
    await r.page.keyboard.press("ArrowDown");
    await expect(groupMain).toBeFocused();

    // Enter on the group row posts toggle-idle-group with the group id.
    await r.page.keyboard.press("Enter");
    expect((await userIntents(r)).some((m) =>
      m.command === "overview/toggle-idle-group" && m.chatId === "root" && m.childId === "ig:root")).toBe(true);
    // The host round-trips an expanded snapshot — the grouped rows render
    // with their retained outcome labels visible.
    await r.snapshot(browserSnapshot(2, idleGroupFixture(false)));
    await expect(r.page.locator(".child-row[data-child-id='g1'] .child-state")).toHaveText("Idle · finished");
    await expect(r.page.locator(".child-row[data-child-id='g2'] .child-state")).toHaveText("Idle · error");
    await expect(r.page.locator(".child-row[data-child-id='g1']")).toBeVisible();
    await expect(r.page.locator(".child-row[data-child-id='g2']")).toBeVisible();

    // Space on the group row (still focused) posts the toggle again.
    await groupMain.focus();
    await r.page.keyboard.press(" ");
    expect((await userIntents(r)).filter((m) => m.command === "overview/toggle-idle-group").length).toBeGreaterThanOrEqual(2);
    await r.snapshot(browserSnapshot(3, idleGroupFixture(true)));
    await expect(r.page.locator(".child-row[data-child-id='g1']")).toBeHidden();

    // The chevron is in the roving chain too — Enter on it toggles as well.
    await chevron.focus();
    await r.page.keyboard.press("Enter");
    expect((await userIntents(r)).filter((m) => m.command === "overview/toggle-idle-group").length).toBeGreaterThanOrEqual(3);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("idle group aria exposure (AC-06): aria-expanded flips through the snapshot in both states; aria-label is the host label", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    await r.snapshot(browserSnapshot(1, idleGroupFixture(true)));
    const chevron = r.page.locator(".child-row[data-child-id='ig:root'] .child-row-disclosure");
    await expect(chevron).toHaveAttribute("aria-expanded", "false");
    await expect(chevron).toHaveAttribute("aria-label", "Inactive subagents (2)");
    // Expanded round-trip flips both states' exposed facts.
    await r.snapshot(browserSnapshot(2, idleGroupFixture(false)));
    await expect(chevron).toHaveAttribute("aria-expanded", "true");
    await expect(chevron).toHaveAttribute("aria-label", "Inactive subagents (2)");
    await r.snapshot(browserSnapshot(3, idleGroupFixture(true)));
    await expect(chevron).toHaveAttribute("aria-expanded", "false");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("selection survives regroup (AC-06): a selected grouped child stays selected and revealed through the group", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    // The child is selected AND grouped; the host's forced reveal keeps its
    // row (and the group row) not-hidden despite the group being collapsed
    // by record — selection reads through, the group hosts the row.
    await r.snapshot(browserSnapshot(1, idleGroupFixture(false), {
      selection: { t: "child", chatId: "root", childId: "g1" },
    }));
    const groupRow = r.page.locator(".child-row[data-child-id='ig:root']");
    const selected = r.page.locator(".child-row[data-child-id='g1']");
    await expect(selected).toBeVisible();
    await expect(groupRow).toBeVisible();
    // The row keeps its identity and retained outcome label through the
    // selected-grouped snapshot (no renderer-side selected class — the
    // selection is the snapshot's, rendered content is unchanged).
    await expect(selected.locator(".child-state")).toHaveText("Idle · finished");

    // A regroup snapshot (idle→running on the selected child): the row
    // leaves the group shape, drops its group reference, and stays
    // selected and revealed in the main partition.
    const regrouped = [
      makeChild("ig:root", {
        title: "Inactive subagents (1)",
        stateLabel: undefined,
        workStateTag: "idle",
        idleGroupId: "ig:root",
        idleGroup: { groupId: "ig:root", label: "Inactive subagents (1)", count: 1 },
      }),
      makeChild("g1", { stateLabel: "Running", workStateTag: "running" }),
      makeChild("g2", {
        stateLabel: "Idle · error", workStateTag: "idle", errorTag: true, hidden: true,
        idleGroupId: "ig:root",
      }),
    ];
    await r.snapshot(browserSnapshot(2, idleGroupCards(regrouped, false), {
      selection: { t: "child", chatId: "root", childId: "g1" },
    }));
    await expect(selected).toBeVisible();
    await expect(selected.locator(".child-state")).toHaveText("Running");
    await expect(selected.locator(".child-row-disclosure")).toHaveCount(0);
    await expect(r.page.locator(".child-row[data-child-id='ig:root'] .child-title")).toHaveText("Inactive subagents (1)");
    await expect(r.page.locator(".child-row[data-child-id='g2']")).toBeHidden();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

// --- 23-07 (RCVY-06/RCVY-02): historical rows in the real renderer —
// muted styling with no live controls, and Phase-22 idle groups keeping a
// historical-outcome branch's retained label after invalidation (A2). ---

test("historical child row (RCVY-06): muted styling, no live controls (no browser cancel) beside a live sibling", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    await r.snapshot(browserSnapshot(1, [
      makeCard("root", {
        children: [
          makeChild("live", { title: "Live worker", cancelPermitted: true }),
          makeChild("gone", {
            title: "Retired worker",
            stateLabel: "Idle · finished",
            workStateTag: "idle",
            historical: true,
          }),
        ],
      }),
    ]));
    const live = r.page.locator(".child-row[data-child-id='live']");
    const gone = r.page.locator(".child-row[data-child-id='gone']");
    await expect(gone).toBeVisible();
    // Muted: the historical row dims against the live sibling (same base style).
    const liveOpacity = await live.evaluate((el) => getComputedStyle(el).opacity);
    const goneOpacity = await gone.evaluate((el) => getComputedStyle(el).opacity);
    expect(Number(goneOpacity)).toBeLessThan(Number(liveOpacity));
    // No live controls: 56-17 suppresses the row cancel for every browser row,
    // including the grant-carrying live sibling.
    await expect(live.locator(".child-cancel")).toHaveCount(0);
    await expect(gone.locator(".child-cancel")).toHaveCount(0);
    await expect(gone.locator(".child-state")).toHaveText("Idle · finished");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("idle group after invalidation (A2 browser pin): the group keeps the historical-outcome branch with its retained outcome label", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openOverviewRenderer(ctx);
  try {
    // The post-invalidation wire shape: the group row plus its grouped
    // children, now historical, retaining their stored outcome labels.
    const invalidated = [
      makeChild("ig:root", {
        title: "Inactive subagents (2)",
        stateLabel: undefined,
        workStateTag: "idle",
        idleGroupId: "ig:root",
        idleGroup: { groupId: "ig:root", label: "Inactive subagents (2)", count: 2 },
      }),
      makeChild("g1", {
        stateLabel: "Idle · finished", workStateTag: "idle", hidden: true,
        idleGroupId: "ig:root", historical: true,
      }),
      makeChild("g2", {
        stateLabel: "Idle · error", workStateTag: "idle", errorTag: true, hidden: true,
        idleGroupId: "ig:root", historical: true,
      }),
    ];
    await r.snapshot(browserSnapshot(1, [makeCard("root", { children: invalidated })]));
    const groupRow = r.page.locator(".child-row[data-child-id='ig:root']");
    await expect(groupRow).toBeVisible();
    await expect(groupRow.locator(".child-title")).toHaveText("Inactive subagents (2)");
    // The group did not dissolve: expanding reveals both historical
    // branches with their RETAINED outcome labels, rendered muted.
    await groupRow.locator(".child-row-main").focus();
    await r.page.keyboard.press("Enter"); // posts toggle-idle-group
    await r.snapshot(browserSnapshot(2, [makeCard("root", {
      children: invalidated.map((c) => c.idleGroup !== undefined ? c : { ...c, hidden: false }),
    })]));
    const g1 = r.page.locator(".child-row[data-child-id='g1']");
    const g2 = r.page.locator(".child-row[data-child-id='g2']");
    await expect(g1).toBeVisible();
    await expect(g2).toBeVisible();
    await expect(g1.locator(".child-state")).toHaveText("Idle · finished");
    await expect(g2.locator(".child-state")).toHaveText("Idle · error");
    expect(Number(await g1.evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(1);
    // No live controls on the invalidated branches.
    await expect(g1.locator(".child-cancel")).toHaveCount(0);
    await expect(g2.locator(".child-cancel")).toHaveCount(0);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
