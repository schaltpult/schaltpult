// R2-4 (F14, F21): the composer polish in a real browser — one focus ring on
// the card, no "Context unavailable" chip before the first report, host-named
// session-control prefixes, an always-visible key hint and the slash card inside
// the composer column. Real server + real Chromium + the stdio smoke agent.
import { expect, type Locator, type Page } from "@playwright/test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRenderer } from "../support/rendererHarness.js";
import { startServerWith, test } from "./support/serverHarness";
import { openChat as openChatShared } from "./support/openChat";
import { decodePng, inkRows } from "./support/inkPixels";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


async function composerServer(): Promise<{ url: string; project: string; dispose(): Promise<void> }> {
  const configDir = await mkdtemp(join(tmpdir(), "acp-round2-composer-config-"));
  const markerPath = join(configDir, "smoke-marker.log");
  await writeFile(join(configDir, "agents.json"), JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Smoke Agent",
      env: { SMOKE_MARKER: markerPath, SMOKE_OPTIONS: "1", SMOKE_COMMANDS: "plan,review" },
    },
  }), "utf8");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-round2-composer-project-")));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: join(configDir, "agents.json") } });
  return {
    url: server.url,
    project,
    dispose: async () => {
      await server.dispose().catch(() => {});
      await rm(project, { recursive: true, force: true }).catch(() => {});
      await rm(configDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

const composer = (page: Page) => page.locator("#app textarea[data-role='composer-input']");
const card = (page: Page) => page.locator("#app .composer");
const footer = (page: Page) => page.locator("#app [data-role='ctx-footer']");

async function openFixture(page: Page, fixture: { url: string; project: string }): Promise<void> {
  await openChatShared(page, fixture.url, fixture.project);
  await expect(composer(page)).toBeEnabled({ timeout: 20_000 });
}

test("composer polish: one card ring, hidden unknown context, labelled controls and an always-visible hint", async ({ page }) => {
  const fixture = await composerServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openFixture(page, fixture);

    // F14: the unknown context sentence is for assistive tech only.
    await expect(footer(page)).toHaveText("Context unavailable");
    await expect(footer(page)).toHaveCSS("position", "absolute");

    // F14: one focus ring, on the card — the field draws none of its own.
    await expect(card(page)).toHaveCSS("outline-style", "none");
    await composer(page).focus();
    await expect(card(page)).toHaveCSS("outline-style", "solid");
    await expect(composer(page)).toHaveCSS("outline-style", "none");

    // The key hint stays visible through focus, typing and blur.
    const hint = page.locator("#app .composer-key-hint");
    await expect(hint).toBeVisible();
    await composer(page).fill("draft");
    await expect(hint).toBeVisible();
    await composer(page).fill("");
    await expect(hint).toBeVisible();
    await composer(page).blur();
    await expect(hint).toBeVisible();

    // A first prompt is what creates the session and its option set.
    await composer(page).fill("establish session");
    await composer(page).press("Enter");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 1." })).toHaveCount(1, { timeout: 20_000 });
    await expect(page.locator("#app .status-controls .session-control-group")).toHaveCount(2, { timeout: 20_000 });
    const edges = await page.evaluate(() => {
      const row = document.querySelector("#app .row.md") as HTMLElement;
      const card = document.querySelector("#app .composer") as HTMLElement;
      return { rowRight: row.getBoundingClientRect().right, cardRight: card.getBoundingClientRect().right };
    });
    expect(edges.cardRight, "the composer's right edge aligns with transcript content").toBeCloseTo(edges.rowRight, 0);

    // F14: every visible session control carries the host's own short name.
    const labels = page.locator("#app .session-control-group .session-control-label");
    await expect(labels.filter({ hasText: "Model" })).toBeVisible();
    await expect(labels.filter({ hasText: "Thought" })).toBeVisible();
    const opener = page.locator("#app [data-role='options-opener']");
    await expect(opener).toHaveAttribute("aria-label", "Session options");
    expect((await opener.getAttribute("title"))?.length ?? 0, "the icon opener carries a tooltip").toBeGreaterThan(0);
    expect(errors, errors.join("\n")).toEqual([]);
  } finally {
    await fixture.dispose();
  }
});

test("composer polish: the context chip appears after the first usage report", async ({ page }) => {
  const fixture = await composerServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openFixture(page, fixture);
    await expect(footer(page)).toHaveCSS("position", "absolute");

    await composer(page).fill("usage please");
    await composer(page).press("Enter");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 1." })).toHaveCount(1, { timeout: 20_000 });
    await expect(footer(page)).toHaveAttribute("data-state", "available", { timeout: 20_000 });
    await expect(footer(page)).toHaveCSS("position", "static");
    await expect(footer(page)).toContainText("Context");
    expect(errors, errors.join("\n")).toEqual([]);
  } finally {
    await fixture.dispose();
  }
});

test("composer polish: the slash card sits on the composer column", async ({ page }) => {
  const fixture = await composerServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openFixture(page, fixture);
    // Commands are announced with the first prompt; settle it before typing.
    await composer(page).fill("establish session");
    await composer(page).press("Enter");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 1." })).toHaveCount(1, { timeout: 20_000 });
    await expect(page.locator("#app .status-controls .session-control-group")).toHaveCount(2, { timeout: 20_000 });
    await expect(page.locator(".composer-reason")).toHaveText("", { timeout: 20_000 });

    await composer(page).fill("/");
    const popup = page.locator("#app [data-role='slash-popup']");
    await expect(popup).toBeVisible({ timeout: 10_000 });
    await expect(popup.locator(".slash-name").first()).toHaveText("/plan");
    const family = await popup.locator(".slash-name").first()
      .evaluate(el => getComputedStyle(el).fontFamily.toLowerCase());
    expect(family).toContain("mono");

    const [cardBox, popupBox] = await Promise.all([card(page).boundingBox(), popup.boundingBox()]);
    expect(cardBox).not.toBeNull();
    expect(popupBox).not.toBeNull();
    expect(popupBox!.x).toBeCloseTo(cardBox!.x, 0);
    expect(popupBox!.width).toBeCloseTo(cardBox!.width, 0);
    expect(errors, errors.join("\n")).toEqual([]);
  } finally {
    await fixture.dispose();
  }
});

/** Bottom ink rows of a group's label and its picker's value text. */
async function measureLabelAndValueBaseline(group: Locator): Promise<{ label: number; value: number }> {
  const label = group.locator(".session-control-label");
  const input = group.locator(".model-picker-input");
  const groupBox = (await group.boundingBox())!;
  const labelBox = (await label.boundingBox())!;
  const inputBox = (await input.boundingBox())!;
  const inset = await input.evaluate(el => {
    const style = getComputedStyle(el);
    return Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.borderLeftWidth);
  });
  const raster = decodePng(await group.screenshot());
  const labelInk = inkRows(raster, groupBox, {
    x: labelBox.x,
    y: groupBox.y,
    width: labelBox.width,
    height: groupBox.height,
  });
  const valueInk = inkRows(raster, groupBox, {
    x: inputBox.x + inset,
    y: groupBox.y,
    width: inputBox.width - inset * 2,
    height: groupBox.height,
  });
  return { label: labelInk.max, value: valueInk.max };
}

test("composer polish: label and picker value baselines line up in the browser token map", async ({ page }) => {
  const fixture = await composerServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openFixture(page, fixture);
    await composer(page).fill("establish session");
    await composer(page).press("Enter");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 1." })).toHaveCount(1, { timeout: 20_000 });
    await expect(page.locator("#app .status-controls .session-control-group")).toHaveCount(2, { timeout: 20_000 });
    await page.evaluate(() => document.fonts.ready);
    const group = page.locator("#app .status-controls .session-control-group").filter({
      has: page.locator(".session-control-label", { hasText: "Model" }),
    });
    await expect(group.locator(".model-picker-input")).toHaveValue("Model One");
    const baseline = await measureLabelAndValueBaseline(group);
    expect(baseline.value, `label baseline row ${baseline.label} vs value baseline row ${baseline.value}`)
      .toBe(baseline.label);
    expect(errors, errors.join("\n")).toEqual([]);
  } finally {
    await fixture.dispose();
  }
});

test("composer polish: label and picker value baselines line up in the VS Code panel token map", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1000, height: 600 } });
  const r = await openRenderer(context);
  try {
    await r.page.addStyleTag({ content: `:root {
      --vscode-font-family: system-ui, sans-serif;
      --vscode-foreground: #cccccc;
      --vscode-descriptionForeground: #9d9d9d;
      --vscode-panel-background: #1e1e1e;
      --vscode-editor-background: #1e1e1e;
      --vscode-editorWidget-background: #252526;
      --vscode-input-background: #3c3c3c;
      --vscode-input-foreground: #cccccc;
      --vscode-dropdown-background: #3c3c3c;
      --vscode-dropdown-foreground: #cccccc;
      --vscode-panel-border: #333333;
      --vscode-focusBorder: #007fd4;
      --vscode-button-background: #007acc;
      --vscode-button-foreground: #ffffff;
      --vscode-button-hoverBackground: #0062a3;
      --vscode-list-hoverBackground: #2a2d2e;
      --vscode-list-activeSelectionBackground: #04395e;
      --vscode-list-activeSelectionForeground: #ffffff;
    }` });
    await r.showChat({
      chatId: "c1",
      bannerTitle: "agent",
      sessionOptions: {
        source: "configOptions",
        options: [
          {
            id: "mode", name: "Mode", category: "mode", currentValue: "ask",
            values: [{ value: "ask", label: "Ask" }, { value: "code", label: "Code" }],
          },
          {
            id: "model", name: "Model", category: "model", currentValue: "ask",
            values: [{ value: "ask", label: "Ask" }, { value: "son", label: "Sonnet 4.5" }],
          },
        ],
      },
    });
    const group = r.page.locator("[data-role='status-bar'] .session-control-group").filter({
      has: r.page.locator(".session-control-label", { hasText: "Model" }),
    });
    await expect(group.locator(".model-picker-input")).toHaveValue("Ask");
    await r.page.evaluate(() => document.fonts.ready);
    const baseline = await measureLabelAndValueBaseline(group);
    expect(baseline.value, `label baseline row ${baseline.label} vs value baseline row ${baseline.value}`)
      .toBe(baseline.label);
    expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
  } finally {
    await context.close();
  }
});
