// 06.2-06 (U06/B05): recovery card truthfulness in the REAL built renderer —
// exact approved copy (06.2-UI-SPEC Copywriting Contract), distinct actions
// per state, inline context-loss confirmation, and the disabled-send reason.
import { test, expect } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";

const CHAT = { chatId: "c1", cwd: "/workspace/repo" };

function showChatWithRecovery(r: Awaited<ReturnType<typeof openRenderer>>, recovery: Record<string, unknown>) {
  return r.showChat({ ...CHAT, ...recovery });
}

test("retryable open failure renders the approved copy with Retry and Start a new session", async ({ context }) => {
  const r = await openRenderer(context);
  await showChatWithRecovery(r, {});
  await r.receive({
    t: "recovery",
    chatId: "c1",
    kind: "open-failed",
    agentName: "demo-agent",
    agentDisplayName: "Demo Agent",
    cwd: "/workspace/repo",
  });
  const card = r.page.locator("[data-role=recovery-card]");
  await expect(card).toBeVisible();
  await expect(card.locator(".msg")).toHaveText(
    "Could not open this session with Demo Agent in /workspace/repo. Retry opening it or start a new session.",
  );
  await expect(card.locator(".detail")).toContainText("Demo Agent");
  await expect(card.locator(".detail")).toContainText("/workspace/repo");
  // 38-02 (UXR-08): both continuity consequences, between message and detail.
  const consequences = card.locator(".recovery-consequence");
  await expect(consequences).toHaveCount(2);
  await expect(consequences).toHaveText([
    "Retry keeps the original session target.",
    "Start new uses a fresh agent context; it does not restore this conversation.",
  ]);
  const msg = await card.locator(".msg").boundingBox();
  const block = await card.locator(".recovery-consequences").boundingBox();
  const detail = await card.locator(".detail").boundingBox();
  expect(block!.y).toBeGreaterThanOrEqual(msg!.y + msg!.height - 1);
  expect(block!.y + block!.height).toBeLessThanOrEqual(detail!.y + 1);
  await expect(card.getByRole("button", { name: "Retry opening this session" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Start a new session" })).toBeVisible();
  // Persistent disabled-send reason while recovery owns the chat.
  const send = r.page.locator("[data-role='composer-btn']");
  await expect(send).toBeDisabled();
  await expect(send).toHaveAttribute("title", "Context unavailable");

  await card.getByRole("button", { name: "Retry opening this session" }).click();
  const retry = await r.waitForMessage((m) => m.command === "recovery/retry");
  expect(retry.chatId).toBe("c1");
  expect(r.pageErrors()).toEqual([]);
});

test("restore failure names the kept conversation and offers Reconnect and restore", async ({ context }) => {
  const r = await openRenderer(context);
  await showChatWithRecovery(r, {});
  await r.receive({
    t: "recovery",
    chatId: "c1",
    kind: "restore-failed",
    agentName: "demo-agent",
    agentDisplayName: "Demo Agent",
    cwd: "/workspace/repo",
  });
  const card = r.page.locator("[data-role=recovery-card]");
  await expect(card.locator(".msg")).toHaveText(
    "Could not restore this session with Demo Agent in /workspace/repo. Your displayed conversation has been kept, but the agent context is not restored.",
  );
  await expect(card.locator(".recovery-consequence")).toHaveText(["Retry keeps the original session target."]);
  await card.getByRole("button", { name: "Reconnect and restore" }).click();
  const retry = await r.waitForMessage((m) => m.command === "recovery/retry");
  expect(retry.chatId).toBe("c1");
  expect(r.pageErrors()).toEqual([]);
});

// 38-02 (UXR-08): the consequence lines wrap in a 320px pane and both
// recovery actions stay in the viewport.
test("320px: consequence lines wrap and recovery actions stay in view", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 600 } });
  const r = await openRenderer(ctx);
  try {
    await showChatWithRecovery(r, {});
    await r.receive({
      t: "recovery",
      chatId: "c1",
      kind: "open-failed",
      agentName: "demo-agent",
      agentDisplayName: "Demo Agent",
      cwd: "/workspace/repo",
    });
    const card = r.page.locator("[data-role=recovery-card]");
    await expect(card).toBeVisible();
    const lines = card.locator(".recovery-consequence");
    await expect(lines).toHaveCount(2);
    for (let i = 0; i < 2; i++) {
      const fits = await lines.nth(i).evaluate((el) => el.scrollWidth <= el.clientWidth);
      expect(fits, `consequence ${i} wraps`).toBe(true);
    }
    const timelineGeometry = await r.page.evaluate(() => {
      const timeline = document.querySelector("[data-role='timeline']")!;
      const timelineBox = timeline.getBoundingClientRect();
      const lines = [...document.querySelectorAll(".recovery-consequence")];
      return {
        overflow: timeline.scrollWidth - timeline.clientWidth,
        inside: lines.map((el) => {
          const box = el.getBoundingClientRect();
          return box.left >= timelineBox.left - 1 && box.right <= timelineBox.right + 1;
        }),
      };
    });
    expect(timelineGeometry.inside, "consequence lines stay inside the timeline content box").toEqual([true, true]);
    expect(timelineGeometry.overflow, "the timeline has no horizontal overflow").toBeLessThanOrEqual(1);
    // The card may legitimately start below the fold at 320px. Prove the
    // actions sit inside \[data-role='timeline'\]'s scroll range instead of pre-scrolling the
    // element (which would make the assertion vacuous).
    const reach = await r.page.evaluate(() => {
      const timeline = document.querySelector("[data-role='timeline']")!;
      const row = document.querySelector("[data-role=recovery-card] .btn-row")!;
      const timelineBox = timeline.getBoundingClientRect();
      const rowBox = row.getBoundingClientRect();
      const top = rowBox.top - timelineBox.top + timeline.scrollTop;
      return {
        inScrollRange: top >= 0 && top + rowBox.height <= timeline.scrollHeight + 1,
        horizontal:
          rowBox.left >= timelineBox.left - 1 && rowBox.right <= timelineBox.right + 1,
      };
    });
    expect(reach.inScrollRange, "action row sits inside the timeline scroll range").toBe(true);
    expect(reach.horizontal, "action row is not clipped horizontally").toBe(true);
    // Reach them with an ordinary container scroll (never scrollIntoViewIfNeeded).
    await r.page.locator("[data-role='timeline']").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(card.getByRole("button", { name: "Retry opening this session" })).toBeInViewport();
    await expect(card.getByRole("button", { name: "Start a new session" })).toBeInViewport();
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("kind none dismisses the card and re-enables sending", async ({ context }) => {
  const r = await openRenderer(context);
  await showChatWithRecovery(r, {});
  await r.receive({
    t: "recovery", chatId: "c1", kind: "open-failed",
    agentName: "demo-agent", agentDisplayName: "Demo Agent", cwd: "/workspace/repo",
  });
  await expect(r.page.locator("[data-role=recovery-card]")).toBeVisible();
  await r.receive({ t: "recovery", chatId: "c1", kind: "none", agentName: "demo-agent", agentDisplayName: "Demo Agent", cwd: "/workspace/repo" });
  await expect(r.page.locator("[data-role=recovery-card]")).toHaveCount(0);
  await expect(r.page.locator("[data-role='composer-btn']")).toBeEnabled();
  expect(r.pageErrors()).toEqual([]);
});

// 28-08 (FIX-16): the rendered card is not itself a gate. A ready session with
// a seeded draft and chip must ignore a REAL Enter while recovery owns the
// chat — no send, no draft clear, no chip change — and send the retained
// draft once the host clears recovery. Disabled-button assertions alone do not
// prove this path.
const BLOCKING_RECOVERY = {
  t: "recovery",
  chatId: "c1",
  kind: "gone",
  agentName: "demo-agent",
  agentDisplayName: "Demo Agent",
  cwd: "/workspace/repo",
} as const;

test("recovery keeps a ready draft and chips on a real Enter, then sends them after clearing", async ({ context }) => {
  const r = await openRenderer(context);
  await r.showChat({ ...CHAT, draft: "kept draft" });
  await r.receive({ t: "turn", chatId: "c1", phase: "idle", ready: true });
  await r.receive({
    t: "chat-attachments",
    chatId: "c1",
    supported: true,
    attachments: [{ id: "att-1", name: "keep.txt", size: 4 }],
  });
  const input = r.page.locator("[data-role='composer-input']");
  const row = r.page.locator("[data-role=attachment-row]");
  await expect(input).toHaveValue("kept draft");
  await expect(r.page.locator(".attachment-chip")).toHaveCount(1);
  const chipsBefore = await row.textContent();

  // Session ready, no crash row, no load overlay — readiness must not mask recovery.
  await r.receive({ ...BLOCKING_RECOVERY });
  const baseline = (await r.sent()).length;
  await input.click();
  await input.press("Enter");
  await r.page.waitForTimeout(200);

  const entered = (await r.sent()).slice(baseline);
  expect(entered.filter((m) => m.command === "chat/send")).toEqual([]);
  expect(entered.filter((m) => m.command === "chat/draft")).toEqual([]);
  expect(await input.inputValue()).toBe("kept draft");
  await expect(r.page.locator(".attachment-chip")).toHaveCount(1);
  expect(await row.textContent()).toBe(chipsBefore);

  // The host clears recovery: the retained draft and chip send normally.
  await r.receive({ ...BLOCKING_RECOVERY, kind: "none" });
  await input.press("Enter");
  const send = await r.waitForMessage((m) => m.command === "chat/send");
  expect(send.text).toBe("kept draft");
  expect(send.attachmentIds).toEqual(["att-1"]);
  await expect(input).toHaveValue("");
  expect(r.pageErrors()).toEqual([]);
});

// 08-02 (T-08-05): warning-independent Restart controls for a turn whose
// cancellation may never settle. The timeline carries ONLY the host-armed
// confirmation — the standing offer lives on the stalled warning and the
// agent overview. Host-authorized, keyboard operable, focus-restoring, and
// never a prompt replay on any branch.
const RESTART_BASE = {
  t: "restart",
  chatId: "c1",
  agentName: "demo-agent",
  agentDisplayName: "Demo Agent",
  cwd: "/workspace/repo",
} as const;

test("a live turn with an unarmed restart push renders no timeline card", async ({ context }) => {
  const r = await openRenderer(context);
  await showChatWithRecovery(r, {});
  await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true });
  await r.receive({ ...RESTART_BASE }); // host withdraw / no armed lease
  await expect(r.page.locator("[data-role=restart-card]")).toHaveCount(0);
  expect(r.pageErrors()).toEqual([]);
});

test("the host-armed confirmation names the chat; Keep waiting disarms without effects", async ({ context }) => {
  const r = await openRenderer(context);
  await showChatWithRecovery(r, {});
  await r.receive({ t: "turn", chatId: "c1", phase: "cancelRequested", ready: true });
  await r.receive({ ...RESTART_BASE, confirmRestart: true });
  const card = r.page.locator("[data-role=restart-card]");
  await expect(card).toBeVisible();
  await expect(card.locator(".msg")).toHaveText(
    "Restart Demo Agent in /workspace/repo? The running turn stops immediately.",
  );
  await expect(card.locator(".detail")).toHaveText(
    "Transcript and unsent message are kept; the session is restored when the agent supports it.",
  );
  await expect(card.getByRole("button", { name: "Restart now" })).toBeVisible();

  await card.getByRole("button", { name: "Keep waiting" }).click();
  const cancel = await r.waitForMessage((m) => m.command === "recovery/restart-cancel");
  expect(cancel.chatId).toBe("c1");
  await r.receive({ ...RESTART_BASE }); // the host disarms the lease
  await expect(r.page.locator("[data-role=restart-card]")).toHaveCount(0);
  expect(r.pageErrors()).toEqual([]);
});

test("a redraw of the restart confirmation keeps the focus on the same button", async ({ context }) => {
  const r = await openRenderer(context);
  await showChatWithRecovery(r, {});
  await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true });
  await r.receive({ ...RESTART_BASE, confirmRestart: true });
  for (const label of ["Restart now", "Keep waiting"]) {
    const button = r.page.locator("[data-role=restart-card]").getByRole("button", { name: label });
    await button.focus();
    const old = await button.elementHandle();
    await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true });
    await expect.poll(() => old!.evaluate((element) => element.isConnected)).toBe(false);
    await expect(button).toBeFocused();
  }
  await r.page.keyboard.press("Escape");
  await expect(r.page.locator("#composer-input, textarea").first()).toBeFocused();
  expect(r.pageErrors()).toEqual([]);
});

test("Space and Escape dismiss the confirmation without cancelling the turn; Escape restores composer focus", async ({ context }) => {
  const r = await openRenderer(context);
  await showChatWithRecovery(r, {});
  await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true });
  await r.receive({ ...RESTART_BASE, confirmRestart: true });
  const card = r.page.locator("[data-role=restart-card]");

  const keep = card.getByRole("button", { name: "Keep waiting" });
  await keep.focus();
  await r.page.keyboard.press(" "); // Space activates a focused native button
  await r.waitForMessage((m) => m.command === "recovery/restart-cancel");

  // Escape dismisses the re-armed confirmation, restores composer focus and
  // NEVER emits chat/cancel-turn.
  await r.receive({ ...RESTART_BASE, confirmRestart: true });
  const now = card.getByRole("button", { name: "Restart now" });
  await now.focus();
  await r.page.keyboard.press("Escape");
  await r.waitForMessage((m) => m.command === "recovery/restart-cancel");
  const composerFocused = await r.page.evaluate(
    () => document.activeElement instanceof HTMLTextAreaElement,
  );
  expect(composerFocused).toBe(true);
  expect((await r.sent()).some((m) => m.command === "chat/cancel-turn")).toBe(false);
  expect(r.pageErrors()).toEqual([]);
});
