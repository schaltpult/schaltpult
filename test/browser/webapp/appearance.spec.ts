// UI refresh stage 7.1/7.2: the per-browser appearance preferences. Real
// server, real Chromium, computed styles — Mocha is the default regardless of
// the OS setting, Latte is stored per browser and applied before first paint,
// and compact density keeps every shipped geometry floor.
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { openLauncher, openProject, startAgent } from "./support/openChat";
import { agentServer } from "./support/agentServer";
import { startServerWith, test } from "./support/serverHarness";
import { clickHeaderMenu } from "./support/headerMenu";
import { typePrompt } from "./support/composer";

const AGENT = join(process.cwd(), "test/browser/webapp/support/toolDetailsAgent.ts");

/** Mocha `--acp-surface`; Latte `--acp-surface`. */
const MOCHA_SURFACE = "rgb(30, 30, 46)";
const LATTE_SURFACE = "rgb(239, 241, 245)";

const rootTheme = (page: Page): Promise<string | null> =>
  page.evaluate(() => document.documentElement.dataset.theme ?? null);

async function openSettings(page: Page): Promise<void> {
  if (await page.locator("#settings-panel").isHidden()) await clickHeaderMenu(page, "Settings");
  await expect(page.locator("#appearance-panel")).toBeVisible();
}

const toolServer = () => agentServer({
  configPrefix: "acp-appearance-config-",
  projectPrefix: "acp-appearance-project-",
  agents: [{ key: "smoke", displayName: "Tool Details Agent", args: [AGENT] }],
});

test("Mocha is the palette under both OS color-scheme emulations", async ({ page }) => {
  const server = await startServerWith();
  try {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto(server.url);
      await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
      await expect(page.locator("#app")).toHaveCSS("background-color", MOCHA_SURFACE);
      expect(await rootTheme(page), `root theme under colorScheme=${colorScheme}`).toBeNull();
      await expect(page.locator("#app")).toHaveAttribute("data-density", "compact");
    }
  } finally { await server.dispose(); }
});

test("switching back to Mocha removes the attribute and the stored key", async ({ page }) => {
  const server = await startServerWith();
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openSettings(page);
    await page.getByRole("radio", { name: "Catppuccin Latte" }).click();
    await expect(page.locator("#app")).toHaveCSS("background-color", LATTE_SURFACE);

    await page.getByRole("radio", { name: "Catppuccin Mocha" }).click();
    await expect(page.getByRole("radio", { name: "Catppuccin Mocha" })).toHaveAttribute("aria-checked", "true");
    expect(await rootTheme(page)).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.theme"))).toBeNull();
    await expect(page.locator("#app")).toHaveCSS("background-color", MOCHA_SURFACE);

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    expect(await rootTheme(page)).toBeNull();
  } finally { await server.dispose(); }
});

test("density moves spacing and bars while the control floors hold", async ({ page }) => {
  const fixture = await toolServer();
  try {
    await openProject(page, fixture.server.url, fixture.project);
    await startAgent(page, "smoke");
    await typePrompt(page, "show tool details");
    const firstTool = page.locator("#app [data-role='row-tool']").first();
    await expect(firstTool).toBeVisible({ timeout: 20_000 });

    const measure = async () => page.evaluate(() => {
      const tool = document.querySelector("#app [data-role='row-tool']") as HTMLElement;
      const card = document.querySelector("#running-region [data-role='running-card']") as HTMLElement;
      const toggle = tool.querySelector("[data-role='tool-toggle']") as HTMLElement;
      const header = document.querySelector("#shell-header") as HTMLElement;
      const iconButton = document.querySelector("#files-toggle") as HTMLElement;
      return {
        density: (document.getElementById("app") as HTMLElement).dataset.density,
        toolPadding: getComputedStyle(tool).paddingTop,
        cardPadding: getComputedStyle(card).paddingTop,
        toggleHeight: toggle.getBoundingClientRect().height,
        headerHeight: header.getBoundingClientRect().height,
        iconButtonHeight: iconButton.getBoundingClientRect().height,
      };
    });

    const compact = await measure();
    expect(compact.density, "no stored choice means compact").toBe("compact");
    expect(compact.toolPadding).toBe("0px");
    expect(compact.cardPadding).toBe("8px");
    expect(compact.toggleHeight).toBeGreaterThanOrEqual(32);
    expect(compact.headerHeight).toBe(44);
    expect(compact.iconButtonHeight).toBeGreaterThanOrEqual(32);

    await openSettings(page);
    await page.getByRole("radio", { name: "Comfortable" }).click();
    await expect(page.getByRole("radio", { name: "Comfortable" })).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.density"))).toBe("comfortable");

    const comfortable = await measure();
    expect(comfortable.density).toBe("comfortable");
    expect(comfortable.toolPadding).toBe("4px");
    expect(comfortable.cardPadding).toBe("12px");
    expect(comfortable.toggleHeight).toBeGreaterThanOrEqual(32);
    expect(comfortable.headerHeight).toBe(48);
    expect(comfortable.iconButtonHeight).toBeGreaterThanOrEqual(32);

    await page.getByRole("radio", { name: /^Dense/ }).click();
    const dense = await measure();
    expect(dense.density).toBe("dense");
    expect(dense.toolPadding).toBe("0px");
    expect(dense.cardPadding).toBe("4px");
    expect(dense.toggleHeight).toBeGreaterThanOrEqual(24);
    expect(dense.toggleHeight).toBeLessThan(compact.toggleHeight);
    expect(dense.headerHeight).toBe(36);
    expect(dense.iconButtonHeight).toBeGreaterThanOrEqual(32);

    // Extra dense: rows and controls are one text line high, the empty message box too.
    await page.getByRole("radio", { name: /^Extra dense/ }).click();
    const extra = await measure();
    expect(extra.toggleHeight).toBeGreaterThanOrEqual(18);
    expect(extra.toggleHeight).toBeLessThanOrEqual(20);
    expect(extra.headerHeight).toBe(24);
    await expect.poll(() => page.locator(".composer textarea").evaluate(node => node.getBoundingClientRect().height)).toBeLessThanOrEqual(22);
    await page.getByRole("radio", { name: /^Dense/ }).click();
    await expect.poll(() => page.locator(".composer textarea").evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(52);

    // The choice is per browser and survives a reload.
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(page.locator("#app")).toHaveAttribute("data-density", "dense");
  } finally { await fixture.server.dispose(); }
});

/** Visible controls with their box, in document order. */
const controls = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll<HTMLElement>("button, select, textarea, input:not([type=checkbox], [type=radio]), [role=treeitem], [role=option]")]
    .filter(node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
    .map(node => ({ name: node.id || node.dataset.role || node.className || node.tagName, height: node.getBoundingClientRect().height })));

/** One surface in all densities: nothing hidden, no small control, no sideways scroll, no header overlap. */
async function checkSurface(page: Page, label: string, surface: string): Promise<void> {
  const seen: Record<string, Awaited<ReturnType<typeof controls>>> = {};
  for (const density of ["compact", "extra-dense", "dense", "comfortable"]) {
    await page.evaluate(value => { document.getElementById("app")!.dataset.density = value; }, density);
    // The message box takes its new height in a resize observer.
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    seen[density] = await controls(page);
    const layout = await page.evaluate(() => {
      const head = document.getElementById("chat-region-head");
      const body = document.getElementById("chat-body");
      const shown = head !== null && body !== null && head.checkVisibility() && body.checkVisibility();
      const lowest = shown ? Math.max(...[...head.querySelectorAll("button")].filter(node => node.checkVisibility()).map(node => node.getBoundingClientRect().bottom)) : 0;
      // Text that ends in "…". Paths and names may; the words of a row's summary may not.
      const cut = [...document.querySelectorAll<HTMLElement>(".tool-run-content, .thought-label, .card-state, .permission-title, .acp-chip, button")]
        .filter(node => node.checkVisibility() && !node.matches(".sr-only, .card-main, .project-switcher") && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== "visible")
        .map(node => node.id || node.className);
      return { cut, sideways: document.documentElement.scrollWidth - innerWidth, overlap: shown ? lowest - body.getBoundingClientRect().top : 0 };
    });
    expect(layout.sideways, `${surface} ${density}: sideways scroll`).toBeLessThanOrEqual(0);
    expect(layout.cut, `${surface} ${density}: cut-off text`).toEqual([]);
    expect(layout.overlap, `${surface} ${density}: chat actions over the transcript`).toBeLessThanOrEqual(0);
    if (process.env.ACP_DENSITY_SHOTS) await page.screenshot({ path: `${process.env.ACP_DENSITY_SHOTS}/${label}-${surface}-${density}.png` });
  }
  for (const density of ["extra-dense", "dense"]) {
    expect(seen[density]!.map(c => c.name), `${surface} ${density}: same controls`).toEqual(seen.compact!.map(c => c.name));
    // Extra dense with a mouse: a control is as high as a text line.
    const floor = density === "extra-dense" && label === "desktop" ? 18 : 24;
    // Controls under 24px in Compact are links inside a sentence; they follow its text.
    for (const [index, control] of seen[density]!.entries()) {
      if (seen.compact![index]!.height >= 24) expect.soft(control.height, `${surface} ${density}: ${control.name}`).toBeGreaterThanOrEqual(floor - 0.01);
    }
  }
}

for (const [label, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]] as const) {
  test(`every surface follows the density switch without small targets or sideways scroll (${label})`, async ({ page }) => {
    test.setTimeout(90_000);
    const fixture = await toolServer();
    try {
      await page.setViewportSize(viewport);
      // No fade in progress while the controls are listed.
      await page.emulateMedia({ reducedMotion: "reduce" });
      const check = (surface: string): Promise<void> => checkSurface(page, label, surface);
      await openProject(page, fixture.server.url, fixture.project);
      await check("start");
      await startAgent(page, "smoke");
      await typePrompt(page, "show tool details");
      // Finished calls fold into a group; measure after that.
      await expect(page.locator("#app .tool-run-summary").first()).toBeVisible({ timeout: 20_000 });
      await expect(page.locator(".composer [data-role='composer-btn'][data-action='send']")).toBeVisible();
      await check("chat");
      for (const name of ["Projects", "Settings", "Agent definitions", "Diagnostics"] as const) {
        if (name === "Projects" && label === "desktop") await page.locator("#projects-toggle").click();
        else await clickHeaderMenu(page, name);
        await expect(page.locator("#shell-drawer")).toBeVisible();
        await check(name.split(" ")[0]!.toLowerCase());
        await page.locator("#shell-drawer-close").click();
        await expect(page.locator("#shell-drawer")).toBeHidden();
      }
      await page.keyboard.press("Control+k");
      await expect(page.locator(".palette")).toBeVisible();
      await check("palette");
      await page.locator("#palette-input").fill("reset");
      await page.keyboard.press("Enter");
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await check("reset");
      await page.keyboard.press("Escape");
      await openLauncher(page);
      await expect(page.locator("[data-role='launcher']")).toBeVisible();
      await check("launcher");
      await page.locator(label === "phone" ? "#strip-files" : "#files-toggle").click();
      await expect(page.locator("#files-region .files-state-action")).toBeVisible();
      await check("files");
    } finally { await fixture.server.dispose(); }
  });

  test(`permission and question cards follow the density switch (${label})`, async ({ page }) => {
    const server = await agentServer({
      configPrefix: "acp-density-cards-",
      projectPrefix: "acp-density-cards-project-",
      scriptArgs: ["--port", "0", "--elicit", "form,url"],
      agents: [
        { key: "smoke", displayName: "Permission Agent", args: [SMOKE_AGENT] },
        { key: "ask", displayName: "Question Agent", args: [join(process.cwd(), "test/browser/webapp/support/elicitationSmokeAgent.ts")] },
      ],
    });
    try {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openProject(page, server.server.url, server.project);
      for (const [agent, prompt, role] of [["smoke", "please permission", "permission-card"], ["ask", "please elicit form", "elicitation-card"]] as const) {
        await startAgent(page, agent);
        await typePrompt(page, prompt);
        await expect(page.locator(`#app [data-role='${role}']`).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
        await checkSurface(page, label, role);
      }
    } finally { await server.server.dispose(); }
  });
}

test("Dense drops corners, shadows and motion but keeps a visible selection", async ({ page }) => {
  const fixture = await toolServer();
  try {
    await page.addInitScript(() => localStorage.setItem("schaltpult.density", "dense"));
    await openProject(page, fixture.server.url, fixture.project);
    await startAgent(page, "smoke");
    await expect(page.locator("#shell-header")).toHaveCSS("box-shadow", /^(none|rgba\(0, 0, 0, 0\) 0px 0px 0px 0px)$/);
    const card = page.locator("#running-region [data-role='running-card']").first();
    await expect(card).toHaveCSS("border-top-left-radius", "0px");
    await page.keyboard.press("Control+k");
    const palette = page.locator(".palette");
    await expect(palette).toBeVisible();
    // The palette is outside #app; it follows the switch too.
    await expect(palette).toHaveCSS("border-top-left-radius", "0px");
    await expect(palette).toHaveCSS("animation-duration", "0s");
    await expect(palette.locator(".palette-option[aria-selected='true']")).toHaveCSS("outline-style", "solid");
  } finally { await fixture.server.dispose(); }
});

test("changing density with the transcript at its end keeps it at the end", async ({ page }) => {
  const fixture = await toolServer();
  try {
    await page.setViewportSize({ width: 1280, height: 400 });
    await openProject(page, fixture.server.url, fixture.project);
    await startAgent(page, "smoke");
    await typePrompt(page, "show tool details");
    await expect(page.locator("#app .tool-run-summary").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(".composer [data-role='composer-btn'][data-action='send']")).toBeVisible();
    const timeline = page.locator("#app [data-role='timeline']");
    await expect.poll(() => timeline.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
    await timeline.evaluate(el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event("scroll")); });
    await expect.poll(() => timeline.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(1);
    await openSettings(page);
    await page.getByRole("radio", { name: "Comfortable" }).click();
    await expect.poll(() => timeline.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(1);
  } finally { await fixture.server.dispose(); }
});

test("a grown message box does not move a reader who opened tools at the end of the chat", async ({ page }) => {
  const fixture = await toolServer();
  try {
    await page.setViewportSize({ width: 1280, height: 450 });
    await openProject(page, fixture.server.url, fixture.project);
    await startAgent(page, "smoke");
    await typePrompt(page, "show tool details");
    const summary = page.locator("#app .tool-run-summary").last();
    await expect(summary).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(".composer [data-role='composer-btn'][data-action='send']")).toBeVisible();
    const timeline = page.locator("#app [data-role='timeline']");
    const gap = () => timeline.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
    await timeline.evaluate(el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event("scroll")); });
    await expect.poll(gap).toBeLessThanOrEqual(1);
    await summary.click();
    await expect.poll(gap).toBeGreaterThan(40);
    const { top, height } = await timeline.evaluate(el => ({ top: el.scrollTop, height: el.clientHeight }));
    await page.locator("textarea[data-role='composer-input']").fill("a\nb\nc\nd\ne\nf");
    await expect.poll(() => timeline.evaluate(el => el.clientHeight)).toBeLessThan(height);
    // Two frames: the resize is observed and any follow would have happened.
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    expect(await timeline.evaluate(el => el.scrollTop)).toBe(top);
  } finally { await fixture.server.dispose(); }
});
