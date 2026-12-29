// R2-8 (F22): wording and icons. Files stops sharing the folder glyph with
// Projects, Duplicate gains a label where the chat head has room, the
// first-load empty state names one action, and the Diagnostics filter is
// sentence case. Real server + real Chromium.
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect, type Page } from "@playwright/test";
import { ICON_SHAPES } from "../../../src/webview/icons";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu } from "./support/headerMenu";


const wordingServer = () => agentServer({
  configPrefix: "acp-r2-wording-",
  projectPrefix: "acp-r2-wording-project-",
  cleanup: false,
  agents: [{ key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT] }],
});

type Ctx = Awaited<ReturnType<typeof wordingServer>>;

/** The drawing data of every path under `selector`, in document order. */
const pathData = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll(nodes => nodes.map(node => node.getAttribute("d")));

const drawingOf = (name: keyof typeof ICON_SHAPES) =>
  ICON_SHAPES[name].map(([, attrs]) => attrs.d ?? null);

test("Files and Projects carry different icons in the header and the narrow strip", async ({ page }) => {
  const ctx: Ctx = await wordingServer();
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");

    const headerFiles = await pathData(page, "#files-toggle svg path");
    expect(headerFiles).toEqual(drawingOf("folder-tree"));
    expect(await pathData(page, "#strip-files svg path")).toEqual(drawingOf("folder-tree"));
    // Projects keeps its own glyph; the two no longer read as one control.
    expect(await pathData(page, "#strip-projects svg path")).toEqual(drawingOf("folder-open"));
    expect(headerFiles).not.toEqual(await pathData(page, "#strip-projects svg path"));
    // The header's project switcher is a chevron, never a second folder.
    expect(await pathData(page, "#projects-toggle svg path")).toEqual(drawingOf("chevron-down"));

    // Round 3: the start page leads with recent projects and the inline
    // open-folder form; the old Choose a project button is gone.
    const empty = page.locator("[data-role='chat-empty']");
    await expect(empty).toBeVisible();
    await expect(empty.locator(".acp-empty-title")).toHaveText("No project selected");
    await expect(empty.getByRole("button", { name: "Choose a project", exact: true })).toHaveCount(0);
    await expect(empty.getByRole("button", { name: "Manage projects", exact: true })).toBeVisible();
    await expect(empty.getByPlaceholder("Absolute path, e.g. /home/you/code/my-project")).toBeVisible();
  } finally { await ctx.dispose(); }
});

test("Duplicate is labelled at 1440, icon-only at 601 and in the mobile chat menu at 600; the Diagnostics filter is sentence case", async ({ page }) => {
  const ctx: Ctx = await wordingServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await page.setViewportSize({ width: 1440, height: 900 });
    const duplicate = page.locator("#duplicate-tab");
    const label = duplicate.locator(".duplicate-label");
    await expect(duplicate).toBeVisible();
    await expect(label).toBeVisible();
    await expect(label).toHaveText("Duplicate");
    await expect(duplicate).toHaveAttribute("aria-label", "Duplicate tab");
    await expect(duplicate).toHaveAttribute("title", "Duplicate tab");

    // A wide window with a narrow chat head stays icon-only too.
    await page.setViewportSize({ width: 1024, height: 900 });
    await expect(duplicate).toBeVisible();
    await expect(label).toBeHidden();

    await page.setViewportSize({ width: 601, height: 900 });
    await expect(duplicate).toBeVisible();
    await expect(label).toBeHidden();
    // The icon-only form keeps the exact accessible name.
    await expect(page.getByRole("button", { name: "Duplicate tab", exact: true })).toBeVisible();

    // At ≤600 the individual head actions fold into the chat-head menu.
    await page.setViewportSize({ width: 600, height: 900 });
    await expect(duplicate).toBeHidden();
    await page.locator("#chat-head-more").click();
    await expect(page.locator("#chat-head-menu").getByRole("menuitem", { name: "Duplicate", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#chat-head-menu")).toBeHidden();

    await page.setViewportSize({ width: 1440, height: 900 });
    await clickHeaderMenu(page, "Diagnostics");
    await expect(page.locator("#diagnostics")).toBeVisible();
    const filter = page.locator("[data-role='diagnostics-filter-bar']");
    await expect(filter).toBeVisible({ timeout: 20_000 });
    await expect(filter.locator("[data-filter='all']")).toHaveText("All");
    await expect(filter.locator("[data-filter='errors']")).toHaveText("Errors");
    await expect(filter.locator("[data-filter='stderr']")).toHaveText("Stderr");
    await expect(filter.locator("[data-filter='lifecycle']")).toHaveText("Lifecycle");
  } finally { await ctx.dispose(); }
});
