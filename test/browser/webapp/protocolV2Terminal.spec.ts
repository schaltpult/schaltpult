// V6: display terminals end-to-end in real Chromium — a streamed command
// transcript with its exit status, and the Stop round-trip through
// terminal/cancel. The real v2 fake agent is spawned with `protocol: "v2"`;
// nothing is intercepted.

import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { send } from "./support/composer";

const V2_AGENT = join(process.cwd(), "test/support/v2Agent.ts");

const v2Server = () => agentServer({
  configPrefix: "acp-v2t-config-",
  projectPrefix: "acp-v2t-project-",
  cleanup: true,
  agents: [{
    key: "v2",
    displayName: "V2 Agent",
    args: ["--no-warnings", V2_AGENT],
    protocol: "v2",
    env: { ACP_V2_AGENT_CHILD: "1" },
  }],
});

const action = (page: Page) => page.locator("[data-role='composer-btn']");

test("a v2 command streams a sanitized transcript and reports exit 0 (V6)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please terminal");
    const row = page.locator("#app .row.tool", { hasText: "Run tests" }).first();
    await expect(row).toHaveCount(1);
    await row.locator(".tool-toggle").click();
    await expect(row.locator(".tool-terminal-command")).toHaveText("$ cargo test");
    await expect(row.locator(".tool-terminal-cwd")).toHaveText("/workspace/project");
    const output = row.locator(".tool-terminal-output");
    await expect(output).toContainText("running 2 tests");
    await expect(output).toContainText("test one ok");
    await expect(output).toContainText("progress 100%");
    await expect(output).not.toContainText("progress 10%");
    await expect(output).not.toContainText("\u001b");
    await expect(row.locator(".tool-terminal-status")).toHaveText(/Exited with code 0/);
    await expect(row.locator(".tool-cancel-item")).toHaveCount(0);
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("Stop round-trips terminal/cancel and the agent reports the signal (V6)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please terminal-cancel");
    const row = page.locator("#app .row.tool", { hasText: "Run a long command" }).first();
    await expect(row).toHaveCount(1);
    await row.locator(".tool-toggle").click();
    await expect(row.locator(".tool-terminal-output")).toContainText("working...");
    const stop = row.locator(".tool-cancel-item");
    await expect(stop).toHaveCount(1);
    await stop.click();
    // The click is only a request; the exit status is the agent's report.
    await expect(row.locator(".tool-terminal-status")).toHaveText(/Exited with signal SIGTERM/, { timeout: 10_000 });
    await expect(row.locator(".tool-cancel-item")).toHaveCount(0);
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
