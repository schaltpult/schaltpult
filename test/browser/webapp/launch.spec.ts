// 40-10-01 RED: consent-to-real-ACP tracer. A selected project spawns zero
// agents until an exact displayed agent definition identity is granted; granting starts
// one real stdio agent (installedSmokeAgent), initializes it with the
// truthful browser client profile and mounts the shared provisional chat
// with zero session/new. Decline and identity change leave state unchanged.
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect } from "@playwright/test";
import { chooseUrl, launchAgent, openProject } from "./support/openChat";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu } from "./support/headerMenu";
import { settleWindow } from "../support/waits.js";


async function smokeServer(args: string[]) {
  const ctx = await agentServer({
    configPrefix: "acp-launch-",
    projectPrefix: "acp-project-",
    marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
    agents: [{ key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT, ...args] }],
  });
  const writeConfig = async (argv: string[]) => {
    // env joins the agent definition and its consent identity; the marker file is
    // the test's real-fs evidence of agent lifecycle RPCs.
    await writeFile(ctx.configPath, JSON.stringify({
      smoke: { command: process.execPath, args: [SMOKE_AGENT, ...argv], displayName: SMOKE_AGENT_NAME, env: { SMOKE_MARKER: join(ctx.configDir, "smoke-marker.log") } },
    }));
  };
  return { ...ctx, writeConfig };
}

async function selectProject(page: import("@playwright/test").Page, dir: string): Promise<string> {
  await openProject(page, page.url(), dir);
  return (await page.locator("#app").getAttribute("data-project"))!;
}

/** Real server stderr, watched for spawn/initialize/session-new markers. */
async function stderrLines(server: { stderr(): string[] }, pattern: RegExp): Promise<string[]> {
  return server.stderr().filter(line => pattern.test(line));
}

test("selected project without grant spawns zero agents; no chat surface appears", async ({ page }) => {
  const ctx = await smokeServer(["--flag", "value with space"]);
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await selectProject(page, ctx.project);
    // Cookie + selection alone confer no launch authority: no consent card,
    // no chat mount, and the real server process logged no spawn.
    await expect(page.locator("#app .consent")).toHaveCount(0);
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(0);
    await settleWindow(page, 300, "project selection spawns no agent");
    expect(await stderrLines(ctx.server, /standalone ports: spawned agent/)).toEqual([]);
    expect(await ctx.markerLines()).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("agent definition click shows the shared consent card with the exact escaped argv, cwd and privilege warning", async ({ page }) => {
  const ctx = await smokeServer(["--flag", "value with <b>html</b> & \"quotes\"", "second"]);
  try {
    await page.goto(ctx.server.url);
    await selectProject(page, ctx.project);
    await launchAgent(page, "smoke");
    const card = page.locator("#app .consent");
    await expect(card).toHaveCount(1);
    await expect(card.locator(".btn-primary")).toHaveText("Accept");
    await expect(card.locator(".btn-secondary")).toHaveText("Decline");
    // agent name + command + canonical cwd + OS-privilege warning
    await expect(card).toContainText(SMOKE_AGENT_NAME);
    await expect(card).toContainText(`command: ${process.execPath}`);
    await expect(card).toContainText(ctx.project);
    await expect(card).toContainText("local code");
    // collapsed exact one-argument-per-line count
    await expect(card.locator("summary")).toHaveText("Show launch arguments (4)");
    const values = card.locator(".argv-value");
    await expect(values).toHaveCount(4);
    await expect(values.nth(0)).toHaveText(SMOKE_AGENT);
    await expect(values.nth(1)).toHaveText("--flag");
    await expect(values.nth(2)).toHaveText('value with <b>html</b> & "quotes"');
    // values are escaped text, never markup
    expect(await card.locator(".consent-argv-list").innerHTML()).not.toContain("<b>html</b><");
    // nothing spawned yet: consent precedes any process/initialize
    await settleWindow(page, 300, "showing consent spawns no agent");
    expect(await stderrLines(ctx.server, /standalone ports: spawned agent|smoke: initialize/)).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("declining consent spawns nothing and leaves the unrelated state unchanged", async ({ page }) => {
  const ctx = await smokeServer(["--x"]);
  try {
    await page.goto(ctx.server.url);
    await selectProject(page, ctx.project);
    await launchAgent(page, "smoke");
    await page.locator("#app .consent .btn-secondary").click();
    // back to a startable (welcome) view — no chat mount, no consent card
    await expect(page.locator("#app .consent")).toHaveCount(0);
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(0);
    await settleWindow(page, 300, "declining consent spawns no agent");
    expect(await stderrLines(ctx.server, /standalone ports: spawned agent/)).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("granting the exact displayed identity starts one real agent and a provisional chat with zero session/new", async ({ page }) => {
  const ctx = await smokeServer(["--trace"]);
  try {
    await page.goto(ctx.server.url);
    await selectProject(page, ctx.project);
    await launchAgent(page, "smoke");
    await page.locator("#app .consent .btn-primary").click();
    // one real stdio agent: exactly one spawn, one initialize — and the
    // provisional chat performs zero session/new until first use.
    await expect(async () => {
      expect(await stderrLines(ctx.server, /standalone ports: spawned agent/)).toHaveLength(1);
    }).toPass();
    await expect(async () => {
      const lines = await ctx.markerLines();
      expect(lines).toContain("initialize");
      expect(lines).not.toContain("session-new");
    }).toPass();
    // shared chat mount with an empty provisional transcript
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    // the agent's real initialize marker streams in as an honest stderr row
    await expect(page.locator("#app [data-role='timeline'] .row.stderr", { hasText: "smoke: initialize" })).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
  } finally { await ctx.dispose(); }
});

test("two views of one project cannot spawn two agents from the launcher", async ({ page, context }) => {
  // 40-A1: the phase delivers ONE provisional chat per project. The lock is
  // project-scoped, so whichever accept wins, exactly one agent starts and
  // both views land on that same chat.
  const ctx = await smokeServer([]);
  const other = await context.newPage();
  try {
    for (const view of [page, other]) {
      await view.goto(chooseUrl(ctx.server.url));
      await expect(view.locator("#app")).toHaveAttribute("data-state", "authorized");
      await selectProject(view, ctx.project);
    }
    await Promise.all([
      launchAgent(page, "smoke"),
      launchAgent(other, "smoke"),
    ]);
    await expect(page.locator("#app .consent")).toHaveCount(1);
    await expect(other.locator("#app .consent")).toHaveCount(1);
    await Promise.all([
      page.locator("#app .consent .btn-primary").click(),
      other.locator("#app .consent .btn-primary").click(),
    ]);

    // 47-03: concurrent same-agent launches are serialized — one process, one
    // chat. The losing view is told the agent is already starting; it never
    // spawns a second agent or fabricates a second transcript.
    await expect(async () => {
      expect(await ctx.markerLines()).toContain("agent-started");
    }).toPass();
    await settleWindow(page, 500, "concurrent launch spawns no second agent");
    expect((await ctx.markerLines()).filter(line => line === "agent-started")).toHaveLength(1);
    expect(await stderrLines(ctx.server, /standalone ports: spawned agent/)).toHaveLength(1);
    await expect(async () => {
      const live = await Promise.all([page, other].map(view => view.locator("#stop-chat").isVisible()));
      expect(live.filter(Boolean)).toHaveLength(1);
    }).toPass({ timeout: 15_000 });
    const winner = (await page.locator("#stop-chat").isVisible()) ? page : other;
    await expect(winner.locator("#stop-chat")).toBeVisible();
    const loser = winner === page ? other : page;
    // the loser never gains a live chat of its own; its consent card is settled
    await expect(loser.locator("#stop-chat")).toBeHidden();
    await expect(loser.locator("#app .consent")).toHaveCount(0);
  } finally { await ctx.dispose(); }
});

test("an identity change between display and grant withdraws consent and spawns nothing", async ({ page }) => {
  const ctx = await smokeServer(["--original"]);
  try {
    await page.goto(ctx.server.url);
    await selectProject(page, ctx.project);
    await launchAgent(page, "smoke");
    await expect(page.locator("#app .consent")).toHaveCount(1);
    // the effective catalog changes under the displayed card through the live
    // management path (the durable resolver loads a hand-edited file only at
    // startup, so a mid-run write is not an effective-catalog change)
    await clickHeaderMenu(page, "Agent definitions");
    await expect(page.locator("#configuration-panel")).toBeVisible();
    await page.locator("#configuration-agent-definitions li.configuration-row[data-agent-definition='smoke'] [data-role='configuration-edit']").click();
    const editedArgs = page.locator("#configuration-args textarea.arg-input");
    await expect(editedArgs).toHaveCount(2);
    await editedArgs.nth(1).fill("--changed");
    await page.locator("#configuration-save").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "saved");
    await page.locator("#shell-drawer-close").click();
    await page.locator("#app .consent .btn-primary").click();
    await expect(page.locator("#app .consent")).toHaveCount(0);
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(0);
    await settleWindow(page, 300, "withdrawn consent spawns no agent");
    expect(await stderrLines(ctx.server, /standalone ports: spawned agent/)).toEqual([]);
  } finally { await ctx.dispose(); }
});
