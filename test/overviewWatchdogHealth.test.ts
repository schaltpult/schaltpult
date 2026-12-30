// 06.3-08 (§15.3 step 5, Task 3): the unified §10.1 launcher behind every New
// entry point and the AO-11 palette/card close-guard parity — driven through
// the shared host harness (real panel controller + real registry).

import assert from "node:assert/strict";
import { flushTwice, attachFiles, loadHostPanel, startChatted, startChat, activateChat, waitUntil, type HostHarness } from "./support/panelHostHarness.js";
import { overviewRenderer, textOf, type Element as FakeElement } from "./support/fakeDom.js";
import { DEFAULT_INACTIVITY_WARNING_SECONDS } from "../src/host/turnWatchdog.js";
import type { OverviewPermittedAction } from "../src/agentOverview/contract.js";
import { snapshotOf, workingCard } from "./support/overviewFixtures.js";
import { validateOverviewIntent } from "../src/agentOverview/overviewIntentValidator.js";
import { BROWSER_ROOTS_ACTIONS } from "../src/agentOverview/rootsProjection.js";
import { createRootsPresentation } from "../src/server/rootsPresentation.js";
import { manualPorts } from "./support/manualTimer.js";
import { createChatApplication } from "../src/application/chatApplication.js";
import { fakeChat } from "./support/fakeChat.js";
import { hostDepsStub, registryStub } from "./support/panelStubs.js";
import { noopLog } from "../src/util/log.js";
import type { TurnState } from "../src/domain/turn.js";

type PanelHandle = HostHarness["panel"];

function lastView(h: HostHarness, view: string): Record<string, unknown> | undefined {
  return [...h.posts].reverse().find((p) => p.t === "view" && p.view === view);
}
describe("overview watchdog health (08-04)", () => {
  // --- deterministic injected clock/timer (no sleeps) ---------------------
  const stallClock = (ports: ReturnType<typeof manualPorts>) =>
    ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000 + 1_000);

  async function twoChatsStallingA(): Promise<{
    h: HostHarness;
    a: string;
    b: string;
    ports: ReturnType<typeof manualPorts>;
    settlePrompt: (r: unknown) => void;
  }> {
    const ports = manualPorts();
    const resolvers: ((r: unknown) => void)[] = [];
    const h = loadHostPanel(
      () => ({
        prompt: () => new Promise((resolve) => resolvers.push(resolve as (r: unknown) => void)),
      }),
      undefined,
      { watchdogPorts: ports },
    );
    const a = await startChat(h);
    const b = await startChat(h);
    await activateChat(h, a); // chat/send requires the chat view
    await h.receive({ command: "chat/send", chatId: a, text: "work" });
    await flushTwice();
    await activateChat(h, b); // B selected while A goes silent
    return {
      h,
       a,
       b,
       ports,
       settlePrompt: (r) => {
         for (const resolve of resolvers) resolve(r);
       },
    };
  }

  it("independent possibly-stalled health rides the card without changing primary, counts or selection", async () => {
    const { h, a, b, ports } = await twoChatsStallingA();
    const before = h.panel.overview.snapshot();
    stallClock(ports);
    const after = h.panel.overview.snapshot();
    const cardA = after.cards.find((c) => c.chatId === a)!;
    const cardB = after.cards.find((c) => c.chatId === b)!;
    assert.equal(cardA.primary, "working", "health never replaces the primary state");
    assert.equal(cardA.health?.state, "possibly-stalled");
    assert.equal(cardA.health?.thresholdSeconds, DEFAULT_INACTIVITY_WARNING_SECONDS);
    assert.ok((cardA.health?.secondsSinceProgress ?? 0) >= DEFAULT_INACTIVITY_WARNING_SECONDS);
    assert.equal(cardB.health, undefined, "A's warning cannot appear on B");
    assert.deepEqual(after.counts, before.counts, "no invented failure/error count");
    assert.deepEqual(after.selection, before.selection, "health selects nothing");
  });

  it("progress and settlement clear owner health; a redraw/reload has no timing or automatic actions", async () => {
    const { h, a, ports, settlePrompt } = await twoChatsStallingA();
    stallClock(ports);
    assert.equal(h.panel.overview.snapshot().cards.find((c) => c.chatId === a)!.health?.state, "possibly-stalled");

    // Accepted progress clears the warning wholesale.
    h.toolsFor(a).mock.emitSessionUpdate("s1", {
      sessionUpdate: "agent_message_chunk",
      messageId: "m1",
      content: { type: "text", text: "still here" },
    });
    await flushTwice();
    assert.equal(h.panel.overview.snapshot().cards.find((c) => c.chatId === a)!.health, undefined);

    // Re-stall, then settle the turn — settlement clears health too.
    stallClock(ports);
    assert.equal(h.panel.overview.snapshot().cards.find((c) => c.chatId === a)!.health?.state, "possibly-stalled");
    settlePrompt({ stopReason: "end_turn" });
    await flushTwice();

    const rpcBefore = h.rpcCount();
    const cancelsBefore = h.toolsFor(a).mock.received.cancel.length;
    const postsBefore = h.posts.length;
    h.reResolve(); // view recreation replay
    await flushTwice();
    assert.equal(h.rpcCount(), rpcBefore, "reload sends no ACP RPCs");
    assert.equal(h.toolsFor(a).mock.received.cancel.length, cancelsBefore, "reload cancels nothing");
    const healthPosts = h.posts.slice(postsBefore).filter((p) => p.t === "turn-health");
    assert.ok(healthPosts.every((p) => p.health === null), "no stale warning replays after settlement");
  });

  it("named Cancel targets A without switching B; Restart hint appears only while a turn is live", async () => {
    const { h, a, b, ports } = await twoChatsStallingA();
    stallClock(ports);
    const cardA = h.panel.overview.snapshot().cards.find((c) => c.chatId === a)!;
    assert.ok(cardA.permittedActions.includes("cancel-turn"));
    assert.ok(cardA.permittedActions.includes("restart-request"), "restart hint while the turn is live");
    const cardB = h.panel.overview.snapshot().cards.find((c) => c.chatId === b)!;
    assert.ok(!cardB.permittedActions.includes("restart-request"), "idle chat gets no restart hint");

    h.panel.overviewActions.cancelTurn(a);
    await flushTwice();
    assert.equal(h.toolsFor(a).mock.received.cancel.length, 1, "A cancelled exactly once");
    assert.equal(h.toolsFor(b).mock.received.cancel.length, 0, "B untouched");
    assert.deepEqual(
      h.panel.overview.snapshot().selection,
      { t: "conversation", chatId: b },
      "cancelling A never switches the selection to or from B",
    );
  });

  // --- renderer path (compiled overview bundle through shared fakeDom) ----
  const rendererActions = ["rename", "cancel-turn", "stop-and-close", "new-with-agent"] as const;

  function items(r: ReturnType<typeof overviewRenderer>): FakeElement[] {
    const list = r.root.find((e) => e.dataset.role === "overview-list")!;
    return list.children.filter((c) => c.dataset.chatId);
  }

  it("renderer shows health as text beside the unchanged state; Restart the agent… menu stays keyed to its card", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snapshotOf(1, [
      workingCard("a", {
        directoryFull: "/ws",
        permittedActions: ["rename", "cancel-turn", "restart-request", "stop-and-close", "new-with-agent"],
        health: { state: "possibly-stalled", thresholdSeconds: 300, secondsSinceProgress: 301.5, dismissed: false, generation: 1, turnToken: 1 },
      }),
      workingCard("b", { directoryFull: "/ws", permittedActions: [...rendererActions] }),
    ]) });
    const itemA = items(r).find((c) => c.dataset.chatId === "a")!;
    const textA = textOf(itemA);
    assert.ok(textA.includes("Possibly stalled"), "health text rendered");
    assert.ok(textA.includes("301.5") && textA.includes("300"), "threshold/last-progress explanation");
    assert.ok(textA.includes("Working"), "primary state word retained");
    assert.ok(!textOf(items(r).find((c) => c.dataset.chatId === "b")!).includes("Possibly stalled"));

    // A's menu offers Restart the agent… and emits the named request for A only.
    (itemA.find((c) => c.classList.contains("card-menu")) as FakeElement).click();
    const menu = itemA.find((e) => e.dataset.menuFor === "a")!;
    const restart = menu.children.find((c) => (c.textContent ?? "").startsWith("Restart"))!;
    assert.ok(restart, "Restart the agent… menu item present");
    restart.click();
    const userIntents = r.sent.filter((m) => m.command !== "overview/ready" && m.command !== "overview/local-ui");
    assert.deepEqual(userIntents, [{ command: "overview/restart-request", chatId: "a" }]);

    // B (no restart hint) must not gain a Restart item.
    const itemB = items(r).find((c) => c.dataset.chatId === "b")!;
    (itemB.find((c) => c.classList.contains("card-menu")) as FakeElement).click();
    const menuB = itemB.find((e) => e.dataset.menuFor === "b")!;
    assert.ok(!menuB.children.some((c) => (c.textContent ?? "").startsWith("Restart")), "no Restart on the healthy card");
  });

  it("only live named restart requests pass the bridge — forged targets and absent offers are rejected", () => {
    const state = { openChatIds: ["chat-1", "chat-2"], restartOfferedChatIds: ["chat-1"] };
    assert.deepEqual(
      validateOverviewIntent({ command: "overview/restart-request", chatId: "chat-1" }, state),
      { accepted: true, intent: { command: "overview/restart-request", chatId: "chat-1" } },
    );
    // No live host offer: rejected before any mutation.
    assert.deepEqual(
      validateOverviewIntent({ command: "overview/restart-request", chatId: "chat-2" }, state),
      { accepted: false, reason: "no restart offer for this chat" },
    );
    // Arbitrary/foreign targets and malformed payloads.
    assert.deepEqual(
      validateOverviewIntent({ command: "overview/restart-request", chatId: "chat-9" }, state),
      { accepted: false, reason: "chatId is not an open chat" },
    );
    assert.equal(
      validateOverviewIntent({ command: "overview/restart-request", chatId: "chat-1", method: "session/prompt", file: "/etc/passwd", agent: "other" }, state).accepted,
      false,
      "action-shaped extra fields reject the payload",
    );
  });

  it("a hidden panel makes even the focused chat's card hidden attention (visibility = displayed in a VISIBLE Chat)", async () => {
    const shown: { message: string; items: unknown[] }[] = [];
    const h = loadHostPanel(() => ({}), undefined, {
      showInformationMessage: (message, items) => {
        shown.push({ message, items: [...items] });
        return Promise.resolve(undefined);
      },
    });
    const a = await startChat(h);
    await h.receive({ command: "chat/send", chatId: a, text: "hello" });
    await flushTwice();
    h.setViewVisible(false); // the whole Chat surface is hidden
    void h.toolsFor(a).mock.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: "t1", title: "Run tool", kind: "execute", status: "pending" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
    await flushTwice();
    await flushTwice();
    assert.equal(shown.length, 1, "the focused chat's card is hidden when the panel is hidden");
    assert.deepEqual(shown[0]!.items, ["Open chat"]);
    assert.equal(h.registry.get(a)!.chat.pendingInteractions().length, 1, "the request is retained, never answered");
  });

  it("overview restart request reveals the named confirmation deliberately; keeping it has zero process effects", async () => {
    const { h, a, b, ports } = await twoChatsStallingA();
    stallClock(ports);
    const initsBefore = h.toolsFor(a).mock.received.initialize.length;
    const cancelsBefore = h.toolsFor(a).mock.received.cancel.length;

    h.panel.overviewActions.restartRequest(a);
    await flushTwice();
    assert.deepEqual(
      h.panel.overview.snapshot().selection,
      { t: "conversation", chatId: a },
      "the request deliberately reveals its confirmation surface (user action)",
    );
    const card = h.posts.filter((p) => p.t === "restart" && p.chatId === a);
    assert.ok(card.length >= 1 && card[card.length - 1].confirmRestart === true, "named confirmation pushed");
    assert.equal(h.toolsFor(a).mock.received.initialize.length, initsBefore, "arming kills nothing");
    assert.equal(h.toolsFor(a).mock.received.cancel.length, cancelsBefore, "arming cancels nothing");

    // Keeping the conversation disarms the lease with zero effects.
    await h.receive({ command: "recovery/restart-cancel", chatId: a });
    assert.equal(h.toolsFor(a).mock.received.initialize.length, initsBefore);
    assert.equal(h.toolsFor(a).mock.received.cancel.length, cancelsBefore);
    assert.equal(h.rpcCount() > 0, true); // harness sanity: counters live

    // A refused (ineligible) request selects nothing and arms nothing.
    const bInits = h.toolsFor(b).mock.received.initialize.length;
    h.panel.overviewActions.restartRequest(b); // idle chat — not offered
    await flushTwice();
    assert.equal(h.toolsFor(b).mock.received.initialize.length, bInits);
    assert.deepEqual(h.panel.overview.snapshot().selection, { t: "conversation", chatId: a });
  });

  it("replacement/closure during confirmation invalidates it; confirm happens exactly once and never replays", async () => {
    const { h, a, ports } = await twoChatsStallingA();
    stallClock(ports);
    const toolsA = h.toolsFor(a); // capture before any registry close (harness mapping shifts)
    const initsBefore = h.toolsFor(a).mock.received.initialize.length;

    h.panel.overviewActions.restartRequest(a);
    await flushTwice();

    // Close the chat while the confirmation is outstanding — the lease dies
    // with the member; nothing restarts afterwards.
    h.panel.overviewActions.closeRequest(a); // busy turn → guarded confirmation
    await flushTwice();
    await flushTwice();
    h.panel.overviewActions.closeConfirm(a);
    await flushTwice();
    await flushTwice();
    assert.equal(h.registry.all().length, 1, "only chat A closed; the confirmation died with it");
    assert.ok(!h.panel.overview.restartOfferedChatIds().includes(a), "no restart offer for a closed chat");
    assert.equal(toolsA.mock.received.initialize.length, initsBefore, "no restart fired");

    // Fresh harness (the closed chat breaks the harness chat→mock mapping):
    // confirmed restart retires exactly once — repeat confirm inert, no replay.
    const fresh = await twoChatsStallingA();
    stallClock(fresh.ports);
    const toolsF = fresh.h.toolsFor(fresh.a);
    const fInits = toolsF.mock.received.initialize.length;
    fresh.h.panel.overviewActions.restartRequest(fresh.a);
    await flushTwice();
    await fresh.h.receive({ command: "recovery/restart-confirm", chatId: fresh.a });
    await flushTwice();
    await flushTwice();
    assert.equal(toolsF.mock.received.initialize.length, fInits + 1, "restart reconnected exactly once");
    await fresh.h.receive({ command: "recovery/restart-confirm", chatId: fresh.a }); // repeated
    await flushTwice();
    await flushTwice();
    assert.equal(toolsF.mock.received.initialize.length, fInits + 1, "repeat confirm is inert");
    assert.equal(toolsF.mock.received.prompt.length, 1, "never a prompt replay");
  });
});
