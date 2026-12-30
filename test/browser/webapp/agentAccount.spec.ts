// The agent account on a real page with the real server and the v2 fake agent: the
// card offered before any request fails, the account in the View menu, sign-out.

import { expect } from "@playwright/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { registerTempDir, test } from "./support/serverHarness";
import { typePrompt } from "./support/composer";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

test("a signed-out agent offers sign-in at once; the View menu shows the account and signs out after a question", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-account-config-",
    projectPrefix: "acp-account-project-",
    cleanup: true,
    agents: [{
      key: "v2", displayName: "V2 Agent", protocol: "v2",
      args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")],
      env: { ACP_V2_AGENT_CHILD: "1", V2_AGENT_AUTH: "1", V2_AGENT_AUTH_STATUS: "1" },
    }],
  });
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const card = page.locator("[data-role='auth-card']");
    const viewMenu = page.getByRole("button", { name: /^View/ });
    const account = page.locator("[data-role='account-group']");

    // Closing the offered card leaves the chat; the menu brings it back.
    await expect(card).toContainText("Agent login");
    await card.getByRole("button", { name: "Cancel sign-in" }).click();
    await expect(card).toHaveCount(0);
    await viewMenu.click();
    await expect(account).toContainText("Not signed in");
    await account.getByRole("menuitem", { name: "Sign in to the agent…" }).click();
    await card.getByRole("button", { name: "Agent login" }).click();
    await expect(card).toHaveCount(0);

    await viewMenu.click();
    await expect(account).toContainText("Demo Plan (me@example.com)");
    await account.getByRole("menuitem", { name: "Sign out of the agent…" }).click();
    await expect(account.getByRole("menuitem", { name: "Stay signed in" })).toBeFocused();
    if (process.env.ACCOUNT_SHOT !== undefined) await page.screenshot({ path: process.env.ACCOUNT_SHOT });
    await account.getByRole("menuitem", { name: "Sign out", exact: true }).click();
    await expect(page.getByText("Signed out of the agent.").first()).toBeVisible();
    await viewMenu.click();
    await expect(account).toContainText("Not signed in");
    await expect(card).toHaveCount(0);
  } finally {
    await ctx.dispose();
  }
});

test("an agent that lists no method says to sign in with its own tool; Reconnect picks the sign-in up", async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-account-login-"));
  registerTempDir(dir);
  const login = join(dir, "login");
  const ctx = await agentServer({
    configPrefix: "acp-account-config-",
    projectPrefix: "acp-account-project-",
    cleanup: true,
    agents: [{
      key: "v2", displayName: "V2 Agent", protocol: "v2",
      args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")],
      env: { ACP_V2_AGENT_CHILD: "1", V2_AGENT_AUTH_STATUS: "1", V2_AGENT_AUTH_FILE: login },
    }],
  });
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const card = page.locator("[data-role='auth-card']");
    const viewMenu = page.getByRole("button", { name: /^View/ });
    const account = page.locator("[data-role='account-group']");
    const reconnect = card.getByRole("button", { name: "Reconnect the agent" });
    await expect(card).toContainText("own command-line tool");
    if (process.env.MANUAL_SHOT !== undefined) await page.screenshot({ path: process.env.MANUAL_SHOT });
    await card.getByRole("button", { name: "Dismiss sign-in" }).click();
    await expect(card).toHaveCount(0);
    await viewMenu.click();
    await account.getByRole("menuitem", { name: "Sign in to the agent…" }).click();

    // Still signed out: the new connection asks again.
    await reconnect.click();
    await expect(card).toHaveCount(0);
    await expect(reconnect).toBeVisible();

    writeFileSync(login, "");
    await reconnect.click();
    await expect(card).toHaveCount(0);
    await viewMenu.click();
    await expect(account).toContainText("Demo Plan (me@example.com)");
    await page.keyboard.press("Escape");
    await typePrompt(page, "hello there");
    await expect(page.locator("#app [data-role='row-user']", { hasText: "hello there" })).toHaveCount(1);
  } finally {
    await ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
