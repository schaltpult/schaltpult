// 13-05 Task 1 (AV-22, D13-17): the Agents view in a real Chromium page —
// always-visible tier-1 actions (AV-03), icon-only buttons (AV-04), row menu
// via ellipsis + contextmenu (AV-05), hover/focus tier-2 reveal (AV-06),
// load-more (AV-09), the D13-11 key map (AV-12/AV-13), the revision gate
// (AV-15), theme-variable colors (AV-18), and reduced motion (AV-20).
import { type Locator } from "@playwright/test";
import { expect, testWithOptions } from "./support/fixtures.js";
import { screenshotIfEnv } from "./support/screenshot.js";
import { deletionQuestions } from "../../src/presentation/sessionDeletionCopy.js";
import {
  makeAgentRow,
  makeSessionRow,
  makeSnapshot,
  type AgentsRenderer,
} from "./support/agentsHarness.js";

function agentRow(r: AgentsRenderer, name: string): Locator {
  return r.page.locator(`[data-role='agents-row'][data-row-id='${makeAgentRow(name).id}']`);
}

function sessionRow(r: AgentsRenderer, name: string, sessionId: string): Locator {
  return r.page.locator(`[data-role='agents-row'][data-row-id='${makeSessionRow(name, sessionId).id}']`);
}

async function intents(r: AgentsRenderer): Promise<Record<string, unknown>[]> {
  return (await r.sent()).filter((m) => m.command !== "agents/ready");
}

const TWO_AGENTS = [
  makeAgentRow("demo-agent", { expanded: true }),
  makeSessionRow("demo-agent", "s1"),
  makeSessionRow("demo-agent", "s2", { source: "live" }),
  makeAgentRow("other", { expanded: false }),
];

testWithOptions("AV-03: tier-1 Refresh / Choose-folder / ellipsis visible without hover and each posts its intent", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  await r.snapshot(makeSnapshot(1, TWO_AGENTS));
  const row = agentRow(r, "demo-agent");
  await expect(row).toBeVisible();
  // No hover, no focus: computed visibility of every tier-1 button is visible.
  for (const btn of await row.locator("[data-role='row-actions']").getByRole("button").all()) {
    const vis = await btn.evaluate((el) => getComputedStyle(el).visibility);
    expect(vis).toBe("visible");
  }
  await row.getByRole("button", { name: "Refresh Sessions" }).click();
  await row.getByRole("button", { name: "Choose History Folder…" }).click();
  const sent = await intents(r);
  expect(sent).toContainEqual({ command: "agents/refresh", agentName: "demo-agent" });
  expect(sent).toContainEqual({ command: "agents/choose-folder" });
  expect(r.pageErrors()).toEqual([]);
});

// 13-05 checkpoint regression: the `hidden` attribute must actually hide —
// [data-role='agents-row']/.row-icon author display rules otherwise beat the UA
// [hidden] default, leaving collapsed branches, the initial Loading… child,
// and a finished spinner permanently visible.
testWithOptions("regression: collapsing a rendered branch visually hides its rows (computed display)", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  await r.snapshot(makeSnapshot(1, TWO_AGENTS));
  const s1 = sessionRow(r, "demo-agent", "s1");
  await expect(s1).toBeVisible();
  await r.snapshot(makeSnapshot(2, [
    makeAgentRow("demo-agent", { expanded: false }),
    makeSessionRow("demo-agent", "s1"),
    makeSessionRow("demo-agent", "s2", { source: "live" }),
  ]));
  await expect(s1).toBeHidden();
  await expect(s1).toHaveCSS("display", "none");
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("regression: spinner hides once loading ends (computed display)", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  await r.snapshot(makeSnapshot(1, [
    makeAgentRow("demo-agent", { spinner: true, expanded: true }),
    makeSessionRow("demo-agent", "s1"),
  ]));
  const spinner = agentRow(r, "demo-agent").locator(".row-icon.spinner");
  await expect(spinner).toBeVisible();
  await r.snapshot(makeSnapshot(2, [
    makeAgentRow("demo-agent", { spinner: false, expanded: true }),
    makeSessionRow("demo-agent", "s1"),
  ]));
  await expect(spinner).toBeHidden();
  await expect(spinner).toHaveCSS("display", "none");
  expect(r.pageErrors()).toEqual([]);
});

// 13-UI-REVIEW Top-1 (human-check fix): the row menu anchors to its row —
// at the pointer for contextmenu, beside the ellipsis button otherwise — and
// never leaves the visible list area.
testWithOptions("row menu anchors to the row and stays inside the view (computed boxes)", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  await r.snapshot(makeSnapshot(1, TWO_AGENTS));
  const row = agentRow(r, "demo-agent");
  const list = r.page.locator("[data-role='agents-list']");
  const rowBox = await row.boundingBox();
  const listBox = await list.boundingBox();
  expect(rowBox && listBox).not.toBeNull();

  await row.locator(".row-menu-btn").click();
  const menu = r.page.locator("[data-role='row-menu-popup']");
  await expect(menu).toBeVisible();
  let box = (await menu.boundingBox())!;
  const boxRight = () => box.x + box.width;
  // Beside the ellipsis: within one menu-width of the row's right edge,
  // vertically adjacent to the row, and fully inside the list's width.
  expect(boxRight()).toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 8);
  expect(boxRight()).toBeGreaterThan(rowBox!.x + rowBox!.width - 200);
  expect(box.y).toBeGreaterThanOrEqual(rowBox!.y - box.height - 6);
  expect(box.y).toBeLessThanOrEqual(rowBox!.y + rowBox!.height + 6);
  expect(boxRight()).toBeLessThanOrEqual(listBox!.x + listBox!.width + 1);
  await r.page.keyboard.press("Escape");

  // Contextmenu opens at the pointer: popup starts at/left of the pointer
  // and never leaves the viewport (320px wide).
  const pointer = { x: rowBox!.x + 40, y: rowBox!.y + 12 };
  await row.click({ button: "right", position: { x: 40, y: 12 } });
  await expect(menu).toBeVisible();
  box = (await menu.boundingBox())!;
  expect(box.x).toBeLessThanOrEqual(pointer.x + 4);
  expect(box.x).toBeGreaterThan(pointer.x - 200);
  expect(boxRight()).toBeLessThanOrEqual(320);
  expect(box.y).toBeLessThanOrEqual(pointer.y + 4);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(r.pageErrors()).toEqual([]);
});

// 13-UI-REVIEW Top-2 (human-check fix): the Loading… hint leaf carries the
// rotating spinner glyph (UI-SPEC state table).
testWithOptions("hint leaf with hintGlyph=spinner renders the rotating spinner icon", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  await r.snapshot(makeSnapshot(1, [
    makeAgentRow("demo-agent", { expanded: true }),
    { id: "agent:demo-agent:loading", type: "hint", level: 2, label: "Loading…", hintGlyph: "spinner", agentName: "demo-agent" },
  ]));
  const icon = r.page.locator(".agents-hint .row-icon.spinner");
  await expect(icon).toBeVisible();
  expect(await icon.evaluate((el) => getComputedStyle(el.querySelector("svg")!).animationName)).toBe("agents-spin");
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("AV-06: tier-2 Copy/Forget hidden until hover or focus; Forget absent on live rows", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  await r.snapshot(makeSnapshot(1, TWO_AGENTS));
  const local = sessionRow(r, "demo-agent", "s1");
  const live = sessionRow(r, "demo-agent", "s2");
  await expect(local).toBeVisible();
  await expect(live).toBeVisible();

  // Hidden with no hover/focus and takes no layout width; no trailing row
  // padding, so the content reaches the list's right edge.
  const hidden = await local.evaluate((row) => {
    const actions = row.querySelector("[data-role='row-actions']")!;
    const label = row.querySelector("[data-role='row-label']")!;
    const list = row.closest("[data-role='agents-list']") as HTMLElement;
    const listRect = list.getBoundingClientRect();
    const body = getComputedStyle(document.body);
    const doc = document.documentElement;
    return {
      display: getComputedStyle(actions).display,
      width: actions.getBoundingClientRect().width,
      paddingRight: getComputedStyle(row).paddingRight,
      labelRightGap: listRect.x + list.clientWidth - label.getBoundingClientRect().right,
      bodyMargin: body.margin,
      bodyPadding: body.padding,
      listRight: listRect.right,
      viewportRight: doc.clientWidth,
      pageOverflowX: doc.scrollWidth - doc.clientWidth,
    };
  });
  expect(hidden.display).toBe("none");
  expect(hidden.width).toBe(0);
  expect(hidden.paddingRight).toBe("0px");
  expect(hidden.labelRightGap).toBeLessThanOrEqual(1);
  // No host body gutter: the list reaches the viewport edge and the
  // document never becomes the horizontal scroller.
  expect(hidden.bodyMargin).toBe("0px");
  expect(hidden.bodyPadding).toBe("0px");
  expect(Math.abs(hidden.listRight - hidden.viewportRight)).toBeLessThanOrEqual(1);
  expect(hidden.pageOverflowX).toBeLessThanOrEqual(1);
  // Reveal on hover.
  await local.hover();
  // The rule specifies inline-flex; as a flex item Chromium blockifies it to flex.
  expect(await local.locator("[data-role='row-actions']").evaluate((el) => getComputedStyle(el).display)).toBe("flex");

  // Reveal on keyboard focus (.focused on the roving owner).
  await agentRow(r, "demo-agent").focus();
  await r.page.keyboard.press("ArrowDown");
  await expect(local).toBeFocused();
  await r.page.mouse.move(0, 0); // drop the hover
  expect(await local.locator("[data-role='row-actions']").evaluate((el) => getComputedStyle(el).display)).toBe("flex");

  // Local row: Copy + Forget; live row: Copy only. The actions are revealed
  // on hover/focus, so presence is read from the stable action hooks while
  // activation names the button by its role.
  await expect(local.locator("[data-action='copy-session-id']")).toHaveCount(1);
  await expect(local.locator("[data-action='forget-session']")).toHaveCount(1);
  await expect(live.locator("[data-action='copy-session-id']")).toHaveCount(1);
  await expect(live.locator("[data-action='forget-session']")).toHaveCount(0);

  // Both buttons post their intents with the session identity.
  await local.getByRole("button", { name: "Copy Session ID" }).click();
  await local.getByRole("button", { name: "Forget Session" }).click();
  const sent = await intents(r);
  expect(sent).toContainEqual({ command: "agents/copy-session-id", sessionId: "s1", agentName: "demo-agent", cwd: "/ws" });
  expect(sent).toContainEqual({ command: "agents/forget-session", sessionId: "s1", agentName: "demo-agent", cwd: "/ws" });
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("AV-12/AV-13: single tab stop, ↑/↓/→/←/Home/End, Enter activation", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  await r.snapshot(makeSnapshot(1, TWO_AGENTS));
  const demoAgent = agentRow(r, "demo-agent");
  const s1 = sessionRow(r, "demo-agent", "s1");
  const other = agentRow(r, "other");

  // Exactly one tabbable row; Tab reaches it after the filter box, next Tab leaves the view.
  expect(await r.page.locator("[data-role='agents-row'][tabindex='0']").count()).toBe(1);
  await r.page.keyboard.press("Tab");
  await expect(r.page.locator("[data-role='agents-filter-input']")).toBeFocused();
  await r.page.keyboard.press("Tab");
  await expect(demoAgent).toBeFocused();
  await r.page.keyboard.press("Tab");
  const outside = await r.page.evaluate(() => !document.querySelector(".agents")!.contains(document.activeElement));
  expect(outside, "the next Tab leaves the agents view").toBe(true);

  // ↓ to first child, ↓ to live row, ↑ back, End/last visible, Home/first.
  await demoAgent.focus();
  await r.page.keyboard.press("ArrowDown");
  await expect(s1).toBeFocused();
  await r.page.keyboard.press("ArrowDown"); // s2 (live)
  await expect(sessionRow(r, "demo-agent", "s2")).toBeFocused();
  await r.page.keyboard.press("ArrowUp");
  await expect(s1).toBeFocused();
  await r.page.keyboard.press("End");
  await expect(other).toBeFocused();
  await r.page.keyboard.press("Home");
  await expect(demoAgent).toBeFocused();

  // → on a collapsed agent posts toggle-expand (host owns expansion).
  await r.page.keyboard.press("End"); // "other" again
  await expect(other).toBeFocused();
  await r.page.keyboard.press("ArrowRight");
  expect((await intents(r)).some((m) => m.command === "agents/toggle-expand" && m.agentName === "other")).toBe(true);

  // ← from a tier-2 row returns focus to its parent agent.
  await demoAgent.focus();
  await r.page.keyboard.press("ArrowDown");
  await expect(s1).toBeFocused();
  await r.page.keyboard.press("ArrowLeft");
  await expect(demoAgent).toBeFocused();

  // Enter activates: agent row → toggle-expand; session row → open-session.
  await r.page.keyboard.press("Enter");
  expect((await intents(r)).some((m) => m.command === "agents/toggle-expand" && m.agentName === "demo-agent")).toBe(true);
  await r.page.keyboard.press("ArrowDown");
  await r.page.keyboard.press("Enter");
  expect((await intents(r)).some((m) =>
    m.command === "agents/open-session" && m.agentName === "demo-agent" && m.cwd === "/ws" && m.sessionId === "s1")).toBe(true);
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("AV-05: ellipsis click and contextmenu open the row menu; Escape closes and refocuses", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  await r.snapshot(makeSnapshot(1, TWO_AGENTS));
  const row = agentRow(r, "demo-agent");
  const menuBtn = row.locator(".row-menu-btn");

  await menuBtn.click();
  const menu = r.page.locator("[data-role='row-menu-popup']");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Edit agent" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Remove agent" })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Edit agent" }).click();
  expect((await intents(r))).toContainEqual({ command: "agents/edit", agentName: "demo-agent" });
  await expect(menu).toHaveCount(0);

  // contextmenu on the agent row opens the same menu; Escape restores focus.
  await row.click({ button: "right" });
  const menu2 = r.page.locator("[data-role='row-menu-popup']");
  await expect(menu2).toBeVisible();
  await menu2.getByRole("menuitem", { name: "Remove agent" }).click();
  expect((await intents(r))).toContainEqual({ command: "agents/remove", agentName: "demo-agent" });

  await row.click({ button: "right" });
  await expect(r.page.locator("[data-role='row-menu-popup']")).toBeVisible();
  await r.page.keyboard.press("Escape");
  await expect(r.page.locator("[data-role='row-menu-popup']")).toHaveCount(0);
  await expect(menuBtn).toBeFocused();
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("AV-20: reduced motion disables the spinner animation and chevron transition", { viewport: { width: 320, height: 400 }, reducedMotion: "reduce" }, async ({ agents: r }) => {
  await r.snapshot(makeSnapshot(1, [makeAgentRow("demo-agent", { expanded: true, spinner: true })]));
  const spinner = agentRow(r, "demo-agent").locator(".row-icon.spinner svg");
  await expect(spinner).toBeVisible();
  expect(await spinner.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  const chevron = agentRow(r, "demo-agent").locator(".row-chevron");
  expect((await chevron.evaluate((el) => getComputedStyle(el).transitionDuration))).toBe("0s");
  expect(r.pageErrors()).toEqual([]);
});

// WR-02: the roving-tabindex owner must always be a VISIBLE row — a focused
// tier-2 row inside a branch the user then collapses is hidden (display:none)
// and not focusable, which used to leave the view with zero tab stops.
testWithOptions("regression (WR-02): collapsing the focused session's branch keeps a visible tabindex=0 owner", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  await r.snapshot(makeSnapshot(1, [
    makeAgentRow("demo-agent", { expanded: true }),
    makeSessionRow("demo-agent", "s1"),
    makeAgentRow("other", { expanded: false }),
  ]));
  const s1 = sessionRow(r, "demo-agent", "s1");
  const demoAgent = agentRow(r, "demo-agent");
  await demoAgent.focus();
  await r.page.keyboard.press("ArrowDown");
  await expect(s1).toBeFocused();

  // Collapse: s1 is hidden while it still holds focusedId.
  await r.snapshot(makeSnapshot(2, [
    makeAgentRow("demo-agent", { expanded: false }),
    makeSessionRow("demo-agent", "s1"),
    makeAgentRow("other", { expanded: false }),
  ]));
  await expect(s1).toBeHidden();
  await expect(r.page.locator("[data-role='agents-row'][tabindex='0']")).toHaveCount(1);
  await expect(demoAgent).toHaveAttribute("tabindex", "0");

  // Focus follows the hidden row to its visible owner and remains usable.
  await expect(demoAgent).toBeFocused();
  await r.page.keyboard.press("Enter");
  expect((await intents(r)).some((m) => m.command === "agents/toggle-expand" && m.agentName === "demo-agent")).toBe(true);
  expect(r.pageErrors()).toEqual([]);
});

// WR-03: removing the opener's row while its menu is open used to leave a
// stale menuOpener that silently killed EVERY row's key handler.
testWithOptions("regression (WR-03): removing the menu opener's row releases keyboard handling", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  await r.snapshot(makeSnapshot(1, TWO_AGENTS));
  await agentRow(r, "demo-agent").locator(".row-menu-btn").click();
  await expect(r.page.locator("[data-role='row-menu-popup']")).toBeVisible();

  // Snapshot churn removes the opener's whole row (agent removed).
  await r.snapshot(makeSnapshot(2, [makeAgentRow("other", { expanded: false })]));
  await expect(r.page.locator("[data-role='row-menu-popup']")).toHaveCount(0);
  await expect(agentRow(r, "demo-agent")).toHaveCount(0);

  // Row keys must work again: Enter on the surviving agent posts its intent.
  const other = agentRow(r, "other");
  await other.focus();
  await r.page.keyboard.press("Enter");
  expect((await intents(r)).some((m) => m.command === "agents/toggle-expand" && m.agentName === "other")).toBe(true);
  expect(r.pageErrors()).toEqual([]);
});

// F33: the row keydown handler owns keys only when the row itself is the
// target; controls inside the row keep native Enter/Space activation.
testWithOptions("F33: Enter and Space activate Forget, Cancel and Grant inside a row without opening the session", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  const consentId = "agent:demo-agent:consent";
  await r.snapshot(makeSnapshot(1, [
    makeAgentRow("demo-agent", { expanded: true }),
    makeSessionRow("demo-agent", "s1", {
      confirm: {
        kind: "forget",
        prompt: "Forget 'Session s1' from local history?",
        facts: [],
        notes: [],
        confirmLabel: "Forget session",
        cancelLabel: "Cancel forget",
      },
    }),
    {
      id: consentId,
      type: "hint",
      level: 2,
      label: "Grant access…",
      commandHint: "schaltpult.grantAgentAccess",
      agentName: "demo-agent",
      confirm: {
        kind: "consent",
        prompt: "Allow demo-agent to list its saved sessions?",
        facts: [{ label: "Runs", value: "demo-agent --serve", mono: true }],
        notes: [],
        confirmLabel: "Grant discovery access",
        cancelLabel: "Cancel grant",
        revision: "rev-1",
      },
    },
  ]));
  const row = sessionRow(r, "demo-agent", "s1");
  const block = row.locator("[data-role='agents-inline']");
  const grantRow = r.page.locator(`[data-role='agents-row'][data-row-id='${consentId}']`);
  const grantBlock = grantRow.locator("[data-role='agents-inline']");

  for (const key of ["Enter", "Space"]) {
    // Forget confirms the session.
    const forgetMark = (await intents(r)).length;
    await row.hover();
    await row.locator("button[aria-label='Forget Session']").click();
    await expect(block).toBeVisible();
    await block.locator("[data-role='agents-inline-action']").focus();
    await r.page.keyboard.press(key);
    await expect(block).toBeHidden();
    const forgetSent = (await intents(r)).slice(forgetMark);
    expect(forgetSent).toContainEqual({ command: "agents/forget-session", sessionId: "s1", agentName: "demo-agent", cwd: "/ws" });
    expect(forgetSent.some((m) => m.command === "agents/open-session")).toBe(false);

    // Cancel closes the block and posts nothing.
    const cancelMark = (await intents(r)).length;
    await row.hover();
    await row.locator("button[aria-label='Forget Session']").click();
    await expect(block).toBeVisible();
    await block.locator("[data-role='agents-inline-cancel']").focus();
    await r.page.keyboard.press(key);
    await expect(block).toBeHidden();
    expect((await intents(r)).slice(cancelMark)).toEqual([]);

    // Grant grants the reviewed consent revision.
    const grantMark = (await intents(r)).length;
    await grantRow.click();
    await expect(grantBlock).toBeVisible();
    await grantBlock.locator("[data-role='agents-inline-action']").focus();
    await r.page.keyboard.press(key);
    await expect(grantBlock).toBeHidden();
    const grantSent = (await intents(r)).slice(grantMark);
    expect(grantSent).toContainEqual({ command: "agents/consent", agentName: "demo-agent", revision: "rev-1" });
    expect(grantSent.some((m) => m.command === "agents/open-session")).toBe(false);
  }
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("letters typed in the list filter it, and the box works on its own", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  await r.snapshot(makeSnapshot(1, TWO_AGENTS));
  const input = r.page.locator("[data-role='agents-filter-input']");
  await expect(input).toBeVisible();
  const label = (await sessionRow(r, "demo-agent", "s2").locator("[data-role='row-label']").textContent())!;
  await agentRow(r, "demo-agent").focus();
  await r.page.keyboard.type(label);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(label);
  await expect(sessionRow(r, "demo-agent", "s1")).toBeHidden();
  await expect(sessionRow(r, "demo-agent", "s2")).toBeVisible();
  await expect(agentRow(r, "demo-agent")).toBeVisible();
  await expect(agentRow(r, "other")).toBeHidden();
  await screenshotIfEnv(r.page, "AGENTS_SHOT");
  await input.press("ArrowDown");
  await expect(sessionRow(r, "demo-agent", "s2")).toBeFocused();
  await r.page.keyboard.press("Escape");
  await expect(input).toHaveValue("");
  await expect(sessionRow(r, "demo-agent", "s1")).toBeVisible();
  expect(await intents(r)).toEqual([]);
  expect(r.pageErrors()).toEqual([]);
});

testWithOptions("delete at the agent: a double click answers only the first question", { viewport: { width: 320, height: 400 } }, async ({ agents: r }) => {
  const deletion = deletionQuestions({ label: "Fix the login form", agent: "Claude", sessionId: "s2" });
  await r.snapshot(makeSnapshot(1, [
    makeAgentRow("demo-agent", { expanded: true }),
    { ...makeSessionRow("demo-agent", "s2", { source: "live" }), deletion },
  ]));
  const row = sessionRow(r, "demo-agent", "s2");
  const remove = row.getByRole("button", { name: "Delete Session at the Agent…" });
  const block = row.locator("[data-role='agents-inline']");
  await row.hover();
  await remove.click();
  await expect(block).toContainText("Delete 'Fix the login form' at Claude?");
  await block.getByRole("button", { name: "Continue…" }).dblclick();
  expect(await intents(r)).toEqual([]);

  await row.hover();
  if (await block.isVisible()) await block.getByRole("button", { name: "Keep session" }).click();
  await remove.click();
  await block.getByRole("button", { name: "Continue…" }).click();
  await expect(block).toContainText("This cannot be undone.");
  await block.getByRole("button", { name: "Delete for good" }).click();
  expect(await intents(r)).toEqual([{ command: "agents/delete-session", agentName: "demo-agent", cwd: "/ws", sessionId: "s2" }]);
  await expect(block).toBeHidden();
  expect(r.pageErrors()).toEqual([]);
});
