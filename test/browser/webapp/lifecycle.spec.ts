// 40-15-02 (LIFE-01/02, T-40-32/33): the server — not the browser — owns
// process lifetime. Closing the last page drops only the connection lease; the
// chat, its request and its process survive and are re-presented to a fresh
// tab. Server shutdown retires every acquired owner and reports truthfully.
import { expect } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat as openChatShared, openProject } from "./support/openChat";
import { test } from "./support/serverHarness";

const DIAG_AGENT = join(process.cwd(), "test/support/diagnosticsAgent.ts");

const diagServer = () => agentServer({
  configPrefix: "acp-life-",
  projectPrefix: "acp-life-project-",
  cleanup: false,
  marker: { fileName: "marker.log", envName: "DIAG_MARKER" },
  agents: [{ key: "diag", displayName: "Lifecycle Agent", args: [DIAG_AGENT] }],
});

const composer = (page: import("@playwright/test").Page) => page.locator("textarea[data-role='composer-input']");

async function startChat(page: import("@playwright/test").Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project, "diag");
  await expect(composer(page)).toBeEnabled();
}

test("closing the last page drops only the lease; the in-flight work survives and is re-presented", async ({ page, context }) => {
  const ctx = await diagServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await startChat(page, ctx);
    await composer(page).fill("hold this work");
    await composer(page).press("Enter");
    await expect(async () => {
      expect(await ctx.markerLines()).toContain("holding");
    }).toPass();
    const origin = new URL(ctx.server.url).origin;
    await page.close();

    // A fresh tab of the same session rejoins the SAME runtime: one agent,
    // one request, the transcript intact.
    const second = await context.newPage();
    second.on("pageerror", error => errors.push(error.message));
    await second.goto(origin);
    await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
    // A fresh tab either restores the live chat directly or selects the
    // existing project — both re-present the same server-owned runtime.
    if (await second.locator("#app [data-role='timeline']").count() === 0) {
      await openProject(second, origin, ctx.project);
    }
    await expect(second.locator("#app [data-role='timeline']")).toContainText("hold this work");
    const lines = await ctx.markerLines();
    expect(lines.filter(line => line === "agent-started")).toHaveLength(1);
    expect(lines.filter(line => line === "session-new")).toHaveLength(1);
    expect(ctx.server.stderr().filter(line => /standalone ports: spawned agent/.test(line))).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("server shutdown retires every acquired owner and reports a confirmed result", async ({ page }) => {
  const ctx = await diagServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await startChat(page, ctx);
    await composer(page).fill("hold until shutdown");
    await composer(page).press("Enter");
    await expect(async () => {
      expect(await ctx.markerLines()).toContain("holding");
    }).toPass();
    const pidLine = (await ctx.markerLines()).find(line => line.startsWith("pid:"));
    const agentPid = Number(pidLine?.slice("pid:".length));
    expect(Number.isInteger(agentPid)).toBe(true);
    expect(() => process.kill(agentPid, 0)).not.toThrow();

    process.kill(ctx.server.pid, "SIGTERM");
    await ctx.server.exited;

    // The real acquisition inventory was drained: the agent process is gone.
    expect(() => process.kill(agentPid, 0)).toThrow(/ESRCH/);
    const shutdownLine = ctx.server.stderr().find(line => line.startsWith("shutdown:"));
    expect(shutdownLine).toBeDefined();
    const result = JSON.parse(shutdownLine!.slice("shutdown:".length)) as { confirmed?: boolean };
    expect(result.confirmed).toBe(true);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
