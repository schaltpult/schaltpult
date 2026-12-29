// 06.3-10 (AO-15, §16.2 browser group): the overview surface in a real
// Chromium page — width ladder (240/320/480 + a wide secondary-sidebar rung),
// 50-card scroll independence with resize retention, 200% font zoom reflow,
// and the §14.3 keyboard model against real rendered cards.
import { expect, testWithOptions } from "./support/fixtures.js";
import {
  makeBrowserSnapshot,
  makeCard,
  makeChild,
  makeIdleGroupCards,
  makeIdleGroupFixture,
  makeIdleGroupRow,
  makeIdleGroupedChild,
} from "./support/overviewHarness.js";
import { reachable } from "./support/reachable.js";
import { expectNoHorizontalOverflow, visibleIntents } from "./support/rendererAssertions.js";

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

for (const width of [240, 700] as const) {
  testWithOptions(`width ${width}: cards render, state label and More action reachable, no horizontal overflow`, { viewport: { width, height: 400 } }, async ({ overview: r }) => {
    await r.snapshot(makeBrowserSnapshot(1, [
      makeCard("a", { title: "A conversation with a deliberately long title that must wrap or clamp instead of forcing the page wider" }),
      makeCard("b", { primary: "needs-input", unread: true, draft: true }),
    ], { selection: { t: "conversation", chatId: "b" }, counts: { open: 2, needsInput: 1 } }));
    await expect(r.page.locator("[data-role='overview-counts-text']")).toHaveText("2 open · 1 needs input");
    await expect(r.page.locator("[data-role='running-card']").first().locator("[data-role='card-state']")).toHaveText("Working");
    await reachable(r.page, r.page.locator("[data-role='card-state']").first());
    await reachable(r.page, r.page.locator("[data-role='card-menu']").first());
    await expect(r.page.locator("[data-role='running-card'][data-chat-id='b']")).toHaveAttribute("data-selected", "true");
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
    await expectNoHorizontalOverflow(r.page);
    expect(r.pageErrors()).toEqual([]);
  
  });
}

testWithOptions("50 cards: full membership, independent list scroll, actions on the 50th card, resize retains selection and draft markers", { viewport: { width: 320, height: 400 } }, async ({ overview: r }) => {
  const cards = Array.from({ length: 50 }, (_, i) => makeCard(`c${i}`, { draft: i === 7 }));
  await r.snapshot(makeBrowserSnapshot(1, cards, { selection: { t: "conversation", chatId: "c7" } }));
  await expect(r.page.locator("[data-role='overview-counts-text']")).toHaveText("50 open");
  expect(await r.page.locator("[data-role='running-card']").count()).toBe(50);
  // Membership: every chatId rendered exactly once.
  const ids = await r.page.locator("[data-role='running-card']").evaluateAll((els) =>
    els.map((el) => (el as HTMLElement).dataset.chatId));
  expect(new Set(ids).size).toBe(50);

  // Independent vertical scroll: the list scrolls, the page does not.
  const listScrolls = await r.page.locator("[data-role='overview-list']").evaluate((el) => el.scrollHeight > el.clientHeight);
  expect(listScrolls, "list scrolls independently").toBe(true);
  // The window itself never scrolls (scrollHeight still reports the clipped
  // region, so probe the real scroll capability instead).
  const scrollList = r.page.locator("[data-role='overview-list']");
  const listBox = (await scrollList.boundingBox())!;
  await r.page.mouse.move(listBox.x + listBox.width / 2, listBox.y + listBox.height / 2);
  await r.page.mouse.wheel(0, 300); // a user wheel gesture — the only honest probe
  // The wheel landed on the list (it scrolled); the window stayed put.
  await expect.poll(() => scrollList.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const windowScrolls = await r.page.evaluate(() => window.scrollY !== 0);
  expect(windowScrolls, "no page-level vertical scroll — the list owns it").toBe(false);
  await expectNoHorizontalOverflow(r.page);

  // The 50th card keeps its actions and they are reachable by deliberate scroll.
  const last = r.page.locator("[data-role='running-card'][data-chat-id='c49']");
  await reachable(r.page, last.locator("[data-role='card-state']"));
  await reachable(r.page, last.locator("[data-role='card-menu']"));
  await expect(last.locator("[data-role='card-draft']")).toHaveText("");

  // Resizing the pane resets neither selection nor the draft badge (§5.4/§14.1).
  await r.page.setViewportSize({ width: 240, height: 240 });
  await expect(r.page.locator("[data-role='running-card'][data-chat-id='c7']")).toHaveAttribute("data-selected", "true");
  await expect(r.page.locator("[data-role='running-card'][data-chat-id='c7'] [data-role='card-draft']")).toHaveText("Draft");
  await r.page.setViewportSize({ width: 700, height: 800 });
  await expect(r.page.locator("[data-role='running-card'][data-chat-id='c7']")).toHaveAttribute("data-selected", "true");
  await expect(r.page.locator("[data-role='running-card'][data-chat-id='c7'] [data-role='card-draft']")).toHaveText("Draft");
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("200% font zoom: cards reflow, state/actions/counts stay reachable, no horizontal overflow", { viewport: { width: 320, height: 400 } }, async ({ overview: r }) => {
  await r.snapshot(makeBrowserSnapshot(1, [
    makeCard("a", { title: "Long title " + "x".repeat(120) }),
    makeCard("b", { primary: "crashed" }),
    makeCard("c", { primary: "needs-input", unread: true }),
  ]));
  await r.page.addStyleTag({ content: "html{font-size:26px}" }); // ~200% of 13px; user zoom, not DPR
  await reachable(r.page, r.page.locator("[data-role='overview-counts']"));
  await reachable(r.page, r.page.locator("[data-role='card-state']").first());
  await reachable(r.page, r.page.locator("[data-role='card-menu']").last());
  await expectNoHorizontalOverflow(r.page);
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("keyboard model (§14.3): roving Arrow/Home/End, Enter/Space activation, F2 rename, menu focus restoration", { viewport: { width: 480, height: 400 } }, async ({ overview: r }) => {
  await r.snapshot(makeBrowserSnapshot(1, [makeCard("a"), makeCard("b"), makeCard("c")]));
  const first = r.page.locator("[data-role='running-card'][data-chat-id='a'] [data-role='card-main']");
  const second = r.page.locator("[data-role='running-card'][data-chat-id='b'] [data-role='card-main']");
  const last = r.page.locator("[data-role='running-card'][data-chat-id='c'] [data-role='card-main']");

  // Roving focus: exactly one activation button owns tabindex 0.
  await first.focus();
  expect(await r.page.locator("[data-role='card-main'][tabindex='0']").count()).toBe(1);

  await r.page.keyboard.press("ArrowDown");
  await expect(second).toBeFocused();
  await r.page.keyboard.press("End");
  await expect(last).toBeFocused();
  await r.page.keyboard.press("Home");
  await expect(first).toBeFocused();

  // Enter activates the focused card (intent carries the chatId).
  await r.page.keyboard.press("Enter");
  expect((await visibleIntents(r)).some((m) => m.command === "overview/activate" && m.chatId === "a")).toBe(true);

  // F2 opens the rename input focused; Escape dismisses and restores focus.
  await r.page.keyboard.press("F2");
  const input = r.page.locator("[data-role='running-card'][data-chat-id='a'] .card-rename");
  await expect(input).toBeFocused();
  await r.page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(first).toBeFocused();

  // Space on a card activates it too.
  await r.page.keyboard.press(" ");
  expect((await visibleIntents(r)).filter((m) => m.command === "overview/activate").length).toBeGreaterThanOrEqual(2);

  // Menu: Escape closes and restores focus to the opener (§14.3).
  const menuButton = r.page.locator("[data-role='running-card'][data-chat-id='b'] [data-role='card-menu']");
  await menuButton.click();
  const popup = r.page.locator("[data-role='card-menu-popup']");
  await expect(popup).toBeVisible();
  await r.page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect(menuButton).toBeFocused();
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("card-menu keyboard model (6A): menu/menuitem roles, Arrow/Home/End roving, Escape restore, click isolation", { viewport: { width: 480, height: 400 } }, async ({ overview: r }) => {
  await r.snapshot(makeBrowserSnapshot(1, [makeCard("a", { permittedActions: ["rename", "cancel-turn"] })]));
  const menuButton = r.page.locator("[data-role='running-card'][data-chat-id='a'] [data-role='card-menu']");
  const popup = r.page.locator("[data-role='card-menu-popup']");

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
  const sent = await visibleIntents(r);
  expect(sent.filter((m) => m.command === "overview/cancel-turn")).toEqual([{ command: "overview/cancel-turn", chatId: "a" }]);
  expect(sent.filter((m) => m.command === "overview/activate")).toEqual([]);
  await expect(menuButton).toBeFocused();
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("Tab reaches the roving card button and each More control in sequence (§14.3)", { viewport: { width: 480, height: 400 } }, async ({ overview: r }) => {
  await r.snapshot(makeBrowserSnapshot(1, [makeCard("a"), makeCard("b")]));
  await r.page.keyboard.press("Tab"); // first roving card button
  await expect(r.page.locator("[data-role='running-card'][data-chat-id='a'] [data-role='card-main']")).toBeFocused();
  await r.page.keyboard.press("Tab"); // its More control
  await expect(r.page.locator("[data-role='running-card'][data-chat-id='a'] [data-role='card-menu']")).toBeFocused();
  await r.page.keyboard.press("Tab"); // next card's More control (roving: not its main button)
  await expect(r.page.locator("[data-role='running-card'][data-chat-id='b'] [data-role='card-menu']")).toBeFocused();
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("width 240: status row wraps within .card-status; empty detail/health reserve no height (AO-08 12)", { viewport: { width: 240, height: 400 } }, async ({ overview: r }) => {
  const longDetail = "Detail text ".repeat(12);
  await r.snapshot(makeBrowserSnapshot(1, [
    makeCard("full", { unread: true, draft: true, detail: longDetail }),
    makeCard("bare"),
  ]));
  const card = r.page.locator("[data-role='running-card'][data-chat-id='full']");
  const row = card.locator("[data-role='card-status']");
  await expect(card.locator("[data-role='unread-dot']")).toBeVisible();
  await expect(card.locator("[data-role='card-draft']")).toBeVisible();
  // The badge wraps within the status row — never below it, never its own card-main row.
  const boxes = await row.locator("[data-role='card-state'], [data-role='card-draft']").evaluateAll(
    (els) => els.map((el) => (el as HTMLElement).getBoundingClientRect().toJSON()));
  const rowBox = await row.boundingBox();
  const [stateBox, badgeBox] = boxes;
  expect(badgeBox.y).toBeGreaterThanOrEqual(stateBox.y - 0.5);
  expect(badgeBox.y + badgeBox.height).toBeLessThanOrEqual(rowBox!.y + rowBox!.height + 0.5);
  // Two visual lines at most: dot/state line and the badge line.
  expect(badgeBox.y - stateBox.y).toBeLessThanOrEqual(stateBox.height + 1);
  // Empty detail/health collapse to zero height; the bare card is shorter.
  const bare = r.page.locator("[data-role='running-card'][data-chat-id='bare']");
  await expect(bare.locator("[data-role='card-detail']")).toBeHidden();
  await expect(bare.locator("[data-role='card-health']")).toBeHidden();
  expect(await bare.locator("[data-role='card-detail']").boundingBox()).toBeNull();
  expect(await bare.locator("[data-role='card-health']").boundingBox()).toBeNull();
  const fullBox = await card.boundingBox();
  const bareBox = await bare.boundingBox();
  expect(fullBox!.height, "detail text drives card height").toBeGreaterThan(bareBox!.height + 8);
  await expectNoHorizontalOverflow(r.page);
  expect(r.pageErrors()).toEqual([]);

});

// --- 21-06 (INSP-05): nested rows at narrow widths and the keyboard walk
// through the roving chain. ---

testWithOptions("nested rows width 240: child rows render, no horizontal overflow, no browser cancel, indent caps at 48px", { viewport: { width: 240, height: 400 } }, async ({ overview: r }) => {
  await r.snapshot(makeBrowserSnapshot(1, nestedCards(), { counts: { open: 2, needsInput: 1, subagents: 3 } }));
  await expect(r.page.locator("[data-role='child-row']")).toHaveCount(3);
  // Rows render INSIDE the owning card's bordered box, not as loose list siblings.
  const card = r.page.locator("[data-role='running-card'][data-chat-id='root']");
  await expect(card.locator("[data-role='child-row']")).toHaveCount(3);
  const cardBox = await card.boundingBox();
  for (const cid of ["a1", "a1b", "a1b3"]) {
    const rowBox = await card.locator(`[data-role='child-row'][data-child-id='${cid}']`).boundingBox();
    expect(rowBox).not.toBeNull();
    expect(rowBox!.x, `row ${cid} starts within the card`).toBeGreaterThanOrEqual(cardBox!.x);
    expect(rowBox!.x + rowBox!.width, `row ${cid} ends within the card`)
      .toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1);
  }
  await expectNoHorizontalOverflow(r.page);
  // E1: the depth-3 indent caps at 48px (indent-N classes stop at 3).
  const box = await r.page.locator("[data-role='child-row'][data-child-id='a1b3']").boundingBox();
  expect(box).not.toBeNull();
  const pad = await r.page.locator("[data-role='child-row'][data-child-id='a1b3']")
    .evaluate((el) => parseInt(getComputedStyle(el).paddingLeft, 10));
  expect(pad, "indent caps at 48px").toBeLessThanOrEqual(48);
  // 56-17: a cancel-capable row carries no row-level cancel in the browser.
  await expect(r.page.locator("[data-role='child-row'][data-child-id='a1'] [data-role='child-cancel']")).toHaveCount(0);
  await expect(r.page.locator("[data-role='child-row'][data-child-id='a1'] [data-role='child-cancel-confirm']")).toHaveCount(0);
  // Titles ellipsize: the row's client width stays within the viewport.
  const rowBox = await r.page.locator("[data-role='child-row'][data-child-id='a1'] [data-role='child-row-main']").boundingBox();
  expect(rowBox!.x).toBeGreaterThanOrEqual(0);
  expect(rowBox!.x + rowBox!.width).toBeLessThanOrEqual(240 + 1);
  expect(r.pageErrors()).toEqual([]);

});

testWithOptions("nested keyboard walk (§14.3 + INSP-05): arrows traverse card → disclosure → child rows → next card; Enter/Space toggle + select", { viewport: { width: 480, height: 400 } }, async ({ overview: r }) => {
  await r.snapshot(makeBrowserSnapshot(1, nestedCards()));
  const cardMain = r.page.locator("[data-role='running-card'][data-chat-id='root'] [data-role='card-main']");
  const disclosure = r.page.locator("[data-role='running-card'][data-chat-id='root'] [data-role='card-disclosure']");
  const child1 = r.page.locator("[data-role='child-row'][data-child-id='a1'] [data-role='child-row-main']");
  const child2 = r.page.locator("[data-role='child-row'][data-child-id='a1b'] [data-role='child-row-main']");
  const nextCard = r.page.locator("[data-role='running-card'][data-chat-id='b'] [data-role='card-main']");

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
  expect((await visibleIntents(r)).some((m) => m.command === "overview/toggle-expand" && m.chatId === "root" && m.childId === "a1")).toBe(true);
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  const collapsed = nestedCards();
  collapsed[0].children = collapsed[0].children!.map((c) => ({ ...c, hidden: true }));
  await r.snapshot(makeBrowserSnapshot(2, collapsed));
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  for (const cid of ["a1", "a1b", "a1b3"]) {
    await expect(r.page.locator(`[data-role='child-row'][data-child-id='${cid}']`)).toBeHidden();
  }
  // Re-expand: Space on the disclosure posts toggle-expand again.
  await disclosure.focus();
  await r.page.keyboard.press(" ");
  expect((await visibleIntents(r)).filter((m) => m.command === "overview/toggle-expand").length).toBeGreaterThanOrEqual(2);
  await r.snapshot(makeBrowserSnapshot(3, nestedCards()));
  await expect(child1).toBeVisible();

  // Enter on a child row posts select-child; the host round-trips a
  // child-selection snapshot (the row keeps identity, no selected class
  // renderer-side — selection follows the snapshot).
  await child1.focus();
  await r.page.keyboard.press("Enter");
  expect((await visibleIntents(r)).some((m) => m.command === "overview/select-child" && m.chatId === "root" && m.childId === "a1")).toBe(true);
  await expect(child1).toBeFocused();
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("card selection is neutral, the needs-input edge is the warning colour, and the state dot is plain", { viewport: { width: 480, height: 400 } }, async ({ overview: r }) => {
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
  await r.snapshot(makeBrowserSnapshot(1, cards, { selection: { t: "conversation", chatId: "selected" } }));

  const selected = await r.page.locator("[data-role='running-card'][data-chat-id='selected']").evaluate((el) => {
    const cs = getComputedStyle(el);
    return { background: cs.backgroundColor, border: cs.borderTopColor, boxShadow: cs.boxShadow };
  });
  expect(selected.background, "selected background is the inactive selection token").toBe("rgb(18, 52, 86)");
  expect(selected.background).not.toBe("rgb(255, 170, 0)");
  expect(selected.border).not.toBe("rgb(255, 170, 0)");
  expect(selected.boxShadow).toContain("2px");
  expect(selected.boxShadow).toContain("rgb(0, 255, 0)");
  expect(selected.boxShadow).not.toContain("rgb(255, 170, 0)");

  const attention = await r.page.locator("[data-role='running-card'][data-chat-id='attention']").evaluate((el) => {
    const cs = getComputedStyle(el);
    const state = el.querySelector("[data-role='card-state']") as HTMLElement;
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
  await r.snapshot(makeBrowserSnapshot(2, cards, { selection: { t: "conversation", chatId: "attention" } }));
  const selectedAttention = await r.page.locator("[data-role='running-card'][data-chat-id='attention']").evaluate((el) => {
    const cs = getComputedStyle(el);
    return { background: cs.backgroundColor, boxShadow: cs.boxShadow };
  });
  expect(selectedAttention.background).toBe("rgb(18, 52, 86)");
  expect(selectedAttention.boxShadow).toContain("3px");
  expect(selectedAttention.boxShadow).toContain("rgb(255, 170, 0)");
  expect(r.pageErrors()).toEqual([]);
});

// --- 22-06 (IDLE-02, AC-06): the idle disclosure row in the real renderer —
// chevron, keyboard parity, and selection surviving a regroup. All facts
// ride the host snapshot (snapshot replay only). ---

testWithOptions("idle group width 240: disclosure row renders with chevron and count-only label, unclipped, parent rollup visible", { viewport: { width: 240, height: 400 } }, async ({ overview: r }) => {
  await r.snapshot(makeBrowserSnapshot(1, makeIdleGroupFixture(true)));
  const groupRow = r.page.locator("[data-role='child-row'][data-child-id='ig:root']");
  await expect(groupRow).toBeVisible();
  // Chevron (the group row's own disclosure button) + count-only label —
  // no aggregates on the row itself (they ride the parent card).
  await expect(groupRow.locator("[data-role='child-row-disclosure']")).toBeVisible();
  const title = groupRow.locator("[data-role='child-title']");
  await expect(title).toHaveText("Inactive subagents (2)");
  // The count-only label is the row's only label and stays unclipped.
  await expect(groupRow.locator("[data-role='child-state']")).toHaveCount(0);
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
  await expect(r.page.locator("[data-role='child-row'][data-child-id='g1']")).toBeHidden();
  await expect(r.page.locator("[data-role='child-row'][data-child-id='g2']")).toBeHidden();
  // The rollup copy rides the PARENT card (never the group row).
  await expect(r.page.locator("[data-role='running-card'][data-chat-id='root'] [data-role='card-descendant']"))
    .toHaveText("1 subagent needs input · 1 with new activity · 1 with a reported error");
  // The group row itself carries no aggregates and a single label.
  await expect(groupRow.locator("[data-role='child-row-main']")).toHaveText("Inactive subagents (2)");
  await expectNoHorizontalOverflow(r.page);
  expect(r.pageErrors()).toEqual([]);

});

testWithOptions("idle group header aligns its chevron with the row content edge and keeps the sibling row height (AC-06)", { viewport: { width: 480, height: 400 } }, async ({ overview: r }) => {
  const groupRow = makeIdleGroupRow();
  await r.snapshot(makeBrowserSnapshot(1, [makeCard("root", { children: [
    makeChild("sibling", { title: "Working child", unread: true }),
    groupRow,
    makeIdleGroupedChild("g1", { title: "Idle child", unread: true }),
  ] })]));
  const groupTitle = await r.page.locator("[data-role='child-row'][data-child-id='ig:root'] [data-role='child-title']").boundingBox();
  const groupBox = await r.page.locator("[data-role='child-row'][data-child-id='ig:root']").boundingBox();
  const siblingBox = await r.page.locator("[data-role='child-row'][data-child-id='sibling']").boundingBox();
  const groupContent = await r.page.locator("[data-role='child-row'][data-child-id='ig:root']")
    .evaluate((el) => el.getBoundingClientRect().x + Number.parseFloat(getComputedStyle(el).paddingLeft));
  const chevron = await r.page.locator("[data-role='child-row'][data-child-id='ig:root'] [data-role='child-row-disclosure']").boundingBox();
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
});

testWithOptions("idle group keyboard parity (AC-06): Tab/arrows reach the group row, Enter/Space post toggle-idle-group, grouped rows reveal with retained outcome labels", { viewport: { width: 480, height: 400 } }, async ({ overview: r }) => {
  await r.snapshot(makeBrowserSnapshot(1, makeIdleGroupFixture(true)));
  const cardMain = r.page.locator("[data-role='running-card'][data-chat-id='root'] [data-role='card-main']");
  const cardDisclosure = r.page.locator("[data-role='running-card'][data-chat-id='root'] [data-role='card-disclosure']");
  const groupMain = r.page.locator("[data-role='child-row'][data-child-id='ig:root'] [data-role='child-row-main']");
  const chevron = r.page.locator("[data-role='child-row'][data-child-id='ig:root'] [data-role='child-row-disclosure']");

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
  expect((await visibleIntents(r)).some((m) =>
    m.command === "overview/toggle-idle-group" && m.chatId === "root" && m.childId === "ig:root")).toBe(true);
  // The host round-trips an expanded snapshot — the grouped rows render
  // with their retained outcome labels visible.
  await r.snapshot(makeBrowserSnapshot(2, makeIdleGroupFixture(false)));
  await expect(r.page.locator("[data-role='child-row'][data-child-id='g1'] [data-role='child-state']")).toHaveText("Idle · finished");
  await expect(r.page.locator("[data-role='child-row'][data-child-id='g2'] [data-role='child-state']")).toHaveText("Idle · error");
  await expect(r.page.locator("[data-role='child-row'][data-child-id='g1']")).toBeVisible();
  await expect(r.page.locator("[data-role='child-row'][data-child-id='g2']")).toBeVisible();

  // Space on the group row (still focused) posts the toggle again.
  await groupMain.focus();
  await r.page.keyboard.press(" ");
  expect((await visibleIntents(r)).filter((m) => m.command === "overview/toggle-idle-group").length).toBeGreaterThanOrEqual(2);
  await r.snapshot(makeBrowserSnapshot(3, makeIdleGroupFixture(true)));
  await expect(r.page.locator("[data-role='child-row'][data-child-id='g1']")).toBeHidden();

  // The chevron is in the roving chain too — Enter on it toggles as well.
  await chevron.focus();
  await r.page.keyboard.press("Enter");
  expect((await visibleIntents(r)).filter((m) => m.command === "overview/toggle-idle-group").length).toBeGreaterThanOrEqual(3);
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("selection survives regroup (AC-06): a selected grouped child stays selected and revealed through the group", { viewport: { width: 480, height: 400 } }, async ({ overview: r }) => {
  // The child is selected AND grouped; the host's forced reveal keeps its
  // row (and the group row) not-hidden despite the group being collapsed
  // by record — selection reads through, the group hosts the row.
  await r.snapshot(makeBrowserSnapshot(1, makeIdleGroupFixture(false), {
    selection: { t: "child", chatId: "root", childId: "g1" },
  }));
  const groupRow = r.page.locator("[data-role='child-row'][data-child-id='ig:root']");
  const selected = r.page.locator("[data-role='child-row'][data-child-id='g1']");
  await expect(selected).toBeVisible();
  await expect(groupRow).toBeVisible();
  // The row keeps its identity and retained outcome label through the
  // selected-grouped snapshot (no renderer-side selected class — the
  // selection is the snapshot's, rendered content is unchanged).
  await expect(selected.locator("[data-role='child-state']")).toHaveText("Idle · finished");

  // A regroup snapshot (idle→running on the selected child): the row
  // leaves the group shape, drops its group reference, and stays
  // selected and revealed in the main partition.
  const regrouped = [
    makeIdleGroupRow("Inactive subagents (1)", 1),
    makeChild("g1", { stateLabel: "Running", workStateTag: "running" }),
    makeIdleGroupedChild("g2", { stateLabel: "Idle · error", errorTag: true, hidden: true }),
  ];
  await r.snapshot(makeBrowserSnapshot(2, makeIdleGroupCards(regrouped), {
    selection: { t: "child", chatId: "root", childId: "g1" },
  }));
  await expect(selected).toBeVisible();
  await expect(selected.locator("[data-role='child-state']")).toHaveText("Running");
  await expect(selected.locator("[data-role='child-row-disclosure']")).toHaveCount(0);
  await expect(r.page.locator("[data-role='child-row'][data-child-id='ig:root'] [data-role='child-title']")).toHaveText("Inactive subagents (1)");
  await expect(r.page.locator("[data-role='child-row'][data-child-id='g2']")).toBeHidden();
  expect(r.pageErrors()).toEqual([]);
});

// --- 23-07 (RCVY-02): Phase-22 idle groups keeping a historical-outcome
// branch's retained label after invalidation (A2). ---

testWithOptions("idle group after invalidation (A2 browser pin): the group keeps the historical-outcome branch with its retained outcome label", { viewport: { width: 480, height: 400 } }, async ({ overview: r }) => {
  // The post-invalidation wire shape: the group row plus its grouped
  // children, now historical, retaining their stored outcome labels.
  const invalidated = [
    makeIdleGroupRow(),
    makeIdleGroupedChild("g1", { hidden: true, historical: true }),
    makeIdleGroupedChild("g2", { stateLabel: "Idle · error", errorTag: true, hidden: true, historical: true }),
  ];
  await r.snapshot(makeBrowserSnapshot(1, [makeCard("root", { children: invalidated })]));
  const groupRow = r.page.locator("[data-role='child-row'][data-child-id='ig:root']");
  await expect(groupRow).toBeVisible();
  await expect(groupRow.locator("[data-role='child-title']")).toHaveText("Inactive subagents (2)");
  // The group did not dissolve: expanding reveals both historical
  // branches with their RETAINED outcome labels, rendered muted.
  await groupRow.locator("[data-role='child-row-main']").focus();
  await r.page.keyboard.press("Enter"); // posts toggle-idle-group
  await r.snapshot(makeBrowserSnapshot(2, [makeCard("root", {
    children: invalidated.map((c) => c.idleGroup !== undefined ? c : { ...c, hidden: false }),
  })]));
  const g1 = r.page.locator("[data-role='child-row'][data-child-id='g1']");
  const g2 = r.page.locator("[data-role='child-row'][data-child-id='g2']");
  await expect(g1).toBeVisible();
  await expect(g2).toBeVisible();
  await expect(g1.locator("[data-role='child-state']")).toHaveText("Idle · finished");
  await expect(g2.locator("[data-role='child-state']")).toHaveText("Idle · error");
  expect(Number(await g1.evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(1);
  // No live controls on the invalidated branches.
  await expect(g1.locator("[data-role='child-cancel']")).toHaveCount(0);
  await expect(g2.locator("[data-role='child-cancel']")).toHaveCount(0);
  expect(r.pageErrors()).toEqual([]);
});
