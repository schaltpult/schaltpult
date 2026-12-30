// 52-06: real-Chromium evidence for host refusals and unsupported, gone and
// auth-required restores. Real server, real child agent, shipped bundle.
import { expect } from "@playwright/test";
import { sentFrames } from "./support/frames";
import { dismissLauncher, openChat, openProject } from "./support/openChat";
import { test } from "./support/serverHarness";
import { rawControlSocket } from "./support/streamGate";
import { composer } from "./support/composer";
import { MEDIUM } from "./support/timeouts";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { settleWindow } from "../support/waits.js";
import {
  NOTICE_MISSING_AGENT_DEFINITION,
  cards,
  crash,
  crashRow,
  noticeRows,
  observeStatus,
  projectIdOf,
  recoveryCard,
  recoveryServer,
  writesMatching,
} from "./support/recoveryFixture";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: MEDIUM });

test.describe("host refusals (52-06)", () => {
  test("a missing agent definition shows one error notice with the host sentence, spawns nothing and keeps the crash row", async ({ page }) => {
    const ctx = await recoveryServer({ globalSmoke: false, crashOnPrompt: true });
    const frames = sentFrames<{ command?: string }>(page);
    let control: Awaited<ReturnType<typeof rawControlSocket>> | undefined;
    try {
      await page.goto(ctx.server.url);
      await openProject(page, ctx.server.url, ctx.project);
      const projectId = await projectIdOf(page);
      control = await rawControlSocket(page, { command: "configuration/agent-definition-save", projectId });
      control.send({ command: "configuration/agent-definition-save", projectId, scope: "project", name: "smoke", agentDefinition: ctx.terminalAgentDefinition, expectedRevision: null });
      const saved = await control.waitFor(frame => frame.t === "configuration/saved" || frame.t === "configuration/rejected", "agent definition saved");
      expect(saved.t).toBe("configuration/saved");

      // Launch through the project override, then remove it — the live chat stays.
      control.send({ command: "welcome/click", projectId, name: "smoke" });
      const consentView = await control.waitFor(frame => frame.t === "view" && (frame.view === "consent" || frame.view === "show-chat"), "launch");
      if (consentView.view === "consent") {
        control.send({ command: "consent/accept", projectId, chatId: consentView.chatId });
        await control.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "chat");
      }
      // The page presents the control-launched chat through its own card.
      if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
      await page.locator("#new-conversation").click();
      await expect(cards(page)).toHaveCount(1);
      await cards(page).first().locator("[data-role='card-main']").click();
      await dismissLauncher(page);
      await expect(composer(page)).toBeVisible();
      await observeStatus(page);
      await crash(page);
      control.send({ command: "configuration/agent-definition-remove", projectId, scope: "project", name: "smoke", expectedRevision: saved.entryRevision });
      const removed = await control.waitFor(frame => frame.t === "configuration/removed" || frame.t === "configuration/rejected", "agent definition removed");
      expect(removed.t).toBe("configuration/removed");

      const spawns = ctx.spawnedCount();
      const reconnect = crashRow(page).getByRole("button", { name: "Reconnect the agent" });
      await reconnect.click();
      const notice = noticeRows(page).filter({ hasText: "Reconnect refused" });
      await expect(notice).toHaveCount(1);
      await expect(notice).toHaveClass(/tone-error/);
      await expect(notice).toHaveText(NOTICE_MISSING_AGENT_DEFINITION);
      expect(ctx.spawnedCount()).toBe(spawns);
      await expect(crashRow(page)).toBeVisible();
      expect(await writesMatching(page, /^Reconnect refused: agent definition/)).toHaveLength(1);

      // WR-01: the refusal settles the activation — Reconnect is usable again
      // once the agent definition is restored.
      await expect(reconnect).not.toHaveAttribute("aria-busy", "true");
      await expect(reconnect).not.toHaveAttribute("aria-disabled", "true");
      control.send({ command: "configuration/agent-definition-save", projectId, scope: "project", name: "smoke", agentDefinition: ctx.terminalAgentDefinition, expectedRevision: null });
      const restored = await control.waitFor(frame => frame.t === "configuration/saved" || frame.t === "configuration/rejected", "agent definition restored");
      expect(restored.t).toBe("configuration/saved");
      await reconnect.click();
      await expect.poll(() => frames.filter(frame => frame.command === "chat/reconnect")).toHaveLength(2);
    } finally {
      control?.close();
      await ctx.dispose();
    }
  });

  test("a changed agent definition tuple (revoked consent) shows the consent card for the current definition and spawns nothing", async ({ page }) => {
    const ctx = await recoveryServer({ crashOnPrompt: true });
    let control: Awaited<ReturnType<typeof rawControlSocket>> | undefined;
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await crash(page);
      const projectId = await projectIdOf(page);
      control = await rawControlSocket(page, { command: "configuration/read", projectId });
      // The chat's own tuple is changed under it, so its grant no longer matches.
      control.send({ command: "configuration/agent-definition-save", projectId, scope: "project", name: "smoke", agentDefinition: { ...ctx.terminalAgentDefinition, args: [SMOKE_AGENT, "--changed"] }, expectedRevision: null });
      const saved = await control.waitFor(frame => frame.t === "configuration/saved", "project agent definition changed");
      expect(saved.t).toBe("configuration/saved");

      const spawns = ctx.spawnedCount();
      await crashRow(page).getByRole("button", { name: "Reconnect the agent" }).click();
      const card = page.locator("#app .consent");
      await expect(card).toHaveCount(1);
      await expect(card.locator(".btn-primary")).toHaveText("Accept");
      await expect(noticeRows(page).filter({ hasText: "Reconnect refused" })).toHaveCount(0);
      expect(ctx.spawnedCount()).toBe(spawns);
      // Declining restores the crashed chat's view without spawning or starting a new chat.
      await card.locator(".btn-secondary").click();
      await expect(card).toHaveCount(0);
      await expect(crashRow(page)).toBeVisible();
      expect(ctx.spawnedCount()).toBe(spawns);
    } finally {
      control?.close();
      await ctx.dispose();
    }
  });
});

test.describe("unsupported, gone and auth-required (52-06)", () => {
  test("an unsupported restore offers Start a new session only, announced once", async ({ page }) => {
    const ctx = await recoveryServer({ crashOnPrompt: true });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await observeStatus(page);
      await crash(page);
      await crashRow(page).getByRole("button", { name: "Reconnect the agent" }).click();
      await expect(recoveryCard(page).locator(".msg")).toHaveText("This agent cannot restore the previous session. Start a new session to continue with new agent context.");
      await expect(recoveryCard(page).locator(".btn-row button")).toHaveCount(1);
      await expect(recoveryCard(page).getByRole("button", { name: "Start a new session" })).toBeVisible();
      await expect(recoveryCard(page).getByRole("button", { name: /Retry|Reconnect and restore/ })).toHaveCount(0);
      expect(await writesMatching(page, /^This agent cannot restore the previous session\./)).toHaveLength(1);
      // Observe-only: no recovery action is ever announced twice.
      await settleWindow(page, 300, "no duplicate recovery announcement");
      expect(await writesMatching(page, /^This agent cannot restore the previous session\./)).toHaveLength(1);
    } finally {
      await ctx.dispose();
    }
  });

  test("a gone session offers Start a new session only", async ({ page }) => {
    const ctx = await recoveryServer({ restore: "load", restoreGone: true, crashOnPrompt: true });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await crash(page);
      await crashRow(page).getByRole("button", { name: "Reconnect the agent" }).click();
      await expect(recoveryCard(page).locator(".msg")).toHaveText("This session is no longer available. Start a new session to continue.");
      await expect(recoveryCard(page).locator(".btn-row button")).toHaveCount(1);
      await expect(recoveryCard(page).getByRole("button", { name: "Start a new session" })).toBeVisible();
    } finally {
      await ctx.dispose();
    }
  });

  test("an auth-required restore leaves the card to the sign-in surface, never a competing recovery action", async ({ page }) => {
    const ctx = await recoveryServer({ restore: "load", restoreAuth: true, crashOnPrompt: true });
    try {
      await openChat(page, ctx.server.url, ctx.project);
      await crash(page);
      await crashRow(page).getByRole("button", { name: "Reconnect the agent" }).click();
      // auth-required is not a recovery kind: no card, no competing action.
      await expect(recoveryCard(page)).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByRole("button", { name: "Start a new session" })).toHaveCount(0);
    } finally {
      await ctx.dispose();
    }
  });
});
