// 40-12-01 RED→GREEN tracer: the agent holds a REAL root permission and the
// shared browser chat answers it through the typed authority chain — real
// HTTP/WS/stdio, actual tool context, verbatim options, exactly one wire
// response, immutable settled audit. Duplicate/stale actions settle nothing.
import { expect } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat as openChatShared, openProject } from "./support/openChat";
import { clickHeaderMenu } from "./support/headerMenu";
import { test } from "./support/serverHarness";
import { expectStatusNot } from "../support/messageBar";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


const smokeServer = () => agentServer({
  configPrefix: "acp-perm-",
  projectPrefix: "acp-project-",
  cleanup: false,
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [{ key: "smoke", displayName: "Smoke Agent", args: [SMOKE_AGENT] }],
});

async function openChat(page: import("@playwright/test").Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project);
}

const composer = (page: import("@playwright/test").Page) => page.locator("textarea[data-role='composer-input']");

/** Frames this page SENT on the websocket (client→host), for wire assertions. */
function sentFrames(page: import("@playwright/test").Page): string[] {
  const frames: string[] = [];
  page.on("websocket", ws => {
    ws.on("framesent", event => {
      const payload = (event as unknown as { payload: string }).payload;
      try { frames.push(JSON.parse(payload).command ?? payload); } catch { /* ignore */ }
    });
  });
  return frames;
}

test("a real permission request renders actual context and verbatim options; one answer settles it with a frozen audit", async ({ page }) => {
  const ctx = await smokeServer();
  const frames = sentFrames(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("please permission");
    await composer(page).press("Enter");
    // the real pending card: actual tool title and VERBATIM option names
    const card = page.locator("[data-role='permission-cards'] .permission-card, #app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible();
    await expect(card.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Reject", exact: true })).toBeVisible();
    // 44-04 (SET-02): the standalone authority accepts the root-chat approval
    // toggle, so the card offers it; open-location conflicts stay unsupported.
    await expect(card.locator(".auto-approve")).toHaveCount(1);
    await expect(card.locator("button.loc")).toHaveCount(0);
    // exactly one typed permission-answer intent reaches the host
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(async () => {
      expect(frames.filter(f => f === "chat/permission-answer")).toHaveLength(1);
    }).toPass();
    // the agent received exactly ONE response and echoed the chosen outcome
    await expect(page.locator("#app .row.md", { hasText: "Permission: selected" })).toHaveCount(1);
    await expect(async () => {
      const lines = await ctx.markerLines();
      expect(lines.filter(l => l === "permission-request")).toHaveLength(1);
      expect(lines.filter(l => l.startsWith("permission-answer:"))).toEqual(["permission-answer:selected"]);
    }).toPass();
    // immutable audit: the settled card stays, the chosen option is marked, buttons are inert
    const audit = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(audit).toBeVisible();
    await expect(audit.getByRole("button", { name: /Allow/ })).toBeDisabled();
    await expect(audit.getByRole("button", { name: /Reject/ })).toBeDisabled();
    await expect(audit.getByRole("button", { name: /Allow/ })).toHaveAttribute("aria-label", /chosen/);
    // the settled audit is immutable: still exactly one wire response
    await expect(async () => {
      expect((await ctx.markerLines()).filter(l => l.startsWith("permission-answer:"))).toEqual(["permission-answer:selected"]);
    }).toPass();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a pending permission survives a refresh and is still answerable", async ({ page }) => {
  // 40-CR-01: after a reload the restored project authority is what makes
  // chat/permission-answer acceptable; the pending card is re-presented.
  const ctx = await smokeServer();
  const frames = sentFrames(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("please permission");
    await composer(page).press("Enter");
    await expect(page.locator("#app .permission-card").filter({ hasText: "Smoke permission" })).toHaveCount(1);
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(async () => {
      expect(frames.filter(f => f === "chat/permission-answer")).toHaveLength(1);
    }).toPass();
    await expect(page.locator("#app .row.md", { hasText: "Permission: selected" })).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the project attention entry is selection/reveal only — clicking it never answers", async ({ page }) => {
  const ctx = await smokeServer();
  const frames = sentFrames(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("please permission");
    await composer(page).press("Enter");
    // nonblocking project attention appears while the root request is pending
    await expect(page.locator("#attention")).toHaveAttribute("data-state", "pending");
    // UI refresh stage 5: the bell carries the pending count as a badge.
    await expect(page.locator("#attention .acp-chip")).toHaveText("1");
    await page.locator("#attention").click();
    await page.locator("#attention").click();
    await page.waitForTimeout(400);
    // never an answer intent from the attention entry
    expect(frames.filter(f => f === "chat/permission-answer")).toHaveLength(0);
    expect((await ctx.markerLines()).filter(l => l.startsWith("permission-answer:"))).toEqual([]);
    // the request is still pending and answerable from the chat itself
    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "Reject", exact: true }).click();
    // the agent received the choice; the frozen audit marks Reject as chosen
    await expect(page.locator("#app .row.md", { hasText: "Permission: selected" })).toHaveCount(1);
    await expect(page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).getByRole("button", { name: /Reject/ })).toHaveAttribute("aria-label", /chosen/);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a second connected view of the same project reaches and answers the pending request", async ({ page, browser }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("please permission");
    await composer(page).press("Enter");
    await expect(page.locator("#app .permission-card").filter({ hasText: "Smoke permission" })).toBeVisible();
    // a fresh tab of the same project selects the same directory → same runtime
    // same browser context: the authorized session cookie is shared
    const page2 = await page.context().newPage();
    page2.on("pageerror", error => errors.push(error.message));
    try {
      await page2.goto(ctx.server.url);
      await expect(page2.locator("#app")).toHaveAttribute("data-state", "authorized");
      await openProject(page2, page2.url(), ctx.project);
      // selecting the same directory reuses the runtime (no new process) and
      // re-presents its live chat: the pending root request is reachable here
      await expect(page2.locator("#app [data-role='timeline']")).toHaveCount(1);
      await expect(page2.locator("#stop-chat")).toBeVisible();
      // R2-7 (F7): the successful open closed the drawer itself.
      await expect(page2.locator("#shell-drawer")).toBeHidden();
      await expect(page2.locator("#attention")).toHaveAttribute("data-state", "pending");
      // the pending root request is reachable from the second view and answerable there
      const card2 = page2.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
      await expect(card2).toBeVisible();
      await card2.getByRole("button", { name: "Allow", exact: true }).click();
      await expect(page2.locator("#app .row.md", { hasText: "Permission: selected" })).toHaveCount(1);
      // exactly one response on the wire across BOTH views
      await expect(async () => {
        expect((await ctx.markerLines()).filter(l => l.startsWith("permission-answer:"))).toEqual(["permission-answer:selected"]);
      }).toPass();
      // the first view sees the same settled audit (shared facts, not tab attachment)
      await expect(page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first()).toBeVisible();
      await expect(page.locator("#app .row.md", { hasText: "Permission: selected" })).toHaveCount(1);
    } finally {
      const stderr = ctx.server.stderr();
      if (stderr.length > 0) console.error(`server stderr:\n${stderr.join("\n")}`);
      await page2.close();
    }
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});


test("a message queued while the turn waits on a permission never shows Sending…", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("please permission");
    await composer(page).press("Enter");
    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible();
    // The pending card already cleared the first send's Sending claim.
    await expectStatusNot(page, "Sending…", { timeout: 10_000 });

    await composer(page).fill("queued while waiting");
    await composer(page).press("Enter");
    const item = page.locator("[data-role='queue-preview'] .queue-item");
    await expect(item).toHaveCount(1);
    await expect(item.locator(".queue-text")).toHaveText("queued while waiting");
    await expect(page.locator("[data-role='queue-live']")).toHaveText("Added to the queue. 1 queued.");
    await expect(page.locator(".composer-pending-chip")).toHaveText("1 queued");
    await expectStatusNot(page, "Sending…", { timeout: 5_000 });
    await page.waitForTimeout(300);
    await expectStatusNot(page, "Sending…");

    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(page.locator("#app .row.md", { hasText: "Permission: selected" })).toHaveCount(1);
    await expect(item).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator("#app .row.user", { hasText: "queued while waiting" })).toHaveCount(1, { timeout: 10_000 });
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an always-allow rule is shown in full, saved, applied and removed in the settings", async ({ page }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const ask = async (command: string): Promise<void> => {
    await composer(page).fill(`rule-request ${JSON.stringify({ kind: "execute", rawInput: { command, env: { CI: "<b>1</b>" } } })}`);
    await composer(page).press("Enter");
  };
  const pending = page.locator("#app .permission-card:not(.frozen)");
  const answers = async (): Promise<string[]> => (await ctx.markerLines()).filter(line => line.startsWith("rule-answer:"));
  try {
    await page.setViewportSize({ width: 600, height: 800 });
    await openChat(page, ctx);
    await expect(composer(page)).toBeEnabled();
    await ask("npm test");
    const offer = pending.getByRole("button", { name: "Always allow…" });
    await offer.click();
    const confirm = pending.getByRole("group", { name: /Always allow this/ });
    await expect(confirm).toContainText("Command: npm test");
    await expect(confirm).toContainText('With env: {"CI":"<b>1</b>"}');
    await expect(confirm).toContainText("Agent: smoke");
    await expect(confirm).toContainText("Runs in: ");
    // The button that saves is not the one that has the focus.
    await expect(confirm.getByRole("button", { name: "Back" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(confirm).toHaveCount(0);
    await expect(offer).toBeFocused();
    expect(await answers()).toEqual([]);
    await page.keyboard.press("Enter");
    const box = await confirm.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(600);
    await confirm.getByRole("button", { name: "Save rule and allow" }).click();
    await expect.poll(answers).toEqual(["rule-answer:allow"]);

    await ask("npm test");
    await expect.poll(answers).toHaveLength(2);
    await expect(page.locator(".auto-approval-source", { hasText: "Allowed by your rule: This exact command, command: npm test" })).toHaveCount(1);
    await ask("npm test && rm -rf x");
    await expect(pending).toBeVisible();
    await pending.getByRole("button", { name: "Reject", exact: true }).click();
    await expect.poll(answers).toEqual(["rule-answer:allow", "rule-answer:allow", "rule-answer:reject"]);

    await clickHeaderMenu(page, "Settings");
    const rules = page.locator("#settings-permission-rules");
    await expect(rules.locator("[data-role='permission-rule']")).toHaveCount(1);
    await expect(rules).toContainText("Command: npm test");
    await rules.getByRole("button", { name: /^Remove/ }).click();
    await expect(rules).toContainText("No rules in this project.");
    await page.keyboard.press("Escape");
    await expect(page.locator("#settings-permission-rules")).toBeHidden();
    await ask("npm test");
    await expect(pending).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
