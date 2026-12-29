// R2 alignment follow-up: the refreshed chrome's left edges. The header
// brand shares the rail heading's inset (the switcher's name on phones, where the brand is hidden), the composer's queue rows
// share the field's text line, a card's first-level agent rows start their
// chevron on the content edge, and an agent's sessions share its icon column. Geometry only —
// the rules are layout, not taste. Real server + real Chromium.
import { READY } from "../support/copy.js";
import { RECEIPT_AGENT_NAME } from "../support/agents.js";
import { expect } from "@playwright/test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { startServer, test, tempDir } from "./support/serverHarness";
import { openChat, openProject } from "./support/openChat";
import { agentServer } from "./support/agentServer";
import { startSubagentServer } from "./support/subagentServer";
import { agentRow, sessionRows } from "./support/agentsRegion";
import { startHistoryServer } from "./support/historyFixture";
import { box, edgeX } from "./support/geometry";
import { composer } from "./support/composer";
import { MEDIUM } from "./support/timeouts";

const RECEIPT_AGENT = join(process.cwd(), "test/browser/webapp/support/receiptSmokeAgent.ts");


/** A real agent that announces a depth-1 running branch plus one root idle group. */
const subagentServer = () => startSubagentServer({ prefix: "acp-align-subagent", release: true });

async function receiptServer(): Promise<{ url: string; project: string; markerLines(): Promise<string[]>; dispose(): Promise<void> }> {
  const ctx = await agentServer({
    configPrefix: "acp-align-config-",
    projectPrefix: "acp-align-project-",
    marker: { fileName: "marker.log", envName: "SMOKE_MARKER" },
    gate: { fileName: "release", envName: "SMOKE_RELEASE" },
    agents: [{ key: "smoke", displayName: RECEIPT_AGENT_NAME, args: [RECEIPT_AGENT] }],
  });
  return { url: ctx.server.url, project: ctx.project, markerLines: ctx.markerLines, dispose: ctx.dispose };
}

const promptStarts = async (ctx: { markerLines(): Promise<string[]> }): Promise<string[]> =>
  (await ctx.markerLines()).filter(line => line.startsWith("prompt-start:"));

test("the header brand shares the Agents heading's left edge", async ({ page }) => {
  const server = await startServer();
  const project = await tempDir("acp-align-project-");
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url);
    await openProject(page, server.url, project);
    const heading = await edgeX(page, "#agents-heading");
    const brand = await edgeX(page, "#shell-identity .brand-mark");
    expect(brand, "the mark sits on the rail heading's content line").toBe(heading);
  } finally {
    await rm(project, { recursive: true, force: true }).catch(() => {});
    await server.dispose();
  }
});

test("queue rows share the composer field's text line on both sides", async ({ page }) => {
  const ctx = await receiptServer();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.url, ctx.project);
    // A wide window opens the chat sidebar; this spec reads the strip above the composer.
    await page.keyboard.press("Alt+i");
    await expect(composer(page)).toBeEnabled({ timeout: 30_000 });
    await composer(page).fill("hold first");
    await composer(page).press("Enter");
    await expect.poll(async () => promptStarts(ctx)).toEqual(["prompt-start:hold first"]);
    await composer(page).fill("second queued message");
    await composer(page).press("Enter");
    await expect(page.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(1);

    const fieldBox = await box(page, "textarea[data-role='composer-input']");
    const queueRemove = await box(page, ".queue-remove");
    const style = await page.evaluate(() => {
      const field = document.querySelector<HTMLTextAreaElement>("textarea[data-role='composer-input']")!;
      const stripStyle = getComputedStyle(document.querySelector<HTMLElement>("[data-role='queue-preview']")!);
      const fieldStyle = getComputedStyle(field);
      return {
        paddingLeft: Number.parseFloat(fieldStyle.paddingLeft),
        paddingRight: Number.parseFloat(fieldStyle.paddingRight),
        stripBorderTop: stripStyle.borderTopWidth,
        stripBorderLeft: stripStyle.borderLeftWidth,
        stripBorderRight: stripStyle.borderRightWidth,
        stripBorderBottom: stripStyle.borderBottomWidth,
      };
    });
    const fieldTextLeft = fieldBox.x + style.paddingLeft;
    const fieldTextRight = fieldBox.x + fieldBox.width - style.paddingRight;
    const queueTitleLeft = await edgeX(page, ".queue-preview-title");
    const queueTextLeft = await edgeX(page, ".queue-text");
    const queueRemoveRight = queueRemove.x + queueRemove.width;
    // The composer card owns the top border; the strip only draws one bottom divider.
    expect(style.stripBorderTop, "the queue strip draws no second top border").toBe("0px");
    expect(style.stripBorderLeft, "the queue strip draws no left border").toBe("0px");
    expect(style.stripBorderRight, "the queue strip draws no right border").toBe("0px");
    expect(style.stripBorderBottom, "the queue strip draws one bottom divider").toBe("1px");
    expect(queueTitleLeft, "the Queued title follows the field's text line").toBe(fieldTextLeft);
    expect(queueTextLeft, "queue previews follow the field's text line").toBe(fieldTextLeft);
    expect(queueRemoveRight, "the remove control follows the field's right text edge").toBe(fieldTextRight);
  } finally {
    await ctx.dispose();
  }
});

test("a card's first-level agent rows and idle chevron align on the content edge", async ({ page }) => {
  test.setTimeout(MEDIUM);
  const ctx = await subagentServer();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.server.url, ctx.project);
    const card = page.locator("#running-region [data-role='running-card']").first();
    await expect(card.locator("[data-role='card-state']")).toHaveText(READY, { timeout: 30_000 });
    await composer(page).fill("child:many:6");
    await composer(page).press("Enter");
    const planner = card.locator("[data-role='child-row']", { has: page.locator("[data-role='child-title']", { hasText: /^Planner$/ }) });
    const group = card.locator("[data-role='child-row']", { has: page.locator("[data-role='child-title']", { hasText: /^Inactive subagents \(1\)$/ }) });
    await expect(planner).toBeVisible({ timeout: 30_000 });
    await expect(group).toBeVisible();

    const content = await card.locator("[data-role='card-title']").boundingBox();
    const activeLine = await planner.locator("[data-role='child-row-main']").boundingBox();
    const groupLabel = await group.locator("[data-role='child-title']").boundingBox();
    const groupChevron = await group.locator("[data-role='child-row-disclosure']").boundingBox();
    expect(content).not.toBeNull();
    expect(activeLine).not.toBeNull();
    expect(groupLabel).not.toBeNull();
    expect(groupChevron).not.toBeNull();
    expect(activeLine!.x, "the active row starts on the card's content edge").toBe(content!.x);
    expect(groupChevron!.x, "the idle chevron starts on the card's content edge").toBe(content!.x);
    expect(groupChevron!.width, "the chevron is the Agents pane's 16px box").toBe(16);
    expect(groupLabel!.x, "the label follows the chevron by the pane's 4px gap")
      .toBe(content!.x + groupChevron!.width + 4);
    const state = await planner.locator("[data-role='child-state']").boundingBox();
    expect(state).not.toBeNull();
    expect(state!.x + state!.width, "the status ends on the row's right edge")
      .toBeCloseTo(activeLine!.x + activeLine!.width, 0);
  } finally {
    await ctx.dispose();
  }
});

test("agent rows and their sessions share one icon column and one label edge", async ({ page }) => {
  const ctx = await startHistoryServer({ env: { HISTORY_SESSIONS: "3" } });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.server.url, ctx.project);
    await agentRow(page).click();
    await expect(sessionRows(page)).toHaveCount(2);

    const geometry = {
      agentIcon: await edgeX(page, "#agents-region [data-role='agents-row'][data-kind='agent'] .row-icon:not([hidden])"),
      sessionIcon: await edgeX(page, "#agents-region [data-role='agents-row'][data-kind='session'] .row-icon"),
      agentLabel: await edgeX(page, "#agents-region [data-role='agents-row'][data-kind='agent'] [data-role='row-label']"),
      sessionLabel: await edgeX(page, "#agents-region [data-role='agents-row'][data-kind='session'] [data-role='row-label']"),
    };
    expect(geometry.sessionIcon, "the session icon follows the agent icon").toBe(geometry.agentIcon);
    expect(geometry.sessionLabel, "the session label follows the agent label").toBe(geometry.agentLabel);
    expect(geometry.sessionIcon, "the icon stays left of the agent name").toBeLessThan(geometry.agentLabel);
  } finally {
    await ctx.dispose();
  }
});
