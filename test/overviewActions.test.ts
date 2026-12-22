// 06.3-08 (§15.3 step 5, Task 3): the unified §10.1 launcher behind every New
// entry point and the AO-11 palette/card close-guard parity — driven through
// the shared host harness (real panel controller + real registry).

import assert from "node:assert/strict";
import { flushTwice, loadHostPanel, startChatted, startChat, activateChat, type HostHarness } from "./support/panelHostHarness.js";
import { overviewRenderer, type Element as FakeElement } from "./support/fakeDom.js";
import { DEFAULT_INACTIVITY_WARNING_SECONDS } from "../src/host/turnWatchdog.js";
import type { CardSummary, OverviewPermittedAction, OverviewSnapshot } from "../src/agentOverview/contract.js";
import { validateOverviewIntent } from "../src/agentOverview/overviewIntentValidator.js";
import { BROWSER_ROOTS_ACTIONS } from "../src/agentOverview/rootsProjection.js";
import { createRootsPresentation } from "../src/server/rootsPresentation.js";
import { manualPorts } from "./support/manualTimer.js";

type PanelHandle = HostHarness["panel"];

function lastView(h: HostHarness, view: string): Record<string, unknown> | undefined {
  return [...h.posts].reverse().find((p) => p.t === "view" && p.view === view);
}

describe("unified New-conversation launcher (06.3-08 §10.1)", () => {
  it("New prefills the current conversation's agent/cwd; cancel before registration creates no card and returns to it", async () => {
    const h = loadHostPanel();
    const first = await startChatted(h);
    h.panel.commands.newConversation();
    const welcome = lastView(h, "welcome");
    assert.ok(welcome, "launcher opens the welcome view");
    assert.deepEqual(welcome!.prefill, { agentName: "demo-agent", cwdDir: "/w", returnChatId: first });
    assert.equal(h.registry.all().length, 1, "cancel-pending: still exactly one conversation");
    await h.receive({ command: "welcome/launcher-cancel" });
    const shown = lastView(h, "show-chat");
    assert.equal(shown?.chatId, first, "cancel returns to the previous displayed conversation");
    assert.equal(h.registry.all().length, 1, "no phantom card from the cancelled launcher");
  });

  it("Start conversation registers exactly one new conversation with the shown directory", async () => {
    const h = loadHostPanel();
    await startChatted(h);
    h.panel.commands.newConversation();
    await h.receive({ command: "welcome/click", name: "demo-agent", cwdDir: "/w" });
    assert.equal(h.registry.all().length, 2, "exactly one registration");
    assert.equal(h.registry.all().filter((e) => e.cwd === "/w").length, 2, "prefilled cwd carried");
  });

  it("Change folder… re-picks the launcher directory through the native picker", async () => {
    const h = loadHostPanel(undefined, undefined, {
      pickFolder: () => Promise.resolve("/other"),
    });
    await startChatted(h);
    h.panel.commands.newConversation();
    await h.receive({ command: "welcome/change-folder" });
    const welcome = lastView(h, "welcome");
    assert.equal((welcome!.prefill as { cwdDir: string }).cwdDir, "/other");
  });
});

describe("palette/card close-guard parity (06.3-08 §10.3/AO-11)", () => {
  async function chattedWithDraft(): Promise<{ h: HostHarness; chatId: string }> {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    // A draft alone arms the §10.4 confirmation (no destructive bypass).
    await h.receive({ command: "chat/draft", chatId, text: "unsent" });
    return { h, chatId };
  }

  it("the palette stop routes through the SAME guard: drafted chat gets the confirmation, not a teardown", async () => {
    let picked: unknown;
    const h = loadHostPanel(undefined, undefined, { pickResult: () => picked });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/draft", chatId, text: "unsent" });
    picked = { chatId };
    await h.panel.commands.stopChat();
    assert.equal(h.quickPicks.length, 1, "one pick");
    const items = h.quickPicks[0] as { label: string; description: string; detail: string; chatId: string }[];
    assert.equal(items[0].chatId, chatId);
    assert.ok(items[0].description.length > 0, "state shown");
    assert.ok(items[0].detail.includes("demo-agent"), "agent shown");
    assert.ok(
      h.posts.some((p) => p.t === "close/confirm" && p.chatId === chatId),
      "the guard armed the single host-owned confirmation",
    );
    assert.equal(h.registry.all().length, 1, "the chat was NOT torn down without approval");
  });

  it("the card close-request rides the same guard; approval then closes exactly once", async () => {
    const { h, chatId } = await chattedWithDraft();
    h.panel.overviewActions.closeRequest(chatId);
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(h.posts.some((p) => p.t === "close/confirm" && p.chatId === chatId));
    assert.equal(h.registry.all().length, 1, "guard holds without approval");
    h.panel.overviewActions.closeConfirm(chatId);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(h.registry.all().length, 0, "approval tears down exactly once");
    assert.ok(!h.posts.some((p) => p.t === "view" && p.view === "welcome" && (p as { prefill?: unknown }).prefill !== undefined));
  });

  it("close-cancel settles the confirmation and keeps the conversation", async () => {
    const { h, chatId } = await chattedWithDraft();
    h.panel.overviewActions.closeRequest(chatId);
    await new Promise((r) => setTimeout(r, 0));
    h.panel.overviewActions.closeCancel(chatId);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(h.registry.all().length, 1, "Keep open keeps the conversation");
  });

  it("close-cancel withdraws the stop guard so a late close-stop cannot close the chat", async () => {
    const { h, chatId } = await chattedWithDraft();
    h.panel.overviewActions.closeRequest(chatId);
    await new Promise((r) => setTimeout(r, 0));
    h.panel.overviewActions.closeCancel(chatId);
    await new Promise((r) => setTimeout(r, 0));
    await h.receive({ command: "chat/close-stop", chatId });
    assert.equal(h.registry.all().length, 1, "Keep withdrew the guarded confirmation");
  });
});

describe("overview view-title actions (06.3-08 §8.2/§10.2/§10.3)", () => {
  it("find opens the attention-ranked Quick Pick; nextInput is a visible no-op at zero targets", async () => {
    const h = loadHostPanel();
    await startChat(h);
    await h.panel.overviewActions.find();
    assert.equal(h.quickPicks.length, 1);
    h.panel.overviewActions.nextInput(); // zero needs-input chats → info message, no crash
    assert.equal(h.registry.all().length, 1);
    const notice = [...h.posts].reverse().find((p) => p.t === "message/set") as
      { message?: { code?: string; text?: string } } | undefined;
    assert.equal(notice?.message?.code, "overview.none-need-input");
    assert.equal(notice?.message?.text, "No conversation needs input.");
  });

  it("overview rename shares the one title write (overview card + Chat header + snapshot)", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    h.panel.overviewActions.rename(chatId, "Renamed");
    assert.equal(
      h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId)!.title,
      "Renamed",
    );
  });
});

describe("untargeted Next input (07-02 IN-01, §8.2)", () => {
  const needsInput = (h: HostHarness, chatId: string, toolCallId: string) =>
    void h.toolsFor(chatId).mock.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId, title: "run tests", kind: "other" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    } as never);

  it("arrivals update counts without selection changes; nextInput cycles creation order with zero ACP RPCs", async () => {
    const h = loadHostPanel();
    const a = await startChatted(h);
    const b = await startChatted(h);
    needsInput(h, a, "t-a");
    needsInput(h, b, "t-b");
    await flushTwice();
    await flushTwice();

    const arrived = h.panel.overview.snapshot();
    assert.equal(arrived.counts.needsInput, 2, "counts stay live");
    assert.deepEqual(arrived.selection, { t: "conversation", chatId: b }, "arrival never changes selection (still the last-started chat)");

    const rpcBefore = h.rpcCount();
    h.panel.overviewActions.nextInput();
    await flushTwice();
    assert.deepEqual(h.panel.overview.snapshot().selection, { t: "conversation", chatId: a }, "first target is the earliest in creation order");
    h.panel.overviewActions.nextInput();
    await flushTwice();
    assert.deepEqual(h.panel.overview.snapshot().selection, { t: "conversation", chatId: b }, "then the next in creation order");
    assert.equal(h.rpcCount(), rpcBefore, "attention navigation sends no ACP RPC");
  });

  it("a removed source card's stale payload cannot prevent targeting valid attention chats", async () => {
    const h = loadHostPanel();
    const stale = await startChatted(h);
    const live = await startChatted(h);
    // the stale source card disappears (draft-free direct close) while an
    // already-open renderer's menu payload may still name it
    h.panel.overviewActions.closeRequest(stale);
    await flushTwice();
    await flushTwice();
    assert.equal(h.registry.all().length, 1, "the source card is gone");

    needsInput(h, live, "t-live");
    await flushTwice();
    await flushTwice();
    h.panel.overviewActions.nextInput();
    await flushTwice();
    assert.deepEqual(
      h.panel.overview.snapshot().selection,
      { t: "conversation", chatId: live },
      "the untargeted action still reaches the only valid target",
    );
  });
});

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
    } as never);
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
  function rcard(chatId: string, extra: Partial<CardSummary> = {}): CardSummary {
    return {
      chatId,
      title: `Conversation ${chatId}`,
      agentDisplayName: "demo-agent",
      agentKey: "demo-agent",
      directoryLabel: "ws",
      directoryFull: "/ws",
      primary: "working",
      unread: false,
      draft: false,
      permittedActions: ["rename", "cancel-turn", "stop-and-close", "new-with-agent"],
      ...extra,
    };
  }

  function rsnap(rev: number, cards: readonly CardSummary[], extra: Partial<OverviewSnapshot> = {}): OverviewSnapshot {
    return { overviewRev: rev, selection: { t: "none" }, cards, counts: { open: cards.length }, ...extra };
  }

  function textOf(el: FakeElement): string {
    const walk = (e: FakeElement): string => (e.textContent ?? "") + e.children.map(walk).join("");
    return walk(el);
  }

  function items(r: ReturnType<typeof overviewRenderer>): FakeElement[] {
    const list = r.root.find((e) => e.dataset.role === "overview-list")!;
    return list.children.filter((c) => c.dataset.chatId);
  }

  it("renderer shows health as text beside the unchanged state; Restart… menu stays keyed to its card", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: rsnap(1, [
      rcard("a", {
        permittedActions: ["rename", "cancel-turn", "restart-request", "stop-and-close", "new-with-agent"],
        health: { state: "possibly-stalled", thresholdSeconds: 300, secondsSinceProgress: 301.5, dismissed: false, generation: 1, turnToken: 1 },
      }),
      rcard("b"),
    ]) });
    const itemA = items(r).find((c) => c.dataset.chatId === "a")!;
    const textA = textOf(itemA);
    assert.ok(textA.includes("Possibly stalled"), "health text rendered");
    assert.ok(textA.includes("301.5") && textA.includes("300"), "threshold/last-progress explanation");
    assert.ok(textA.includes("Working"), "primary state word retained");
    assert.ok(!textOf(items(r).find((c) => c.dataset.chatId === "b")!).includes("Possibly stalled"));

    // A's menu offers Restart… and emits the named request for A only.
    (itemA.find((c) => c.classList.contains("card-menu")) as FakeElement).click();
    const menu = itemA.find((e) => e.dataset.menuFor === "a")!;
    const restart = menu.children.find((c) => (c.textContent ?? "").startsWith("Restart"))!;
    assert.ok(restart, "Restart… menu item present");
    restart.click();
    const userIntents = r.sent.filter((m) => m.command !== "overview/ready" && m.command !== "overview/local-ui");
    assert.deepEqual(userIntents, [{ command: "overview/restart-request", chatId: "a" }]);

    // B (no restart hint) must not gain a Restart item.
    const itemB = items(r).find((c) => c.dataset.chatId === "b")!;
    (itemB.find((c) => c.classList.contains("card-menu")) as FakeElement).click();
    const menuB = itemB.find((e) => e.dataset.menuFor === "b")!;
    assert.ok(!menuB.children.some((c) => (c.textContent ?? "").startsWith("Restart")), "no Restart on the healthy card");
  });

  it("a health snapshot preserves focus, the open rename input and selection; no automatic action fires", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: rsnap(1, [rcard("a"), rcard("b")], { selection: { t: "conversation", chatId: "a" } }) });
    const btnA = items(r).find((c) => c.dataset.chatId === "a")!.find((c) => c.classList.contains("card-main")) as FakeElement;
    btnA.dispatch("keydown", { key: "F2" });
    const itemA = items(r).find((c) => c.dataset.chatId === "a")!;
    const input = itemA.find((c) => c.classList.contains("card-rename"))!;
    assert.ok(input, "rename input mounted");

    // Background health snapshot arrives while renaming.
    r.receive({ t: "overview", snapshot: rsnap(2, [
      rcard("a", { health: { state: "possibly-stalled", thresholdSeconds: 300, secondsSinceProgress: 300.2, dismissed: false, generation: 1, turnToken: 1 } }),
      rcard("b"),
    ], { selection: { t: "conversation", chatId: "a" } }) });
    const inputAfter = itemA.find((c) => c.classList.contains("card-rename"));
    assert.strictEqual(inputAfter, input, "rename input identity preserved");
    assert.strictEqual(r.document.activeElement, input, "focus stays in the rename input");
    assert.ok(items(r).find((c) => c.dataset.chatId === "a")!.classList.contains("selected"));
    const userIntents = r.sent.filter((m) => m.command !== "overview/ready" && m.command !== "overview/local-ui");
    assert.deepEqual(userIntents, [], "rendering health emits no intent of any kind");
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
    } as never);
    await flushTwice();
    await flushTwice();
    assert.equal(shown.length, 1, "the focused chat's card is hidden when the panel is hidden");
    assert.deepEqual(shown[0]!.items, ["Open conversation"]);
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

// 21-02 (T-21-01): the three child-targeted overview intents — memberChatId +
// announced-child membership + childTargetOf shape + strict key allowlist,
// all BEFORE any host mutation. Forged payloads are inert.
describe("overview child intents (21-02 OVER-01/02, T-21-01)", () => {
  const state = {
    openChatIds: ["chat-1", "chat-2"],
    childIdsByChat: { "chat-1": ["c1", "c2"], "chat-2": ["c9"] } as Record<string, readonly string[]>,
  };
  const childCommands = ["overview/select-child", "overview/toggle-expand", "overview/child-cancel"] as const;

  it("accepts a member chat + announced child with the strict key set", () => {
    for (const command of childCommands) {
      assert.deepEqual(
        validateOverviewIntent({ command, chatId: "chat-1", childId: "c1" }, state),
        { accepted: true, intent: { command, chatId: "chat-1", childId: "c1" } },
        command,
      );
    }
  });

  it("rejects a non-member childId before any host mutation", () => {
    for (const command of childCommands) {
      assert.equal(
        validateOverviewIntent({ command, chatId: "chat-1", childId: "cX" }, state).accepted,
        false,
        `${command}: unannounced child is inert`,
      );
    }
  });

  it("rejects a childId belonging to ANOTHER root", () => {
    for (const command of childCommands) {
      assert.equal(
        validateOverviewIntent({ command, chatId: "chat-1", childId: "c9" }, state).accepted,
        false,
        `${command}: another root's child is not this chat's member`,
      );
    }
  });

  it("rejects an over-length childId (MAX_CHILD_ID_LENGTH shape bound)", () => {
    for (const command of childCommands) {
      assert.equal(
        validateOverviewIntent({ command, chatId: "chat-1", childId: "c".repeat(129) }, state).accepted,
        false,
        command,
      );
    }
  });

  it("rejects unexpected extra fields (restart-request-style strict allowlist)", () => {
    for (const command of childCommands) {
      assert.equal(
        validateOverviewIntent(
          { command, chatId: "chat-1", childId: "c1", method: "session/prompt", file: "/etc/passwd" },
          state,
        ).accepted,
        false,
        command,
      );
    }
  });

  it("still gates on memberChatId first — unknown chat rejects", () => {
    for (const command of childCommands) {
      assert.equal(
        validateOverviewIntent({ command, chatId: "chat-9", childId: "c1" }, state).accepted,
        false,
        command,
      );
    }
  });

  it("root-only commands still validate unchanged (regression)", () => {
    assert.deepEqual(
      validateOverviewIntent({ command: "overview/activate", chatId: "chat-2" }, state),
      { accepted: true, intent: { command: "overview/activate", chatId: "chat-2" } },
    );
    assert.equal(
      validateOverviewIntent({ command: "overview/activate", chatId: "chat-9" }, state).accepted,
      false,
    );
  });
});

// 52-04 (HEALTH-02): the browser's per-root action hints. The channel injects
// the narrowing callback; the presentation stays a pure consumer of facts.
describe("browser per-root action hints (52-04, HEALTH-02)", () => {
  type Phase = "idle" | "running" | "waiting" | "cancelRequested";
  type FakeRoot = { chatId: string; turn: { phase: Phase; pending?: number } };

  function browserRuntime(roots: readonly FakeRoot[]) {
    const entries = new Map(roots.map(root => [root.chatId, {
      chatId: root.chatId,
      agentName: "demo-agent",
      cwd: "/w",
      chat: {
        state: () => ({ background: [], lifecycle: { phase: "ready" }, turn: root.turn }),
        queuedProjection: () => ({ count: 0 }),
        pendingInteractions: () => [],
        connectionIdentity: () => undefined,
        sessionTitle: () => undefined,
      },
    }]));
    const facts = roots.map((root, index) => ({
      chatId: root.chatId,
      agentName: "demo-agent",
      cwd: "/w",
      ordinal: index + 1,
      state: { lifecycle: { phase: "ready" }, turn: root.turn, creatingSession: false },
      pendingInteractions: [],
    }));
    return {
      application: () => ({ facts: { all: () => facts }, registry: { get: (id: string) => entries.get(id) } }),
      titles: () => ({ titleOf: () => undefined }),
    } as never;
  }

  it("applies the per-root narrowing ahead of the injected set and browser default", () => {
    const presentation = createRootsPresentation({
      runtime: browserRuntime([
        { chatId: "running", turn: { phase: "running" } },
        { chatId: "waiting", turn: { phase: "waiting", pending: 1 } },
      ]),
      permittedActions: ["rename"],
      permittedActionsFor: (root) => {
        const actions: OverviewPermittedAction[] = ["rename", "stop-and-close", "new-with-agent"];
        if (root.turn.phase === "running" || root.turn.phase === "waiting" || root.turn.phase === "cancelRequested") {
          actions.push("cancel-turn");
        }
        if (root.chatId === "running") actions.push("restart-request");
        return actions;
      },
    });
    const cards = presentation.snapshot()!.cards;
    assert.deepEqual(
      cards.find(card => card.chatId === "running")!.permittedActions,
      ["rename", "stop-and-close", "new-with-agent", "cancel-turn", "restart-request"],
    );
    assert.deepEqual(
      cards.find(card => card.chatId === "waiting")!.permittedActions,
      ["rename", "stop-and-close", "new-with-agent", "cancel-turn"],
      "waiting can cancel but is not restart-eligible",
    );
  });

  it("falls back to the injected set, then to the browser default", () => {
    const roots: FakeRoot[] = [{ chatId: "one", turn: { phase: "idle" } }];
    const injected = createRootsPresentation({ runtime: browserRuntime(roots), permittedActions: ["rename"] });
    assert.deepEqual(injected.snapshot()!.cards[0].permittedActions, ["rename"]);
    const fallback = createRootsPresentation({ runtime: browserRuntime(roots) });
    assert.deepEqual(fallback.snapshot()!.cards[0].permittedActions, BROWSER_ROOTS_ACTIONS);
  });
});
