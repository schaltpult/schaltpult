// "This chat" beside the conversation, in one column with Files.
import { expect } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { send } from "./support/composer";
import { joinRunningRoot, openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

const scripted = (env: Record<string, string> = {}) => agentServer({
  configPrefix: "acp-side-config-", projectPrefix: "acp-side-project-", cleanup: true,
  agents: [{
    key: "v2", displayName: "V2 Agent", protocol: "v2",
    args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")], env: { ACP_V2_AGENT_CHILD: "1", ...env },
  }],
});

test("the right column opens by default on a wide window and shows the plan and running work", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(page.locator("#chat-sidebar")).toBeHidden(); // no conversation yet
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const sidebar = page.locator("#chat-sidebar");
    await expect(sidebar).toBeVisible();
    await expect(page.locator("#chat-sidebar-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(sidebar).toContainText("The agent has reported no context use");

    await send(page, "please plans");
    await expect(sidebar.locator("[data-section='plan']")).toContainText("Notes");
    await send(page, "please background-list");
    const running = sidebar.locator("[data-section='running']");
    await expect(running.locator("li")).toHaveCount(2);

    // A click leads to the row, unfolded.
    await running.getByRole("button", { name: /^npm run dev/ }).click();
    const terminal = page.locator("#app [data-role='row-tool'] .tool-terminal", { hasText: "npm run dev" });
    await expect(terminal).toBeInViewport();
    await running.getByRole("button", { name: "Stop npm run dev" }).click();
    await expect(running.locator("li")).toHaveCount(1);

    // The two tabs share the column.
    await page.locator("#right-tab-files").click();
    await expect(sidebar).toBeHidden();
    await expect(page.locator("#files-tree")).toBeVisible();
    await expect(page.locator("#files-tree-state")).toHaveAttribute("data-outcome", "empty"); // the folder was asked for
    await expect(page.locator("#right-tab-files")).toBeFocused();
    await expect(page.locator("#files-toggle")).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("ArrowLeft");
    await expect(sidebar).toBeVisible();
    await expect(page.locator("#files-tree")).toBeHidden();

    await page.reload();
    await expect(running.locator("li")).toHaveCount(1);
    await expect(sidebar).toBeVisible(); // the stored open returns
    await page.keyboard.press("Alt+i");
    await expect(sidebar).toBeHidden();
    await page.reload();
    await expect(sidebar).toBeVisible(); // a wide window opens it again without a stored choice
    await expect(page.locator("#app [data-role='composer-input']")).toBeVisible();
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.reload();
    await expect(sidebar).toBeHidden();
    await expect(page.locator("#app [data-role='composer-input']")).toBeVisible();
  } finally {
    await ctx.dispose();
  }
});

test("in a narrow window it is a drawer, and a subagent opens from it", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 420, height: 800 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await send(page, "subagents-hold");
    await expect(page.locator("#running-region [data-role='child-row']")).toHaveCount(1);
    const sidebar = page.locator("#chat-sidebar");
    await expect(sidebar).toBeHidden();
    await page.locator("#chat-head-more").click();
    await page.getByRole("menuitem", { name: "This chat" }).click();
    await expect(page.locator("#shell-drawer-title")).toHaveText("This chat");
    await sidebar.getByRole("button", { name: /^Researcher/ }).click();
    await expect(sidebar).toBeHidden();
    await expect(page.locator("#app .child-designation")).toContainText("Researcher");
    await page.keyboard.press("Alt+i");
    await expect(sidebar.locator(".chat-sidebar-title")).toContainText("Researcher");
    await page.keyboard.press("Alt+i");
    await expect(sidebar).toBeHidden();
  } finally {
    await ctx.dispose();
  }
});

test("what waits to be sent stands in the sidebar instead of above the message box", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await send(page, "cancel-inserted");
    await expect(page.locator("#app")).toContainText("Working until stopped");
    const queue = async (text: string) => { await page.locator("#app [data-role='composer-input']").fill(text); await page.keyboard.press("Enter"); };
    await queue("later");
    await queue("and this");
    const strip = page.locator("#app [data-role='queue-preview']");
    const queued = page.locator("#chat-sidebar [data-section='queue']");
    await expect(queued).toContainText("later");
    await expect(queued).toContainText("2 queued");
    await expect(strip).toBeHidden();
    await page.keyboard.press("Alt+i");
    await expect(strip).toContainText("later");
    await page.keyboard.press("Alt+i");
    await expect(strip).toBeHidden();
    await queued.getByRole("button", { name: "Remove: later" }).click();
    await expect(queued.locator("li")).toHaveCount(1);
    await expect(queued).toContainText("and this");
    await expect(queued.locator("button:focus, button:focus-visible")).toHaveCount(1);
    await queued.getByRole("button", { name: /^Clear all/ }).click();
    await expect(queued).toHaveCount(0);
    await expect(strip).toBeHidden();
  } finally {
    await ctx.dispose();
  }
});

test("folds sections from the mouse and keyboard, keeps focus, and remembers them across a reload", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const sidebar = page.locator("#chat-sidebar");
    await expect(sidebar).toBeVisible();
    await expect(sidebar.locator("[data-section]")).toHaveCount(0);

    await send(page, "please plans");
    const plan = sidebar.locator("[data-section='plan']");
    await expect(plan).toContainText("Notes");
    const planToggle = plan.getByRole("button", { name: "Plan", exact: true });
    await expect(planToggle).toHaveAttribute("aria-expanded", "true");
    await expect(plan.locator("h3 button")).toHaveCount(1);
    const controls = await planToggle.getAttribute("aria-controls");
    await expect(plan.locator(`#${controls}`)).toBeVisible();

    await send(page, "please background-list");
    const running = sidebar.locator("[data-section='running']");
    await expect(running.locator("li")).toHaveCount(2);
    const runningToggle = running.getByRole("button", { name: "Running", exact: true });

    // Mouse: the body goes, heading and fact stay, focus stays on the toggle.
    await planToggle.click();
    await expect(planToggle).toHaveAttribute("aria-expanded", "false");
    await expect(plan.locator(".chat-sidebar-body")).toBeHidden();
    await expect(planToggle).toBeFocused();
    await expect(plan).toContainText("Plan");

    // Keyboard: Enter folds, Space unfolds, Enter folds again.
    await runningToggle.focus();
    await page.keyboard.press("Enter");
    await expect(runningToggle).toHaveAttribute("aria-expanded", "false");
    await expect(running.locator(".chat-sidebar-body")).toBeHidden();
    await expect(runningToggle).toBeFocused();
    await page.keyboard.press("Space");
    await expect(runningToggle).toHaveAttribute("aria-expanded", "true");
    await expect(running.locator("li")).toHaveCount(2);
    await page.keyboard.press("Enter");
    await expect(runningToggle).toHaveAttribute("aria-expanded", "false");

    for (const section of await sidebar.locator("[data-section]").all()) {
      await expect(section.locator("h3 button")).toHaveAttribute("aria-expanded", "false");
      await expect(section.locator(".chat-sidebar-body")).toBeHidden();
    }
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.folds"))).toBe(JSON.stringify(["plan", "running"]));

    await page.reload();
    await expect(sidebar).toBeVisible();
    await expect(planToggle).toHaveAttribute("aria-expanded", "false");
    await expect(runningToggle).toHaveAttribute("aria-expanded", "false");
    await expect(sidebar.locator("[data-section='plan'] .chat-sidebar-body")).toBeHidden();

    await planToggle.click();
    await expect(planToggle).toHaveAttribute("aria-expanded", "true");
    await page.reload();
    await expect(sidebar).toBeVisible();
    await expect(planToggle).toHaveAttribute("aria-expanded", "true");
    await expect(runningToggle).toHaveAttribute("aria-expanded", "false");
  } finally {
    await ctx.dispose();
  }
});

test("folds queued messages above the message box once, with working buttons", async ({ page }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await send(page, "cancel-inserted");
    await expect(page.locator("#app")).toContainText("Working until stopped");
    const queue = async (text: string): Promise<void> => {
      await page.locator("#app [data-role='composer-input']").fill(text);
      await page.keyboard.press("Enter");
    };
    await queue("later");
    await queue("and this");
    const sidebar = page.locator("#chat-sidebar");
    const queueSection = sidebar.locator("[data-section='queue']");
    await expect(queueSection).toContainText("later");
    await expect(queueSection).toContainText("2 queued");
    const strip = page.locator("#app [data-role='queue-preview']");
    await expect(strip).toBeHidden();
    const visibleText = (): Promise<string> => page.locator("#app").innerText();

    const toggle = queueSection.getByRole("button", { name: "Queued", exact: true });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(queueSection.locator(".chat-sidebar-body")).toBeHidden();
    await expect(strip).toBeVisible();
    await expect(strip).toContainText("later");
    await expect(strip).toContainText("and this");
    expect((await visibleText()).split("later").length - 1).toBe(1);

    await strip.locator(".queue-remove").first().click();
    await expect(queueSection).toContainText("1 queued");
    await expect(strip).not.toContainText("later");
    await expect(strip).toContainText("and this");
    expect((await visibleText()).split("and this").length - 1).toBe(1);

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(strip).toBeHidden();
    await expect(queueSection).toContainText("and this");
    expect((await visibleText()).split("and this").length - 1).toBe(1);
    await queueSection.getByRole("button", { name: /^Clear all/ }).click();
    await expect(queueSection).toHaveCount(0);
    await expect(strip).toBeHidden();
  } finally {
    await ctx.dispose();
  }
});

test("a held message while Queued is folded is shown once above the message box", async ({ page }) => {
  const ctx = await scripted();
  try {
    // The composer sends at once; the wire frame carries the past time that makes the row held.
    await page.routeWebSocket(/\/api\/stream$/, ws => {
      const server = ws.connectToServer();
      ws.onMessage(message => {
        const text = typeof message === "string" ? message : message.toString("utf8");
        let outgoing = text;
        try {
          const frame = JSON.parse(text) as Record<string, unknown>;
          if (frame.command === "chat/send" && frame.text === "held later") {
            frame.sendAt = Date.now() - 3_600_000;
            outgoing = JSON.stringify(frame);
          }
        } catch { /* non-JSON is forwarded as is */ }
        server.send(outgoing);
      });
    });
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const input = page.locator("#app [data-role='composer-input']");
    await expect(input).toBeEnabled();
    await input.fill("held later");
    await input.press("Enter");
    const sidebar = page.locator("#chat-sidebar");
    const queueSection = sidebar.locator("[data-section='queue']");
    await expect(queueSection).toContainText("held later", { timeout: 15_000 });
    await expect(queueSection).toContainText("Not sent", { timeout: 15_000 });
    const strip = page.locator("#app [data-role='queue-preview']");
    await expect(strip).toBeHidden();
    const toggle = queueSection.getByRole("button", { name: "Queued", exact: true });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(queueSection).toContainText("Held");
    await expect(queueSection.locator(".chat-sidebar-body")).toBeHidden();
    await expect(strip).toBeVisible();
    await expect(strip).toContainText("held later");
    expect((await page.locator("#app").innerText()).split("held later").length - 1).toBe(1);
    await strip.getByRole("button", { name: /Remove scheduled message 1 of 1/ }).click();
    await expect(page.locator("#chat-sidebar [data-section='queue']")).toHaveCount(0);
    await expect(strip).not.toContainText("held later");
  } finally {
    await ctx.dispose();
  }
});

test("a limit warning shows on the folded Plan usage heading", async ({ page }) => {
  const quota = {
    pools: [{ poolId: "plan", label: "Plan", meters: [{ meterId: "five_hour", label: "5-hour limit", usedPercent: 85, status: "warning" }] }],
  };
  const ctx = await scripted({ V2_AGENT_QUOTA: JSON.stringify(quota) });
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const section = page.locator("#chat-sidebar [data-section='quota']");
    await expect(section).toContainText("85%");
    const toggle = section.getByRole("button", { name: "Plan usage", exact: true });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(section.locator("h3")).not.toContainText("Near limit");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(section.locator("h3")).toContainText("Near limit");
    await expect(section).toContainText("85%");
    await expect(section.locator(".chat-sidebar-body")).toBeHidden();
  } finally {
    await ctx.dispose();
  }
});

test("two tabs folding different sections keep both folds", async ({ page, context }) => {
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please plans");
    await send(page, "please background-list");
    const other = await context.newPage();
    await joinRunningRoot(other, ctx, { closeDrawer: true });
    await other.setViewportSize({ width: 1280, height: 720 });
    if (await other.locator("#chat-sidebar").isHidden()) {
      await other.keyboard.press("Alt+i");
    }
    const planA = page.locator("#chat-sidebar [data-section='plan']");
    const runningB = other.locator("#chat-sidebar [data-section='running']");
    await expect(planA).toContainText("Notes");
    await expect(runningB.locator("li")).toHaveCount(2);
    await planA.getByRole("button", { name: "Plan", exact: true }).click();
    await expect(planA.getByRole("button", { name: "Plan", exact: true })).toHaveAttribute("aria-expanded", "false");
    await runningB.getByRole("button", { name: "Running", exact: true }).click();
    await expect(runningB.getByRole("button", { name: "Running", exact: true })).toHaveAttribute("aria-expanded", "false");
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.folds"))).toBe(JSON.stringify(["plan", "running"]));
    await other.close();
    await page.reload();
    await expect(page.locator("#chat-sidebar")).toBeVisible();
    await expect(page.locator("#chat-sidebar [data-section='plan'] h3 button")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#chat-sidebar [data-section='running'] h3 button")).toHaveAttribute("aria-expanded", "false");
  } finally {
    await ctx.dispose();
  }
});

test("folding still works until reload when storage is unavailable", async ({ page }) => {
  await page.addInitScript(() => {
    const blocked = function (this: Storage): never {
      if (this === window.localStorage) throw new DOMException("storage blocked", "SecurityError");
      throw new DOMException("storage blocked", "SecurityError");
    };
    const originalGet = Storage.prototype.getItem;
    const originalSet = Storage.prototype.setItem;
    const originalRemove = Storage.prototype.removeItem;
    Storage.prototype.getItem = function (key: string): string | null {
      return this === window.localStorage ? blocked.call(this) : originalGet.call(this, key);
    };
    Storage.prototype.setItem = function (key: string, value: string): void {
      if (this === window.localStorage) blocked.call(this);
      originalSet.call(this, key, value);
    };
    Storage.prototype.removeItem = function (key: string): void {
      if (this === window.localStorage) blocked.call(this);
      originalRemove.call(this, key);
    };
  });
  const ctx = await scripted();
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please plans");
    const section = page.locator("#chat-sidebar [data-section='plan']");
    await expect(section).toContainText("Notes");
    const toggle = section.getByRole("button", { name: "Plan", exact: true });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(section.locator(".chat-sidebar-body")).toBeHidden();
    await page.reload();
    await expect(page.locator("#chat-sidebar [data-section='plan'] h3 button")).toHaveAttribute("aria-expanded", "true");
  } finally {
    await ctx.dispose();
  }
});
