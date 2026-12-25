// 08-03: the inactivity warning in the REAL built renderer — independent
// health detail (turn truth unchanged), honest uncertainty copy, working
// Cancel (existing idempotent operation) and confirmed Restart (08-02 lease),
// per-chat keying, and zero renderer-initiated effects from expiry itself.
import { test, expect } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";
import {
  noErrors,
  openBackgroundHost,
  startBrowserChat,
  type BackgroundHost,
} from "./support/backgroundHostHarness.js";
import { manualPorts } from "../support/manualTimer";

const CHAT = { chatId: "c1", cwd: "/workspace/repo" };

async function turnRunning(r: Awaited<ReturnType<typeof openRenderer>>, chatId = "c1") {
  await r.receive({ t: "turn", chatId, phase: "running", ready: true });
}

async function stall(r: Awaited<ReturnType<typeof openRenderer>>, chatId = "c1", dismissed = false) {
  await r.receive({
    t: "turn-health",
    chatId,
    health: { thresholdSeconds: 300, secondsSinceProgress: 305 },
    dismissed,
  });
}

test("warning renders honest copy with Cancel turn and Restart while turn truth stays unchanged", async ({ context }) => {
  const r = await openRenderer(context);
  await r.showChat({ ...CHAT });
  await turnRunning(r);
  await stall(r);
  const card = r.page.locator("[data-role=stalled-card]");
  await expect(card).toBeVisible();
  await expect(card.locator(".msg")).toHaveText(
    "No agent activity for 305s (inactivity warning after 300s). The agent may still be working — this is not proof of a problem.",
  );
  await expect(card.locator(".stalled-inactivity-detail")).toContainText("not counted");
  await expect(card.locator(".stalled-restart-detail")).toContainText("starts a fresh agent process");
  await expect(card.locator(".stalled-restart-detail")).toContainText("never resends your prompt");
  // Independent detail: the composer keeps its Working-turn behavior —
  // the warning replaced no turn truth (Stop stays Stop, still enabled).
  const send = r.page.locator("[data-role='composer-btn']");
  await expect(send).toBeEnabled();
  await expect(send).toHaveText("Stop");

  await card.getByRole("button", { name: "Cancel turn" }).click();
  const cancel = await r.waitForMessage((m) => m.command === "chat/cancel-turn");
  expect(cancel.chatId).toBe("c1");
  expect(r.pageErrors()).toEqual([]);
});

test("Restart routes through the host-confirmed lease and is keyboard operable", async ({ context }) => {
  const r = await openRenderer(context);
  await r.showChat({ ...CHAT });
  await turnRunning(r);
  await stall(r);
  const card = r.page.locator("[data-role=stalled-card]");
  await expect(card).toBeVisible();

  await card.getByRole("button", { name: "Restart…" }).focus();
  await r.page.keyboard.press("Enter");
  const request = await r.waitForMessage((m) => m.command === "recovery/restart-request");
  expect(request.chatId).toBe("c1");

  // The host arms the confirmation (08-02 lease) — the warning is detail.
  await r.receive({
    t: "restart",
    chatId: "c1",
    agentName: "demo-agent",
    agentDisplayName: "Demo Agent",
    cwd: "/workspace/repo",
    confirmRestart: true,
  });
  const confirm = r.page.locator("[data-role=restart-card]");
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Restart now" }).focus();
  await r.page.keyboard.press("Enter");
  const confirmed = await r.waitForMessage((m) => m.command === "recovery/restart-confirm");
  expect(confirmed.chatId).toBe("c1");
  expect(r.pageErrors()).toEqual([]);
});

test("the warning's settings link asks the host to open the inactivity setting", async ({ context }) => {
  const r = await openRenderer(context);
  await r.showChat({ ...CHAT });
  await turnRunning(r);
  await stall(r);
  const card = r.page.locator("[data-role=stalled-card]");
  await expect(card).toBeVisible();

  await card.getByRole("button", { name: "Inactivity warning settings" }).click();
  const message = await r.waitForMessage((m) => m.command === "chat/open-inactivity-settings");
  expect(message.chatId).toBe("c1");
  expect(r.pageErrors()).toEqual([]);
});

test("dismiss asks the host, hides optimistically and a fresh stall shows it again", async ({ context }) => {
  const r = await openRenderer(context);
  await r.showChat({ ...CHAT });
  await turnRunning(r);
  await stall(r);
  const card = r.page.locator("[data-role=stalled-card]");
  await expect(card).toBeVisible();

  await card.getByRole("button", { name: "Dismiss inactivity warning" }).click();
  await expect(card).toHaveCount(0);
  const dismiss = await r.waitForMessage((m) => m.command === "chat/dismiss-health");
  expect(dismiss.chatId).toBe("c1");
  await expect.poll(() => r.page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-role") ?? ""))
    .toBe("composer-input");

  // A healthy push ends the dismissed episode; a later stall is a new card.
  await r.receive({ t: "turn-health", chatId: "c1", health: null, dismissed: false });
  await stall(r);
  await expect(card).toBeVisible();
  expect(r.pageErrors()).toEqual([]);
});

test("progress clears the warning; stale UI events after clearance emit nothing", async ({ context }) => {
  const r = await openRenderer(context);
  await r.showChat({ ...CHAT });
  await turnRunning(r);
  await stall(r);
  await expect(r.page.locator("[data-role=stalled-card]")).toBeVisible();

  // Host pushes fresh health (accepted progress) — the warning disappears
  // without remounting the composer or its input.
  await r.page.locator("[data-role='composer-input']").fill("unsent draft");
  await r.receive({ t: "turn-health", chatId: "c1", health: null, dismissed: false });
  await expect(r.page.locator("[data-role=stalled-card]")).toHaveCount(0);
  await expect(r.page.locator("[data-role='composer-input']")).toHaveValue("unsent draft");

  // No stale card left to click: nothing further is emitted after clearance.
  const sent = (await r.sent()).length;
  await r.page.locator("[data-role='timeline']").click({ position: { x: 4, y: 4 } });
  expect((await r.sent()).length).toBe(sent);
  expect(r.pageErrors()).toEqual([]);
});

test("a warning for another chat never renders in this one", async ({ context }) => {
  const r = await openRenderer(context);
  await r.showChat({ ...CHAT });
  await turnRunning(r);
  // Chat c2 stalls while c1 is displayed — c1 shows nothing.
  await r.receive({
    t: "turn-health",
    chatId: "c2",
    health: { thresholdSeconds: 300, secondsSinceProgress: 400 },
    dismissed: false,
  });
  await expect(r.page.locator("[data-role=stalled-card]")).toHaveCount(0);
  // Switching to c2 shows c2's own warning.
  await r.showChat({ chatId: "c2", cwd: "/other" });
  await turnRunning(r, "c2");
  await r.receive({
    t: "turn-health",
    chatId: "c2",
    health: { thresholdSeconds: 300, secondsSinceProgress: 400 },
    dismissed: false,
  });
  await expect(r.page.locator("[data-role=stalled-card]")).toBeVisible();
  expect(r.pageErrors()).toEqual([]);
});

// --- 08-04: combined host+production-browser integration ------------------

/** Parity with DEFAULT_INACTIVITY_WARNING_SECONDS (unit-tested against the
 * host normalizer in watchdog.e2e); the compiled constant is not importable
 * from a browser spec. */
const DEFAULT_INACTIVITY_WARNING_SECONDS = 300;

test("simultaneous hidden permission+form coalesce to one Open-only toast; pending old toast never stacks, stale Open is inert, the new episode is offered exactly once", async ({ browser }) => {
  const calls: { message: string; items: unknown[] }[] = [];
  const settleToast: ((choice: string | undefined) => void)[] = [];
  const host = await openBackgroundHost(browser, () => ({}), {
    showInformationMessage: (message, items) => {
      calls.push({ message, items: [...items] });
      return new Promise((resolve) => settleToast.push(resolve));
    },
  });
  try {
    const a = await startBrowserChat(host);
    const input = host.chat.page.locator("[data-role='composer-input']");
    await input.fill("hello");
    await input.press("Enter");
    await host.settle();

    // Hide the Chat surface: both arriving requests are hidden attention.
    host.h.setViewVisible(false);
    const tools = host.h.toolsFor(a);
    void tools.mock.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: "t1", title: "Run tool", kind: "execute", status: "pending" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    } as never);
    void tools.mock.elicitationCreate({
      mode: "form", sessionId: "s1", message: "Which database?", elicitationId: "e1",
      requestedSchema: { properties: {} },
    } as never);
    await host.settle();
    expect(calls.length).toBe(1, "one toast for the simultaneous hidden attention");
    // The snapshot count is whatever had arrived at offer time (public toasts
    // are immutable; live counts stay in the overview) — 1 or 2 here.
    expect(calls[0]!.message).toMatch(/request(s)? needs? your answer/);
    expect(calls[0]!.items).toEqual(["Open conversation"]);

    // Same-episode growth never reissues the pending toast.
    void tools.mock.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: "t2", title: "Run more", kind: "execute", status: "pending" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    } as never);
    await host.settle();
    expect(calls.length).toBe(1);

    // Settle the episode through the REAL Chat UI (visible again).
    host.h.setViewVisible(true);
    await host.h.panel.activateChat(a, "overview");
    await host.settle();
    await host.chat.page.getByRole("button", { name: /^allow$/i }).first().click();
    await host.settle();
    // The same-episode second permission is now displayed — answer it too.
    await host.chat.page.getByRole("button", { name: /^allow$/i }).first().click();
    await host.settle();
    // Answer the form: submit the pending question card.
    await host.chat.page.locator(".elicitation-card").getByRole("button", { name: /send|submit|answer/i }).first().click();
    await host.settle();

    // A NEW hidden episode while the old toast promise still pends: no stack.
    host.h.setViewVisible(false);
    void tools.mock.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: "t3", title: "Run last", kind: "execute", status: "pending" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    } as never);
    await host.settle();
    expect(calls.length).toBe(1, "the pending old toast blocks a new one");

    // Stale Open after the episode settled: zero authority — the selection
    // stays wherever the user left it, nothing activates.
    const selectionBefore = host.h.panel.overview.snapshot().selection;
    settleToast[0]!("Open conversation");
    await host.settle();
    expect(host.h.panel.overview.snapshot().selection).toEqual(selectionBefore);

    // After the old promise settled, the current unoffered hidden episode is
    // offered exactly once.
    expect(calls.length).toBe(2);
    settleToast[1]!(undefined); // native dismissal of the new toast
    await host.settle();
    expect(calls.length).toBe(2, "dismissing the offered episode does not reissue");
    await noErrors(host);
  } finally {
    await host.contexts[0].close();
    await host.contexts[1].close();
  }
});

test("fake-clock stall, form exclusion, unacknowledged cancel and confirmed Restart survive Chat recreation; the retired owner's stale timer is inert", async ({ browser }) => {
  const ports = manualPorts();
  const host = await openBackgroundHost(
    browser,
    () => ({ prompt: () => new Promise(() => {}) }), // never settles
    { watchdogPorts: ports },
  );
  try {
    const a = await startBrowserChat(host);
    const input = host.chat.page.locator("[data-role='composer-input']");
    await input.fill("work forever");
    await input.press("Enter");
    await host.settle();
    const tools = host.h.toolsFor(a);
    const inits = tools.mock.received.initialize.length;

    // Fake-clock expiry: the warning appears in BOTH production surfaces.
    ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000 + 500);
    await host.settle();
    await expect(host.chat.page.locator("[data-role=stalled-card]")).toBeVisible();
    const card = host.overview.page.locator(`.card[data-chat-id='${a}']`);
    await expect(card).toContainText("Possibly stalled");

    // Pending user input (form) excludes the wait and clears the warning.
    void tools.mock.elicitationCreate({
      mode: "form", sessionId: "s1", message: "Which database?", elicitationId: "e1",
      requestedSchema: { properties: {} },
    } as never);
    await host.settle();
    await expect(host.chat.page.locator("[data-role=stalled-card]")).toHaveCount(0);
    await expect(card).not.toContainText("Possibly stalled");
    // Stale timer results forced through are inert while excluded.
    ports.fire();
    await host.settle();
    await expect(host.chat.page.locator("[data-role=stalled-card]")).toHaveCount(0);
    // End the wait without answering: dismiss the pending form card.
    await host.chat.page.getByRole("button", { name: /cancel|dismiss/i }).first().click();
    await host.settle();

    // Unacknowledged cancel: Stop → cancelRequested stays eligible; the
    // warning returns under the fake clock.
    await host.chat.page.locator("[data-role='composer-btn']").click(); // Stop
    await host.settle();
    expect(tools.mock.received.cancel.length).toBe(1);
    ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000 + 500);
    await host.settle();
    await expect(host.chat.page.locator("[data-role=stalled-card]")).toBeVisible();

    // Independent Chat recreation replays the warning with zero ACP calls.
    const rpc = host.h.rpcCount();
    host.h.disposeView();
    host.h.reResolve();
    await host.settle();
    await expect(host.chat.page.locator("[data-role=stalled-card]")).toBeVisible();
    expect(host.h.rpcCount()).toBe(rpc);

    // Confirmed Restart from the REAL overview card menu (named target):
    // arms the shared lease, reveals the Chat confirmation.
    await host.overview.page.locator(`.card[data-chat-id='${a}'] .card-menu`).click();
    await host.overview.page.getByRole("menuitem", { name: "Restart conversation…" }).click();
    await host.settle();
    const confirm = host.chat.page.locator("[data-role=restart-card]");
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Restart now" }).click();
    await host.settle();
    await host.settle();
    expect(tools.mock.received.initialize.length).toBe(inits + 1, "exactly one reconnect");
    expect(tools.mock.received.prompt.length).toBe(1, "never a prompt replay");
    await expect(host.chat.page.locator("[data-role=stalled-card]")).toHaveCount(0);
    await expect(host.overview.page.locator(`.card[data-chat-id='${a}']`)).not.toContainText("Possibly stalled");

    // The retired generation's stale timer is inert even when forced.
    ports.fire();
    await host.settle();
    await expect(host.chat.page.locator("[data-role=stalled-card]")).toHaveCount(0);
    await noErrors(host);
  } finally {
    await host.contexts[0].close();
    await host.contexts[1].close();
  }
});

test("expiry itself never emits controls — only the user's clicks do", async ({ context }) => {
  const r = await openRenderer(context);
  await r.showChat({ ...CHAT });
  await turnRunning(r);
  const before = (await r.sent()).length;
  await stall(r);
  await expect(r.page.locator("[data-role=stalled-card]")).toBeVisible();
  const outgoing = (await r.sent()).slice(before);
  expect(outgoing).toEqual([]); // no automatic cancel/restart/replay from the host push
  expect(r.pageErrors()).toEqual([]);
});

test("the native card X is host-relayed: it hides both surfaces, survives a re-presentation and clears on healthy", async ({ browser }) => {
  const ports = manualPorts();
  const host = await openBackgroundHost(
    browser,
    () => ({ prompt: () => new Promise(() => {}) }), // never settles
    { watchdogPorts: ports },
  );
  try {
    const a = await startBrowserChat(host);
    const input = host.chat.page.locator("[data-role='composer-input']");
    await input.fill("work forever");
    await input.press("Enter");
    await host.settle();

    ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000 + 500);
    await host.settle();
    const card = host.chat.page.locator("[data-role=stalled-card]");
    const overviewCard = host.overview.page.locator(`.card[data-chat-id='${a}']`);
    const overviewHealth = overviewCard.locator(".card-health");
    const overviewMain = overviewCard.locator(".card-main");
    await expect(card).toBeVisible();
    await expect(overviewHealth).toBeVisible();

    await card.getByRole("button", { name: "Dismiss inactivity warning" }).click();
    await host.settle();
    await expect(card).toHaveCount(0);
    await expect(overviewHealth).toBeHidden();
    await expect(overviewMain).not.toHaveAttribute("aria-label", /possibly stalled/);

    // A destroyed/recreated native Chat rehydrates the host dismissal silently.
    host.h.disposeView();
    host.h.reResolve();
    await host.settle();
    await expect(card).toHaveCount(0);
    await expect(overviewHealth).toBeHidden();

    // Healthy (an excluded user wait) clears the fact; a later stall shows again.
    const tools = host.h.toolsFor(a);
    void tools.mock.elicitationCreate({
      mode: "form", sessionId: "s1", message: "Which database?", elicitationId: "e1",
      requestedSchema: { properties: {} },
    } as never);
    await host.settle();
    await expect(overviewHealth).toBeHidden();
    await host.chat.page.getByRole("button", { name: /cancel|dismiss/i }).first().click();
    await host.settle();
    ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000 + 500);
    await host.settle();
    await expect(card).toBeVisible();
    await expect(overviewHealth).toBeVisible();
    await noErrors(host);
  } finally {
    await host.contexts[0].close();
    await host.contexts[1].close();
  }
});
