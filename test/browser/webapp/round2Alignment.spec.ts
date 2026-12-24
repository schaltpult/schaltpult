// R2 alignment follow-up: the refreshed chrome's left edges. The header
// brand shares the rail heading's inset (the switcher's name on phones, where the brand is hidden), the composer's queue rows
// share the field's text line, a card's first-level agent rows start their
// chevron on the content edge, and an agent's sessions share its icon column. Geometry only —
// the rules are layout, not taste. Real server + real Chromium.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer, startServerWith, test } from "./support/serverHarness";
import { openChat, openProject } from "./support/openChat";
import { agentRow, sessionRows, startHistoryServer } from "./support/historyServer";

const RECEIPT_AGENT = join(process.cwd(), "test/browser/webapp/support/receiptSmokeAgent.ts");
const SUBAGENT_AGENT = join(process.cwd(), "test/browser/webapp/support/subagentSmokeAgent.ts");

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");

/** A real agent that announces a depth-1 running branch plus one root idle group. */
async function subagentServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-align-subagent-"));
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-align-subagent-project-")));
  await writeFile(join(configDir, "agents.json"), JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SUBAGENT_AGENT],
      displayName: "Subagent Agent",
      env: { SUB_MARKER: join(configDir, "marker.log"), UPLOAD_MARKER: join(configDir, "marker.log"), UPLOAD_RELEASE: join(configDir, "release") },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: join(configDir, "agents.json") } });
  return {
    server,
    project,
    dispose: async (): Promise<void> => {
      await server.dispose();
      await rm(configDir, { recursive: true, force: true }).catch(() => {});
      await rm(project, { recursive: true, force: true }).catch(() => {});
    },
  };
}

async function receiptServer(): Promise<{ url: string; project: string; markerLines(): Promise<string[]>; dispose(): Promise<void> }> {
  const configDir = await mkdtemp(join(tmpdir(), "acp-align-config-"));
  const markerPath = join(configDir, "marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-align-project-")));
  await writeFile(join(configDir, "agents.json"), JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [RECEIPT_AGENT],
      displayName: "Receipt Agent",
      env: { SMOKE_MARKER: markerPath, SMOKE_RELEASE: join(configDir, "release") },
    },
  }), "utf8");
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: join(configDir, "agents.json") } });
  return {
    url: server.url,
    project,
    markerLines: async () => {
      try { return (await readFile(markerPath, "utf8")).split("\n").filter(line => line.length > 0); } catch { return []; }
    },
    dispose: async () => {
      await server.dispose().catch(() => {});
      await rm(project, { recursive: true, force: true }).catch(() => {});
      await rm(configDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

const promptStarts = async (ctx: { markerLines(): Promise<string[]> }): Promise<string[]> =>
  (await ctx.markerLines()).filter(line => line.startsWith("prompt-start:"));

test("the header brand shares the Agents heading's left edge", async ({ page }) => {
  const server = await startServer();
  const project = await mkdtemp(join(tmpdir(), "acp-align-project-"));
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url);
    await openProject(page, server.url, project);
    const edges = await page.evaluate(() => {
      const left = (selector: string): number => {
        const el = document.querySelector<HTMLElement>(selector);
        if (el === null) throw new Error(`missing ${selector}`);
        return el.getBoundingClientRect().x;
      };
      return { heading: left("#agents-heading"), brand: left("#shell-identity .brand-mark") };
    });
    expect(edges.brand, "the mark sits on the rail heading's content line").toBe(edges.heading);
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
    await expect(composer(page)).toBeEnabled({ timeout: 30_000 });
    await composer(page).fill("hold first");
    await composer(page).press("Enter");
    await expect.poll(async () => promptStarts(ctx)).toEqual(["prompt-start:hold first"]);
    await composer(page).fill("second queued message");
    await composer(page).press("Enter");
    await expect(page.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(1);

    const geometry = await page.evaluate(() => {
      const required = <T extends HTMLElement>(selector: string): T => {
        const el = document.querySelector<T>(selector);
        if (el === null) throw new Error(`missing ${selector}`);
        return el;
      };
      const field = required<HTMLTextAreaElement>("textarea[data-role='composer-input']");
      const fieldBox = field.getBoundingClientRect();
      const style = getComputedStyle(field);
      const stripStyle = getComputedStyle(required<HTMLElement>("[data-role='queue-preview']"));
      return {
        fieldTextLeft: fieldBox.x + Number.parseFloat(style.paddingLeft),
        fieldTextRight: fieldBox.right - Number.parseFloat(style.paddingRight),
        queueTitleLeft: required<HTMLElement>(".queue-preview-title").getBoundingClientRect().x,
        queueTextLeft: required<HTMLElement>(".queue-text").getBoundingClientRect().x,
        queueRemoveRight: required<HTMLElement>(".queue-remove").getBoundingClientRect().right,
        stripBorderTop: stripStyle.borderTopWidth,
        stripBorderLeft: stripStyle.borderLeftWidth,
        stripBorderRight: stripStyle.borderRightWidth,
        stripBorderBottom: stripStyle.borderBottomWidth,
      };
    });
    // The composer card owns the top border; the strip only draws one bottom divider.
    expect(geometry.stripBorderTop, "the queue strip draws no second top border").toBe("0px");
    expect(geometry.stripBorderLeft, "the queue strip draws no left border").toBe("0px");
    expect(geometry.stripBorderRight, "the queue strip draws no right border").toBe("0px");
    expect(geometry.stripBorderBottom, "the queue strip draws one bottom divider").toBe("1px");
    expect(geometry.queueTitleLeft, "the Queued title follows the field's text line").toBe(geometry.fieldTextLeft);
    expect(geometry.queueTextLeft, "queue previews follow the field's text line").toBe(geometry.fieldTextLeft);
    expect(geometry.queueRemoveRight, "the remove control follows the field's right text edge").toBe(geometry.fieldTextRight);
  } finally {
    await ctx.dispose();
  }
});

test("a card's first-level agent rows and idle chevron align on the content edge", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await subagentServer();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, ctx.server.url, ctx.project);
    const card = page.locator("#running-region .card").first();
    await expect(card.locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });
    await composer(page).fill("child:many:6");
    await composer(page).press("Enter");
    const planner = card.locator(".child-row", { has: page.locator(".child-title", { hasText: /^Planner$/ }) });
    const group = card.locator(".child-row", { has: page.locator(".child-title", { hasText: /^Inactive subagents \(1\)$/ }) });
    await expect(planner).toBeVisible({ timeout: 30_000 });
    await expect(group).toBeVisible();

    const content = await card.locator(".card-title").boundingBox();
    const activeLine = await planner.locator(".child-row-main").boundingBox();
    const groupLabel = await group.locator(".child-title").boundingBox();
    const groupChevron = await group.locator(".child-row-disclosure").boundingBox();
    expect(content).not.toBeNull();
    expect(activeLine).not.toBeNull();
    expect(groupLabel).not.toBeNull();
    expect(groupChevron).not.toBeNull();
    expect(activeLine!.x, "the active row starts on the card's content edge").toBe(content!.x);
    expect(groupChevron!.x, "the idle chevron starts on the card's content edge").toBe(content!.x);
    expect(groupChevron!.width, "the chevron is the Agents pane's 16px box").toBe(16);
    expect(groupLabel!.x, "the label follows the chevron by the pane's 4px gap")
      .toBe(content!.x + groupChevron!.width + 4);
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

    const geometry = await page.evaluate(() => {
      const agent = document.querySelector<HTMLElement>("#agents-region .agents-row.agents-agent")!;
      const session = document.querySelector<HTMLElement>("#agents-region .agents-row.agents-session")!;
      const x = (el: Element): number => el.getBoundingClientRect().x;
      return {
        agentIcon: x(agent.querySelector(".row-icon:not([hidden])")!),
        sessionIcon: x(session.querySelector(".row-icon")!),
        agentLabel: x(agent.querySelector(".row-label")!),
        sessionLabel: x(session.querySelector(".row-label")!),
      };
    });
    expect(geometry.sessionIcon, "the session icon follows the agent icon").toBe(geometry.agentIcon);
    expect(geometry.sessionLabel, "the session label follows the agent label").toBe(geometry.agentLabel);
    expect(geometry.sessionIcon, "the icon stays left of the agent name").toBeLessThan(geometry.agentLabel);
  } finally {
    await ctx.dispose();
  }
});
