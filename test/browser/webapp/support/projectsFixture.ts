// Shared project-surface fixture: the smoke agent server and the small page
// helpers the project specs share.
import { execFileSync } from "node:child_process";
import { expect, type Page } from "@playwright/test";
import { agentServer } from "./agentServer";
import { launchAgent, openProject } from "./openChat";
import { SMOKE_AGENT } from "../../../support/smokeAgents.js";
import { SMOKE_AGENT_NAME } from "../../support/agents.js";

export const smokeServer = () => agentServer({
  configPrefix: "acp-launch-",
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [{ key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT] }],
});

export async function selectProject(page: Page, dir: string): Promise<string> {
  await openProject(page, page.url(), dir);
  return (await page.locator("#app").getAttribute("data-project"))!;
}

export async function launchChat(page: Page): Promise<void> {
  await launchAgent(page, "smoke");
  await page.locator("#app .consent .btn-primary").click();
  await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
  await expect(page.locator("#stop-chat")).toBeVisible();
}

export function spawnCount(server: { stderr(): string[] }): number {
  return server.stderr().filter(line => /standalone ports: spawned agent/.test(line)).length;
}

/** Real children of the server process — the smoke agents it owns. */
export function childPidsOf(pid: number): number[] {
  try {
    return execFileSync("ps", ["-o", "pid=", "--ppid", String(pid)], { encoding: "utf8" })
      .split("\n").map(line => line.trim()).filter(line => line.length > 0).map(Number);
  } catch { return []; }
}
