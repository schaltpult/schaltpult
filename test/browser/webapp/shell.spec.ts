// 47-09 (UI-02, NAV-08): real-Chromium geometry, keyboard, focus, theme and
// reduced-motion matrix for the shared shell. Computed styles are the evidence;
// screenshots are not. Linux/Chromium only — this never claims Windows,
// native-editor or assistive-technology behavior.
import { expect, type Page } from "@playwright/test";
import { basename, join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat as openChatShared, openProject } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


const smokeServer = () => agentServer({
  configPrefix: "acp-shell-",
  projectPrefix: "acp-shell-project-",
  cleanup: false,
  agents: [{ key: "smoke", displayName: "Smoke Agent", args: [SMOKE_AGENT] }],
});

type Ctx = Awaited<ReturnType<typeof smokeServer>>;

const cards = (page: Page) => page.locator("#running-region .card");

/** Start one more root of the same agent definition from the live shell. */
async function launchRoot(page: Page, expectedCards: number): Promise<void> {
  if (expectedCards > 1) {
    await expect(page.locator("#running-region .card").nth(expectedCards - 2).locator(".card-state")).toHaveText("Ready");
  }
  await page.locator("#new-conversation").click();
  await expect(page.locator("#launcher-agent")).toBeVisible();
  await page.locator("#launcher-agent").selectOption("smoke");
  await page.locator("#launcher-start").click();
  await expect(async () => {
    const consent = page.locator("#app .consent .btn-primary");
    if (await consent.count() > 0) await consent.click({ timeout: 2_000 }).catch(() => {});
    await expect(cards(page)).toHaveCount(expectedCards, { timeout: 1_000 });
  }).toPass({ timeout: 25_000 });
  await expect(cards(page).nth(expectedCards - 1).locator(".card-state")).toHaveText("Ready");
}

async function authorized(page: Page, ctx: Ctx): Promise<void> {
  await page.goto(ctx.server.url);
  await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
}

test("the shell holds the viewport at 1440/768/600/480/375/320", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await authorized(page, ctx);
    for (const width of [1440, 768, 600, 480, 375, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator("#shell-rail")).toHaveAttribute("data-collapsed", width > 600 ? "false" : "true");
      const measured = await page.evaluate(() => {
        const rail = document.querySelector("#shell-rail") as HTMLElement;
        const chat = document.querySelector("#chat-region") as HTMLElement;
        return {
          viewport: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          rail: rail.getBoundingClientRect().width,
          chat: chat.getBoundingClientRect().width,
        };
      });
      expect(measured.scrollWidth, `scrollWidth at ${width}`).toBe(measured.viewport);
      // 600px is the last desktop width; at ≤600 the fixed bottom tab bar
      // replaces the left rail and the chat keeps the whole viewport width.
      expect(Math.round(measured.rail), `rail width at ${width}`).toBe(width > 600 ? 300 : 0);
      expect(measured.chat, `chat width at ${width}`).toBe(width > 600 ? width - 300 - 8 : width);
    }
  } finally { await ctx.dispose(); }
});

test("separators step by keyboard, expose their value and persist it", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await authorized(page, ctx);
    // Round 3: with no project open the rail's empty regions collapse and the
    // split is hidden; open the project so both separators are present.
    await openProject(page, ctx.server.url, ctx.project);
    await page.setViewportSize({ width: 1440, height: 900 });
    const rail = page.locator("#rail-resize");
    await rail.focus();
    await page.keyboard.press("ArrowRight");
    await expect(rail).toHaveAttribute("aria-valuenow", "308");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(rail).toHaveAttribute("aria-valuenow", "340");
    expect(await page.evaluate(() => sessionStorage.getItem("schaltpult.shell.railWidth"))).toBe("340");
    await page.keyboard.press("Home");
    await expect(rail).toHaveAttribute("aria-valuenow", "300");

    const split = page.locator("#rail-split");
    await split.focus();
    const splitBefore = Number(await split.getAttribute("aria-valuenow"));
    await page.keyboard.press("ArrowDown");
    await expect(split).toHaveAttribute("aria-valuenow", String(splitBefore + 8));
    await page.keyboard.press("Shift+ArrowDown");
    await expect(split).toHaveAttribute("aria-valuenow", String(splitBefore + 40));

    // Re-persist a known pair, reload, and read the restored values back.
    await rail.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(rail).toHaveAttribute("aria-valuenow", "324");
    const splitPersisted = await split.getAttribute("aria-valuenow");
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(page.locator("#rail-resize")).toHaveAttribute("aria-valuenow", "324");
    await expect(page.locator("#rail-split")).toHaveAttribute("aria-valuenow", splitPersisted ?? "");
  } finally { await ctx.dispose(); }
});

test("the header names the project by its saved name or folder, never its id", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await openProject(page, ctx.server.url, ctx.project);
    const title = page.locator(".project-switcher-name");
    await expect(title).toHaveText(basename(ctx.project));
    const id = await page.locator("#app").getAttribute("data-project");
    expect(id).toBeTruthy();
    await expect(title).not.toHaveText(id!);

    // A saved name that differs from the folder wins once the catalog lands.
    await page.route("**/api/projects", async route => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      const data = await response.json() as { projects: { displayName: string }[] };
      for (const record of data.projects) record.displayName = "Saved name";
      await route.fulfill({ response, json: data });
    });
    await page.reload();
    await expect(title).toHaveText("Saved name");
  } finally { await ctx.dispose(); }
});

test("regions scroll independently and the page never scrolls", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    // A tall Agents block leaves the Running region at its 160px minimum,
    // which forces the three-card list to overflow.
    await page.addInitScript(() => sessionStorage.setItem("schaltpult.shell.agentsHeight", "680"));
    await openChatShared(page, ctx.server.url, ctx.project);
    await launchRoot(page, 2);
    await launchRoot(page, 3);

    const metrics = await page.evaluate(() => {
      const list = document.querySelector("#running-region .overview-list") as HTMLElement;
      const agents = document.querySelector("#agents-region .agents-list") as HTMLElement | null;
      return {
        listOverflows: list.scrollHeight > list.clientHeight,
        agentsTop: agents?.scrollTop ?? 0,
        windowTop: window.scrollY,
      };
    });
    expect(metrics.listOverflows).toBe(true);
    await page.locator("#running-region .overview-list").evaluate(el => { el.scrollTop = el.scrollHeight; });
    const after = await page.evaluate(() => ({
      listTop: (document.querySelector("#running-region .overview-list") as HTMLElement).scrollTop,
      agentsTop: (document.querySelector("#agents-region .agents-list") as HTMLElement | null)?.scrollTop ?? 0,
      windowTop: window.scrollY,
    }));
    expect(after.listTop).toBeGreaterThan(0);
    expect(after.agentsTop).toBe(0);
    expect(after.windowTop).toBe(0);
  } finally { await ctx.dispose(); }
});

test("the narrow drawer keeps node identity, traps focus and restores the invoking icon", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await page.setViewportSize({ width: 480, height: 900 });
    await authorized(page, ctx);
    // No project is bound: the Projects section is still a real drawer surface.
    await page.evaluate(() => {
      (window as unknown as { __projectsShell: Element | null }).__projectsShell = document.querySelector("#projects-shell");
    });
    await page.locator("#strip-projects").click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    expect(await page.evaluate(() => {
      const node = (window as unknown as { __projectsShell: Element }).__projectsShell;
      return document.querySelector("#shell-drawer #projects-shell") === node;
    })).toBe(true);
    // Open focuses the drawer close control (the first focusable).
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("shell-drawer-close");

    // Shift+Tab from the first focusable wraps to the last.
    await page.keyboard.press("Shift+Tab");
    const wrapped = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      return active !== null && document.querySelector("#shell-drawer")?.contains(active) === true && active.id !== "shell-drawer-close";
    });
    expect(wrapped).toBe(true);
    // Tab from the last wraps back to the first.
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("shell-drawer-close");

    await page.keyboard.press("Escape");
    await expect(page.locator("#shell-drawer")).toBeHidden();
    // Same node, back home; focus restored to the invoking icon.
    expect(await page.evaluate(() => {
      const node = (window as unknown as { __projectsShell: Element }).__projectsShell;
      return document.querySelector("#projects-shell") === node;
    })).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("strip-projects");

    // 47-UI: agents/running are the same nodes in the desktop and strip
    // trigger maps; one click must open, never open→toggle-close.
    await page.locator("#strip-agents").click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await expect(page.locator("#shell-drawer #agents-region")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.locator("#strip-running").click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await expect(page.locator("#shell-drawer #running-region")).toBeVisible();
  } finally { await ctx.dispose(); }
});

test("reduced motion and forced colors follow the declared contract", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await authorized(page, ctx);
    await openChatShared(page, ctx.server.url, ctx.project);
    await page.locator("textarea[data-role='composer-input']").fill("draft while testing");
    await expect(page.locator(".card-draft")).toBeVisible();

    // Motion: 0.1s chevron normally, disabled under reduced motion.
    await expect(page.locator(".row-chevron").first()).toHaveCount(1);
    expect(await page.locator(".row-chevron").first().evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0.1s");
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await page.locator(".row-chevron").first().evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0s");

    // Forced colors: the selected card outlines and the chip keeps a border.
    // Chromium resolves the system keywords to the platform's colors, so the
    // assertion is the declared width/style plus a real (non-transparent) color.
    await page.emulateMedia({ forcedColors: "active" });
    expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
    const forced = await page.evaluate(() => {
      const selected = getComputedStyle(document.querySelector(".card.selected") as HTMLElement);
      const draft = getComputedStyle(document.querySelector(".card-draft") as HTMLElement);
      return {
        outlineWidth: selected.outlineWidth,
        outlineStyle: selected.outlineStyle,
        outlineColor: selected.outlineColor,
        draftWidth: draft.borderTopWidth,
        draftColor: draft.borderTopColor,
      };
    });
    expect(forced.outlineWidth).toBe("2px");
    expect(forced.outlineStyle).toBe("solid");
    expect(forced.outlineColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(forced.draftWidth).toBe("1px");
    expect(forced.draftColor).not.toBe("rgba(0, 0, 0, 0)");
  } finally { await ctx.dispose(); }
});

test("light/dark use the declared tokens and keyboard focus is visible", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await authorized(page, ctx);
    // Mocha is the webapp's palette regardless of the OS setting (Latte is a
    // stored preference, not a media query), so both emulations resolve to the
    // same --acp-surface base.
    await page.emulateMedia({ colorScheme: "light" });
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#app") as HTMLElement).backgroundColor)).toBe("rgb(30, 30, 46)");
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#app") as HTMLElement).backgroundColor)).toBe("rgb(30, 30, 46)");

    await page.emulateMedia({ colorScheme: "light" });
    const rail = page.locator("#rail-resize");
    await rail.focus();
    await page.keyboard.press("ArrowRight");
    expect(await rail.evaluate(el => el.matches(":focus-visible"))).toBe(true);
    const outline = await rail.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.outlineColor, style.outlineWidth, style.outlineStyle];
    });
    expect(outline).toEqual(["rgb(250, 179, 135)", "2px", "solid"]);

    // Drawer controls reached by the keyboard are focus-visible too.
    await page.locator("#projects-toggle").click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.matches(":focus-visible") === true)).toBe(true);
  } finally { await ctx.dispose(); }
});

// ---------------------------------------------------------------------------
// 53-04 (FILE-01): the Files region is a fourth shell column whose layout is
// derived from the viewport width — never latched, never a second mode.
// ---------------------------------------------------------------------------

type FilesWindow = Window & { __filesNode?: Element; __chatNode?: Element };

test("the Files column opens at its clamped width and collapses to takeover", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await authorized(page, ctx);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator("#files-toggle").click();
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "column");
    const wide = await page.evaluate(() => {
      const body = document.querySelector("#shell-body") as HTMLElement;
      const chat = document.querySelector("#chat-region") as HTMLElement;
      const files = document.querySelector("#files-region") as HTMLElement;
      return {
        tracks: getComputedStyle(body).gridTemplateColumns.split(" ").length,
        chat: chat.getBoundingClientRect().width,
        files: files.getBoundingClientRect().width,
        scrollWidth: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
      };
    });
    expect(wide.tracks).toBe(5);
    expect(wide.chat).toBeGreaterThanOrEqual(240);
    expect(Math.round(wide.files)).toBe(360);
    expect(wide.scrollWidth).toBe(wide.viewport);

    // 900px with the 300px rail leaves 344px: Files opens clamped.
    await page.setViewportSize({ width: 900, height: 900 });
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "column");
    await expect.poll(async () => Math.round(
      await page.locator("#files-region").evaluate(el => el.getBoundingClientRect().width),
    )).toBe(344);

    // 700px cannot fit four columns: Chat is hidden, never squeezed or unmounted.
    await page.setViewportSize({ width: 700, height: 900 });
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "takeover");
    expect(await page.locator("#chat-region").evaluate(el => getComputedStyle(el).display)).toBe("none");
    await page.evaluate(() => {
      (window as FilesWindow).__chatNode = document.querySelector("#chat-region") ?? undefined;
    });
    // In takeover the chat head (and its Files toggle) is hidden; the Files
    // panel's own close control still returns to the chat.
    await page.locator("#files-close").click();
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "closed");
    expect(await page.locator("#chat-region").evaluate(el => getComputedStyle(el).display)).not.toBe("none");
    expect(await page.evaluate(() => (window as FilesWindow).__chatNode === document.querySelector("#chat-region"))).toBe(true);
  } finally { await ctx.dispose(); }
});

test("dragging the Files separator left grows the Files column and right shrinks it", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await authorized(page, ctx);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator("#files-toggle").click();
    await expect(page.locator("#files-region")).toBeVisible();
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "column");

    const filesWidth = () => page.locator("#files-region").evaluate(el => el.getBoundingClientRect().width);
    const dragBy = async (dx: number): Promise<void> => {
      const box = await page.locator("#files-resize").boundingBox();
      if (box === null) throw new Error("Files separator has no box");
      const y = box.y + box.height / 2;
      const x = box.x + box.width / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y, { steps: 5 });
      await page.mouse.up();
    };

    const initial = Math.round(await filesWidth());
    // The column is right of its separator: left drag grows it.
    await dragBy(-40);
    await expect.poll(async () => Math.round(await filesWidth())).toBe(initial + 40);
    const grown = Math.round(await filesWidth());
    // A right drag shrinks it again.
    await dragBy(40);
    await expect.poll(async () => Math.round(await filesWidth())).toBe(initial);
    expect(grown).toBeGreaterThan(initial);
  } finally { await ctx.dispose(); }
});

test("the strip places Files before the classed separator", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await page.setViewportSize({ width: 480, height: 900 });
    await authorized(page, ctx);
    const order = await page.evaluate(() => Array.from(
      (document.querySelector("#shell-strip-nav") as HTMLElement).children,
    ).map(child => child.id || child.className));
    expect(order.slice(0, 4)).toEqual(["strip-agents", "strip-running", "strip-files", "shell-strip-separator"]);
    await expect(page.locator("#strip-files")).toHaveAttribute("aria-controls", "shell-drawer");
    // The tab bar shows at most five buttons: the drawer extras move into More.
    await expect(page.locator("#strip-agent-management")).toBeHidden();
    await expect(page.locator("#strip-more")).toBeVisible();
    const separator = await page.locator("#shell-strip-separator").evaluate(el => ({
      hasClass: el.classList.contains("shell-strip-separator"),
      display: getComputedStyle(el).display,
    }));
    expect(separator).toEqual({ hasClass: true, display: "none" });
  } finally { await ctx.dispose(); }
});

test("the Files region keeps node identity across the 600px crossing both ways", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await page.setViewportSize({ width: 900, height: 900 });
    await authorized(page, ctx);
    await page.locator("#files-toggle").click();
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "column");
    await page.evaluate(() => {
      (window as FilesWindow).__filesNode = document.querySelector("#files-region") ?? undefined;
    });

    // Narrowing while open hosts the same node in the opened drawer.
    // Simulate a programmatic widening with no Files control focused: the
    // crossing must still return focus to the Files toggle (UI-SPEC §6.5).
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.setViewportSize({ width: 480, height: 900 });
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "closed");
    await expect(page.locator("#files-region")).toHaveAttribute("data-hosted", "true");
    expect(await page.evaluate(() => {
      const node = (window as FilesWindow).__filesNode;
      return document.querySelector("#shell-drawer #files-region") === node;
    })).toBe(true);

    // Widening returns the same node to the shell and re-derives the column.
    await page.setViewportSize({ width: 900, height: 900 });
    await expect(page.locator("#shell-drawer")).toBeHidden();
    await expect(page.locator("#shell-body")).toHaveAttribute("data-files", "column");
    expect(await page.evaluate(() => {
      const node = (window as FilesWindow).__filesNode;
      return document.querySelector("#shell-body > #files-region") === node;
    })).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("files-toggle");
  } finally { await ctx.dispose(); }
});

// ---------------------------------------------------------------------------
// UI refresh stage 5: quiet, icon-led shell chrome.
// ---------------------------------------------------------------------------

test("the header keeps search, the bell and one More menu; Settings opens from it and Files lives in the chat head", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await authorized(page, ctx);
    const visible = await page.locator("#shell-header button").evaluateAll(nodes =>
      nodes
        .filter(node => node.getClientRects().length > 0)
        .map(node => ({ id: node.id, text: (node.textContent ?? "").trim() })),
    );
    const textControls = visible.filter(control => control.text.length > 2);
    expect(textControls).toEqual([{ id: "projects-toggle", text: "No project selected" }]);
    const actions = visible.filter(control => control.id !== "projects-toggle").map(control => control.id);
    expect(actions).toEqual(["command-palette", "attention", "header-more"]);

    await expect(page.locator("#command-palette")).toHaveAttribute("title", "Command palette (Ctrl+K)");
    await expect(page.getByRole("button", {
      name: "Go to the next conversation needing input",
      exact: true,
    })).toBeVisible();
    // The bell stays rendered but quiet with nothing pending.
    await expect(page.locator("#attention")).toHaveAttribute("data-state", "none");
    await expect(page.locator("#attention .acp-chip")).toHaveCount(0);

    // More opens one menu with the four drawer entries, each with glyph and label.
    const more = page.locator("#header-more");
    await more.click();
    const menu = page.locator("#header-more-menu");
    await expect(menu).toBeVisible();
    const items = menu.getByRole("menuitem");
    await expect(items).toHaveText(["Projects", "Settings", "Agent management", "Diagnostics"]);
    for (const item of await items.all()) {
      await expect(item.locator("svg")).toHaveCount(1);
      await expect(item.locator("svg")).toHaveAttribute("aria-hidden", "true");
    }
    await expect(items.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(more).toBeFocused();
    await expect(page.locator("#shell-drawer")).toBeHidden();

    await more.click();
    await menu.getByRole("menuitem", { name: "Settings", exact: true }).click();
    await expect(menu).toBeHidden();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    await expect(page.locator("#shell-drawer")).toHaveAttribute("aria-label", "Settings");
    await expect(page.locator("#settings-panel")).toBeVisible();

    // Files moved from the top bar into the chat head beside the View button.
    await expect(page.locator("#chat-region-head #files-toggle")).toBeVisible();
    await expect(page.locator("#files-toggle")).toHaveAttribute("aria-label", "Files");
    await expect(page.locator("#files-toggle")).toHaveAttribute("aria-controls", "files-region");
    await expect(page.locator("#files-toggle")).toHaveAttribute("aria-expanded", "false");
  } finally { await ctx.dispose(); }
});

test("a keyboard walk from the header to the composer keeps a visible focus ring", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("textarea[data-role='composer-input']")).toBeEnabled({ timeout: 30_000 });
    await page.locator("#projects-toggle").focus();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("projects-toggle");
    const stops: Array<{ id: string; tag: string; ring: boolean }> = [];
    for (let step = 0; step < 60; step += 1) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (el === null || el === document.body) return null;
        const style = getComputedStyle(el);
        const outline = style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
        const shadow = style.boxShadow !== "none" && style.boxShadow !== "";
        // R2-4 (F14): the composer's one focus ring is drawn by the card
        // (:focus-within), not by the textarea itself.
        const card = el.tagName === "TEXTAREA" ? el.closest(".composer") : null;
        const cardStyle = card === null ? null : getComputedStyle(card);
        const cardRing = cardStyle !== null
          && cardStyle.outlineStyle !== "none" && parseFloat(cardStyle.outlineWidth) > 0;
        return { id: el.id, tag: el.tagName, ring: outline || shadow || cardRing };
      });
      if (stop === null) break;
      stops.push(stop);
      if (stop.tag === "TEXTAREA") break;
    }

    const seen = new Set(stops.map(stop => stop.id));
    for (const id of ["files-toggle", "running-search", "stop-chat", "new-conversation"]) {
      expect(seen.has(id), `the walk reached #${id}`).toBe(true);
    }
    expect(stops.at(-1)?.tag, "the walk ends in the composer").toBe("TEXTAREA");
    expect(stops.filter(stop => !stop.ring)).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the rail plus starts the launcher", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    await page.locator("#launcher-cancel").click();
    await expect(page.locator("[data-role='launcher']")).toBeHidden();
    await page.locator("#running-new").click();
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
  } finally { await ctx.dispose(); }
});
