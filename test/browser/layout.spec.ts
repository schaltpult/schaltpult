// 06.2-26 (U05/U08): real-geometry/reflow matrix against the built renderer.
// Widths 240/320/480/900 × heights 240/400/800, min/max composer preference,
// long cards/slash/options, theme variables, forced colors/reduced motion and
// 200% font scaling. Action rectangles must be VISIBLE or deliberately
// scroll-reachable — presence in the DOM proves nothing (UI-SPEC backstop).
import { test, expect, type Page } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";
import { reachable } from "./support/reachable.js";

const WIDTHS = [240, 320, 480, 900] as const;
const HEIGHTS = [240, 400, 800] as const;

const longPermission = {
  kind: "permission",
  interactionId: "p1",
  title: "Run tool with a rather long title that must wrap instead of overflowing",
  toolKind: "execute",
  rawInput: JSON.stringify({ command: Array.from({ length: 80 }, (_, i) => `seg-${i}`).join(" ") }),
  locations: [],
  options: [
    { optionId: "allow", name: "Allow once", kind: "allow_once" },
    { optionId: "reject", name: "Reject", kind: "reject" },
  ],
};

async function runningStopChat(r: Renderer, overrides: Record<string, unknown> = {}): Promise<void> {
  await r.showChat(overrides);
  await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true });
}

async function pageOverflow(page: Page): Promise<{ horizontal: number; vertical: number }> {
  return page.evaluate(() => {
    const d = document.documentElement;
    return { horizontal: d.scrollWidth - d.clientWidth, vertical: d.scrollHeight - d.clientHeight };
  });
}

async function noHorizontalOverflow(page: Page): Promise<void> {
  const over = await pageOverflow(page);
  expect(over.horizontal, "no page-level horizontal overflow").toBeLessThanOrEqual(1);
}

async function noPageOverflow(page: Page): Promise<void> {
  const over = await pageOverflow(page);
  expect(over.horizontal, "no page-level horizontal overflow").toBeLessThanOrEqual(1);
  expect(over.vertical, "no page-level vertical overflow").toBeLessThanOrEqual(1);
}

for (const width of WIDTHS) {
  for (const height of HEIGHTS) {
    test(`geometry ${width}x${height}: Stop, interaction actions and status controls reachable; no horizontal overflow`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width, height } });
      const r = await openRenderer(ctx);
      try {
        await runningStopChat(r, { composerHeight: 400 }); // max preferred composer
        await r.receive({ t: "interactions", chatId: "c1", interactions: [longPermission], autoApprove: false });
        await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { type: "agent_message", id: "m1", html: "<div class='md'><p>done</p></div>" } } });

        await reachable(r.page, r.page.locator("[data-role='composer-btn']"));
        await expect(r.page.locator("[data-role='composer-btn']")).toHaveText("Stop");
        await reachable(r.page, r.page.locator("[data-role='status-bar'] .status-controls").first());
        await reachable(r.page, r.page.locator("[data-role='status-bar'] [data-role='ctx-footer']"));
        await reachable(r.page, r.page.locator("[data-interaction-id='p1'] button, [data-role=interaction-slot] button").first());
        await noHorizontalOverflow(r.page);

        // The textarea fits first: effective height never exceeds the 45vh bound.
        const ta = r.page.locator("[data-role='composer-input']");
        const box = await ta.boundingBox();
        expect(box, "textarea rendered").not.toBeNull();
        expect(box!.height, "effective composer height bounded (preferred stays stored)").toBeLessThanOrEqual(height * 0.45 + 2);
        expect(r.pageErrors()).toEqual([]);
      } finally {
        await ctx.close();
      }
    });
  }
}

test("the timeline is the sole scroll container: the page never scrolls, even with long content", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    await runningStopChat(r);
    await noPageOverflow(r.page);

    const rows = Array.from({ length: 60 }, (_, i) => `<p>line ${i}</p>`).join("");
    await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { type: "agent", id: "m1", html: `<div class='md'>${rows}</div>` } } });
    await expect(r.page.locator("[data-role='timeline'] .row.md")).toHaveCount(1);

    const timelineOverflow = await r.page.locator("[data-role='timeline']").evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(timelineOverflow, "[data-role='timeline'] scrolls its own content").toBeGreaterThan(0);
    const edges = await r.page.evaluate(() => {
      const timeline = document.querySelector("[data-role='timeline']") as HTMLElement;
      const row = timeline.querySelector(".row.md") as HTMLElement;
      const rect = timeline.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      return {
        timelineLeft: rect.left,
        timelineRight: rect.right,
        viewport: document.documentElement.clientWidth,
        contentRightGap: rect.left + timeline.clientLeft + timeline.clientWidth - rowRect.right,
      };
    });
    expect(edges.timelineRight, "the scrollbar sits at the pane's right edge").toBeCloseTo(edges.viewport, 0);
    expect(edges.contentRightGap, "the content keeps the same gap as the left inset").toBeCloseTo(edges.timelineLeft, 0);
    await noPageOverflow(r.page);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("refreshed tool and plan rows (sr-only labels) never inflate the page scroll range", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 622, height: 459 } });
  const r = await openRenderer(ctx);
  try {
    await runningStopChat(r);
    const items: Record<string, unknown>[] = [];
    for (let i = 0; i < 40; i++) {
      items.push({ type: "tool", id: `t${i}`, toolCallId: `c${i}`, title: `Read src/file${i}.ts`, kind: "read", status: "completed", content: "x", html: "<p>x</p>", locations: [] });
      items.push({
        type: "plan", id: `p${i}`, emptyLabel: "No plan items",
        entries: [
          { content: "read", status: "completed", statusLabel: "done", glyph: "✓" },
          { content: "edit", status: "in_progress", statusLabel: "running", glyph: "◐" },
        ],
      });
    }
    await r.receive({ t: "snapshot", chatId: "c1", rev: 1, items });
    await expect(r.page.locator("[data-role='timeline'] .sr-only").first()).toBeAttached();

    const timelineOverflow = await r.page.locator("[data-role='timeline']").evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(timelineOverflow, "[data-role='timeline'] scrolls its own content").toBeGreaterThan(0);
    await noPageOverflow(r.page);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("composer preference is independent of fitting: min and max preferred heights render within bounds", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    await runningStopChat(r, { composerHeight: 90 });
    expect((await r.page.locator("[data-role='composer-input']").boundingBox())!.height).toBeGreaterThanOrEqual(2.4 * 13 - 2);
    await runningStopChat(r, { composerHeight: 400 });
    const box = await r.page.locator("[data-role='composer-input']").boundingBox();
    expect(box!.height).toBeLessThanOrEqual(400 * 0.45 + 2);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("slash popup fits available space with internal scrolling; advertised-empty hint stays in flow", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 240, height: 240 } });
  const r = await openRenderer(ctx);
  try {
    await runningStopChat(r, { composerHeight: 400, availableCommands: Array.from({ length: 24 }, (_, i) => ({ name: `cmd${i}`, description: "x".repeat(60) })) });
    const input = r.page.locator("[data-role='composer-input']");
    await input.click();
    await input.fill("/");
    const popup = r.page.locator("[data-role='slash-popup']");
    await expect(popup).toBeVisible();
    const box = await popup.boundingBox();
    // The refreshed card adds its 4px padding and 1px border around the 240px list.
    expect(box!.height, "popup bounded at 240px plus its card chrome").toBeLessThanOrEqual(240 + 10);
    await reachable(r.page, popup.locator(".slash-opt").last());
    await noHorizontalOverflow(r.page);

    // No-match row, not an invalid active selection.
    await input.fill("/zzz");
    await expect(popup.locator(".slash-empty")).toContainText("No matching commands");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("options panel stays bounded over the middle region with the timeline mounted", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 240, height: 240 } });
  const r = await openRenderer(ctx);
  try {
    await runningStopChat(r, {
      composerHeight: 400,
      sessionOptions: { source: "configOptions", options: [
        { id: "mode", name: "Mode", category: "mode", currentValue: "a", values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
        ...Array.from({ length: 6 }, (_, i) => ({ id: `o${i}`, name: `Opt ${i}`, category: "cat", currentValue: "x", values: [{ value: "x", label: "X" }, { value: "y", label: "Y" }] })),
      ] },
    });
    await r.page.locator("[data-role='options-opener']").click();
    const panel = r.page.locator("[data-role=options-panel]");
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    expect(box!.height, "panel bounded at 60vh").toBeLessThanOrEqual(240 * 0.6 + 2);
    await reachable(r.page, panel.locator(".model-picker-input").last());
    await expect(r.page.locator("[data-role='timeline']")).toBeAttached();
    await reachable(r.page, r.page.locator("[data-role='composer-btn']"));
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("theme variables drive real colors: light, dark and high-contrast sets", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    await runningStopChat(r);
    const input = r.page.locator("[data-role='composer-input']");
    const themes: Array<[string, Record<string, string>, string]> = [
      ["light", { "--vscode-panel-background": "#ffffff", "--vscode-button-background": "#007acc" }, "rgb(255, 255, 255)"],
      ["dark", { "--vscode-panel-background": "#1e1e1e", "--vscode-button-background": "#0e639c" }, "rgb(30, 30, 30)"],
      ["high-contrast", { "--vscode-panel-background": "#000000", "--vscode-focusBorder": "#ffffff" }, "rgb(0, 0, 0)"],
    ];
    for (const [name, vars, expected] of themes) {
      const decl = `:root{${Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(";")}}`;
      await r.page.addStyleTag({ content: decl });
      // The refreshed composer card owns the surface (the field is transparent on it).
      expect(await input.evaluate((el) => getComputedStyle(el.closest(".composer")!).backgroundColor), `${name} theme drives the composer card`).toBe(expected);
    }
    // Visible keyboard focus uses the theme focus border.
    await r.page.addStyleTag({ content: ":root{--vscode-focusBorder:#00ff00}" });
    await input.focus();
    // One ring, on the card (the field draws none of its own).
    expect(await input.evaluate((el) => getComputedStyle(el.closest(".composer")!).outlineColor)).toBe("rgb(0, 255, 0)");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("forced colors and reduced motion keep text states and stop the spinner", async ({ browser }) => {
  for (const extras of [{ forcedColors: "active" as const }, { reducedMotion: "reduce" as const }]) {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 400 }, ...extras });
    const r = await openRenderer(ctx);
    try {
      await r.showChat({ loadInProgress: true, loadLabel: "Resuming session…" });
      const overlay = r.page.locator("[data-role=load-overlay]");
      await expect(overlay).toBeVisible();
      await expect(overlay.locator(".load-title")).toHaveText("Loading session…"); // text survives motion removal
      // 38-01 (UXR-06): the Escape hint is static text before the Cancel
      // button and adds no second live region.
      const hint = overlay.locator(".load-hint");
      await expect(hint).toBeVisible();
      await expect(hint).toHaveText("Esc cancels opening");
      expect(await overlay.evaluate((el) => {
        const h = el.querySelector(".load-hint");
        const c = el.querySelector("button.cancel-load");
        return h !== null && c !== null
          && (h.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      }), "load hint precedes the Cancel button").toBe(true);
      await expect(overlay).toHaveAttribute("aria-live", "polite");
      await expect(overlay.locator("[aria-live]")).toHaveCount(0);
      if (extras.reducedMotion) {
        expect(await overlay.locator(".load-spinner").evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
      }
      await reachable(r.page, r.page.locator("[data-role='composer-btn']"));
      expect(r.pageErrors()).toEqual([]);
    } finally {
      await ctx.close();
    }
  }
});

// 38-01/38-02 (UXR-06): the launcher and load hints wrap without clipping in
// a 320px pane, and both action controls stay in the viewport.
test("320px: launcher and load hints wrap without clipping; Start and Cancel stay reachable", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 600 } });
  const r = await openRenderer(ctx);
  try {
    await r.receive({
      t: "view",
      view: "welcome",
      catalog: [{ name: "demo-agent", displayName: "Demo Agent" }],
    });
    const hint = r.page.locator(".welcome-hint");
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText("Runs locally in the selected folder; first use asks for approval.");
    const welcomeGeometry = await r.page.evaluate(() => {
      const el = document.querySelector(".welcome-hint")!;
      const app = document.querySelector("#app")!;
      const box = el.getBoundingClientRect();
      const appBox = app.getBoundingClientRect();
      return {
        wraps: el.scrollWidth <= el.clientWidth,
        appOverflow: app.scrollWidth - app.clientWidth,
        inside: box.left >= appBox.left - 1 && box.right <= appBox.right + 1,
      };
    });
    expect(welcomeGeometry.wraps, "welcome hint wraps").toBe(true);
    expect(welcomeGeometry.inside, "welcome hint stays inside the app content box").toBe(true);
    expect(welcomeGeometry.appOverflow, "no ancestor horizontal overflow").toBeLessThanOrEqual(1);
    await expect(r.page.getByRole("button", { name: "Start conversation" })).toBeInViewport();

    await r.showChat({ chatId: "c1" });
    await r.receive({ t: "load/overlay", chatId: "c1", up: true, label: "loading history" });
    const loadHint = r.page.locator("[data-role=load-overlay] .load-hint");
    await expect(loadHint).toBeVisible();
    const loadGeometry = await r.page.evaluate(() => {
      const el = document.querySelector("[data-role=load-overlay] .load-hint")!;
      const overlay = document.querySelector("[data-role=load-overlay]")!;
      const box = el.getBoundingClientRect();
      const overlayBox = overlay.getBoundingClientRect();
      return {
        wraps: el.scrollWidth <= el.clientWidth,
        overlayOverflow: overlay.scrollWidth - overlay.clientWidth,
        inside: box.left >= overlayBox.left - 1 && box.right <= overlayBox.right + 1,
      };
    });
    expect(loadGeometry.wraps, "load hint wraps").toBe(true);
    expect(loadGeometry.inside, "load hint stays inside the overlay content box").toBe(true);
    expect(loadGeometry.overlayOverflow, "no overlay horizontal overflow").toBeLessThanOrEqual(1);
    await expect(r.page.getByRole("button", { name: "Cancel Load" })).toBeInViewport();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("200% font scaling: reflow without horizontal overflow or lost actions", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 400 } });
  const r = await openRenderer(ctx);
  try {
    await runningStopChat(r, { composerHeight: 400 });
    await r.receive({ t: "interactions", chatId: "c1", interactions: [longPermission], autoApprove: false });
    await r.page.addStyleTag({ content: "html{font-size:26px}" }); // ~200% of 13px; user zoom, not DPR
    await reachable(r.page, r.page.locator("[data-role='composer-btn']"));
    await reachable(r.page, r.page.locator("[data-role='status-bar'] [data-role='ctx-footer']"));
    await reachable(r.page, r.page.locator("[data-role=interaction-slot] button").first());
    await noHorizontalOverflow(r.page);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

// 06.3-10 (§9.2/§16.2): the two-line Chat header (06.3-09) must render at
// every width rung with the strip's space recovered — no tablist semantics
// remain anywhere and the header never trades the composer away.
for (const width of WIDTHS) {
  test(`chat header ${width}: two self-identifying lines render, no tab strip, no horizontal overflow`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 400 } });
    const r = await openRenderer(ctx);
    try {
      await r.showChat({
        bannerTitle: "Fix the login redirect",
        header: {
          title: "Fix the login redirect",
          agent: "demo-agent",
          directory: "/home/buz/code/acpgui",
          directoryLabel: "acpgui",
          stateWord: "Working",
        },
      });
      await expect(r.page.locator("[data-role=banner-title-text]")).toHaveText("Fix the login redirect");
      const sub = r.page.locator("[data-role=banner-sub]");
      await expect(sub).toBeVisible();
      await expect(sub.locator("[data-role=banner-agent]")).toHaveText("demo-agent");
      await expect(sub.locator("[data-role=banner-dir]")).toHaveText("acpgui");
      await expect(sub.locator("[data-role=banner-state]")).toHaveText("Working");

      // Strip removal: no tablist/tab/tabpanel semantics anywhere in the view.
      // The message bar's own Current/Recent tabs (2C) live in its closed list
      // and are not a chat strip, so the bar is excluded from the count.
      expect(await r.page.locator("[role='tab'], [role='tablist'], [role='tabpanel']").evaluateAll(
        (nodes) => nodes.filter((n) => n.closest("[data-role='message-bar']") === null).length,
      )).toBe(0);
      // Strip space recovered: the labeled conversation region and the
      // composer stay reachable, and nothing overflows horizontally.
      await expect(r.page.locator("[data-role='timeline']")).toHaveAttribute("aria-label", "Conversation");
      await reachable(r.page, r.page.locator("[data-role='composer-input']"));
      await noHorizontalOverflow(r.page);
      expect(r.pageErrors()).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}
