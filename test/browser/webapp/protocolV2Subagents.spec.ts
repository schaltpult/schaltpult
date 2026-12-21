// V7: subagents on ACP v2 in real Chromium through the built standalone server
// and the real v2 fake agent (test/support/v2Agent.ts, spawned with
// `protocol: "v2"`). The child is announced on the parent's v2 stream, streams
// its own session, asks a permission and answers the host's child cancel — no
// route, socket or agent behaviour is intercepted.
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { send } from "./support/composer";

const V2_AGENT = join(process.cwd(), "test/support/v2Agent.ts");

const v2Server = () => agentServer({
  configPrefix: "acp-v2-subagents-config-",
  projectPrefix: "acp-v2-subagents-project-",
  cleanup: true,
  agents: [{
    key: "v2",
    displayName: "V2 Agent",
    // Node's typeless-package warning would surface as an agent stderr row.
    args: ["--no-warnings", V2_AGENT],
    protocol: "v2",
    env: { ACP_V2_AGENT_CHILD: "1" },
  }],
});

const card = (page: Page) => page.locator("#running-region .card").first();
const childRow = (page: Page) =>
  card(page).locator(".child-row[data-child-id]").filter({ has: page.locator(".child-title", { hasText: "Researcher" }) });
const rowState = (page: Page) => childRow(page).locator(".child-state");
const designation = (page: Page) => page.locator("[data-role='child-designation']");
const childTimeline = (page: Page) => page.locator("[data-role='timeline'][aria-label='Subagent conversation']");
const rootTimeline = (page: Page) => page.locator("[data-role='timeline']").first();
const cancelControl = (page: Page) => page.locator("[data-role='child-cancel']");
const confirmStop = (page: Page) => page.locator(".child-cancel-confirm-stop");

async function openChild(page: Page): Promise<void> {
  await expect(childRow(page)).toBeVisible({ timeout: 30_000 });
  await childRow(page).locator(".child-row-main").click();
  await expect(designation(page)).toHaveText("Subagent · Researcher", { timeout: 20_000 });
}

async function backToRoot(page: Page): Promise<void> {
  await page.locator("[data-role='child-breadcrumb'] .crumb").first().click();
  await expect(designation(page)).toHaveCount(0, { timeout: 20_000 });
}

test("a v2 child appears in the strip, streams in its own tab and answers its permission (V7)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "subagents");
    await openChild(page);
    await expect(childTimeline(page)).toContainText("child research", { timeout: 20_000 });
    // The child's request is a real card owned by the child transcript.
    const permission = childTimeline(page).locator(".permission-card").filter({ hasText: "Child permission" }).first();
    await expect(permission).toBeVisible({ timeout: 20_000 });
    await permission.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(childTimeline(page)).toContainText("child permission answered", { timeout: 20_000 });
    await backToRoot(page);
    await expect(rowState(page)).toHaveText("Idle · finished", { timeout: 20_000 });
    // The directed message is a session-message row on the root transcript.
    await expect(rootTimeline(page).locator(".row.directed", { hasText: "To Researcher" })).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("Cancel current work on a v2 child sends one cancel and confirms from its idle cancelled (V7)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "subagents-hold");
    await expect(rowState(page)).toHaveText("Running", { timeout: 30_000 });
    await openChild(page);
    await expect(cancelControl(page)).toHaveText("Cancel current work", { timeout: 20_000 });
    await cancelControl(page).click();
    await expect(confirmStop(page)).toBeVisible();
    await confirmStop(page).click();
    // The agent only reports the child idle(cancelled) after receiving
    // session/cancel for the child's own session id.
    await expect(childTimeline(page)).toContainText("child stopped", { timeout: 20_000 });
    await backToRoot(page);
    await expect(rowState(page)).toHaveText("Idle · cancelled", { timeout: 20_000 });
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
