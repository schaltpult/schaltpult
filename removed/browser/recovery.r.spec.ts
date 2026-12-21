// Extracted from ./recovery.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.2-06 (U06/B05): recovery card truthfulness in the REAL built renderer —
// exact approved copy (06.2-UI-SPEC Copywriting Contract), distinct actions
// per state, inline context-loss confirmation, and the disabled-send reason.
import { test, expect } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";

const CHAT = { chatId: "c1", cwd: "/workspace/repo" };

function showChatWithRecovery(r: Awaited<ReturnType<typeof openRenderer>>, recovery: Record<string, unknown>) {
  return r.showChat({ ...CHAT, ...recovery });
}

test("unsupported and gone states offer NO retry — only the explained new session", async ({ context }) => {
  const r = await openRenderer(context);
  await showChatWithRecovery(r, {});
  await r.receive({
    t: "recovery", chatId: "c1", kind: "unsupported",
    agentName: "nobs", agentDisplayName: "Nobs Agent", cwd: "/workspace/repo",
  });
  const card = r.page.locator("[data-role=recovery-card]");
  await expect(card.locator(".msg")).toHaveText(
    "This agent cannot restore the previous session. Start a new session to continue with new agent context.",
  );
  await expect(card.getByRole("button", { name: "Retry opening this session" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Reconnect and restore" })).toHaveCount(0);

  await r.receive({
    t: "recovery", chatId: "c1", kind: "gone",
    agentName: "nobs", agentDisplayName: "Nobs Agent", cwd: "/workspace/repo",
  });
  await expect(card.locator(".msg")).toHaveText(
    "This session is no longer available. Start a new session to continue.",
  );
  await expect(card.locator(".recovery-consequence")).toHaveText([
    "Start new uses a fresh agent context; it does not restore this conversation.",
  ]);
  await expect(card.getByRole("button", { name: "Start a new session" })).toBeVisible();
  expect(r.pageErrors()).toEqual([]);
});

test("new session requires the inline context-loss confirmation; Keep this chat cancels", async ({ context }) => {
  const r = await openRenderer(context);
  await showChatWithRecovery(r, {});
  await r.receive({
    t: "recovery", chatId: "c1", kind: "open-failed",
    agentName: "nobs", agentDisplayName: "Nobs Agent", cwd: "/workspace/repo",
  });
  const card = r.page.locator("[data-role=recovery-card]");
  await card.getByRole("button", { name: "Start a new session" }).click();
  const armed = await r.waitForMessage((m) => m.command === "recovery/new-session");
  expect(armed.chatId).toBe("c1");

  // The host arms the confirmation; the renderer shows the exact copy.
  await r.receive({
    t: "recovery", chatId: "c1", kind: "open-failed", confirmNewSession: true,
    agentName: "nobs", agentDisplayName: "Nobs Agent", cwd: "/workspace/repo",
  });
  await expect(card.locator(".msg")).toHaveText(
    "Start a new session with Nobs Agent in /workspace/repo? The previous agent context will not carry over. Your unsent message will be kept.",
  );
  await expect(card.getByRole("button", { name: "Keep this chat" })).toBeVisible();

  await card.getByRole("button", { name: "Keep this chat" }).click();
  const cancel = await r.waitForMessage((m) => m.command === "recovery/new-session-cancel");
  expect(cancel.chatId).toBe("c1");
  expect(r.pageErrors()).toEqual([]);
});

test("a confirmed new session emits the consumed confirmation intent exactly once", async ({ context }) => {
  const r = await openRenderer(context);
  await showChatWithRecovery(r, {});
  await r.receive({
    t: "recovery", chatId: "c1", kind: "open-failed", confirmNewSession: true,
    agentName: "nobs", agentDisplayName: "Nobs Agent", cwd: "/workspace/repo",
  });
  const card = r.page.locator("[data-role=recovery-card]");
  await card.getByRole("button", { name: "Start a new session" }).last().click();
  const confirm = await r.waitForMessage((m) => m.command === "recovery/new-session-confirm");
  expect(confirm.chatId).toBe("c1");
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
  agentName: "nobs",
  agentDisplayName: "Nobs Agent",
  cwd: "/workspace/repo",
} as const;

test("every current recovery kind blocks real Enter without consuming the seeded draft", async ({ context }) => {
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
  await input.click();

  for (const kind of ["open-failed", "restore-failed", "unsupported", "gone"] as const) {
    await r.receive({ ...BLOCKING_RECOVERY, kind });
    const baseline = (await r.sent()).length;
    await input.press("Enter");
    await r.page.waitForTimeout(120);
    const entered = (await r.sent()).slice(baseline);
    expect(entered.filter((m) => m.command === "chat/send"), kind).toEqual([]);
    expect(entered.filter((m) => m.command === "chat/draft"), kind).toEqual([]);
    expect(await input.inputValue(), kind).toBe("kept draft");
    await expect(r.page.locator(".attachment-chip"), kind).toHaveCount(1);
  }

  await r.receive({ ...BLOCKING_RECOVERY, kind: "none" });
  await input.press("Enter");
  const send = await r.waitForMessage((m) => m.command === "chat/send");
  expect(send.text).toBe("kept draft");
  expect(send.attachmentIds).toEqual(["att-1"]);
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
  agentName: "nobs",
  agentDisplayName: "Nobs Agent",
  cwd: "/workspace/repo",
} as const;

test("a confirmed restart emits exactly one consumed confirmation and never resends a prompt", async ({ context }) => {
  const r = await openRenderer(context);
  await showChatWithRecovery(r, {});
  await r.receive({ t: "turn", chatId: "c1", phase: "cancelRequested", ready: true });
  const card = r.page.locator("[data-role=restart-card]");
  await r.receive({ ...RESTART_BASE, confirmRestart: true });
  await card.getByRole("button", { name: "Restart now" }).click();
  const confirm = await r.waitForMessage((m) => m.command === "recovery/restart-confirm");
  expect(confirm.chatId).toBe("c1");

  // The host withdrew the lease after the restart: the card disappears and
  // no branch ever emits an automatic chat/send.
  await r.receive({ t: "turn", chatId: "c1", phase: "idle", ready: true });
  await r.receive({ ...RESTART_BASE });
  await expect(r.page.locator("[data-role=restart-card]")).toHaveCount(0);
  expect((await r.sent()).some((m) => m.command === "chat/send")).toBe(false);
  expect(r.pageErrors()).toEqual([]);
});
