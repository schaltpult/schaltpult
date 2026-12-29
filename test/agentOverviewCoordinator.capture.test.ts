import { createProjectFacts } from "../src/application/projectFacts.js";
// 06.3-05 Task 1 (§16.2 group 2): host coordinator races/selection/unread/
// neighbor/draft-preservation/publication tests. All against the factory
// seam with injected registry/chatService/display-store fakes — no webview.

import assert from "node:assert/strict";
import type { ChatRegistry } from "../src/chat/chatRegistry.js";
import { createChatOpRouter, createChatRegistry } from "../src/chat/chatRegistry.js";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import { provisionalBinding } from "../src/connection/sessionBinding.js";
import { createOverviewCoordinator } from "../src/agentOverview/coordinator.js";
import { noopLog } from "../src/util/log.js";
import {
  chatOf,
  createHostHarness,
  makeFakeChat as makeChat,
  makeFakeChatService as makeChatService,
  makeFakeRegistry as makeRegistry,
  treeRowOf,
  type FakeChat,
  type FakeInteraction,
  type TreeRowIn,
} from "./support/overviewCoordinatorFakes.js";


type Harness = ReturnType<typeof createHostHarness>;
const harness = createHostHarness;

const statePayload = (over: Partial<{ lifecycle: LifecycleState["phase"]; turn: TurnState["phase"]; creatingSession: boolean }> = {}) => ({
  lifecycle: { phase: over.lifecycle ?? "ready" } as LifecycleState,
  turn: { phase: over.turn ?? "idle" } as TurnState,
  binding: provisionalBinding(),
  creatingSession: over.creatingSession ?? false,
  turnIdentity: { status: "absent" } as TurnIdentity,
});

const env = (chatId: string, rev: number, itemId: string) =>
  ({ chatId, rev, op: { kind: "append", item: { id: itemId } } }) as never;

import { createExpansionState as createExpansionStateForTest } from "../src/agentOverview/expansion.js";
import { createIdleGroupExpansionState as createIdleGroupExpansionStateForTest } from "../src/agentOverview/expansion.js";
import type { TurnIdentity, TurnState } from "../src/domain/turn.js";

// --- 06.3-07 (§15.3 step 4): routing/capture race group ----------------------
// The Chat webview is modelled as a capture-port dependency (§11.3 seam):
// tests simulate live, absent, and late-reply renderers through it.

/** The 06.3-07 activation surface (cast until Task 2 lands the types). */
type RoutedCoordinator = {
  activate(chatId: string, origin?: string): number | false;
  acceptCapture(reply: unknown): boolean;
  completeActivation(chatId: string): number | false;
};
const routed = (h: Harness): RoutedCoordinator => h.coordinator as unknown as RoutedCoordinator;

const captureReply = (over: Record<string, unknown>): unknown => ({
  t: "chat-capture",
  chatId: "x",
  navigationGeneration: -1,
  ...over,
});

describe("agentOverviewCoordinator routing/capture races (06.3-07 §15.3 step 4)", () => {
  it("activation A→B requests a capture of A tagged (A, gen); the matching reply commits, a late (A, gen-1) reply is inert (§11.3)", () => {
    const requests: { chatId: string; generation: number }[] = [];
    const h = harness({ capture: { requestOutgoing: (chatId, generation) => requests.push({ chatId, generation }) } });
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    const genA = h.coordinator.navigationGeneration();
    const co = routed(h);
    const genB = co.activate(b, "overview") as number;
    assert.deepEqual(requests, [{ chatId: a, generation: genB }], "one capture request for the outgoing chat, tagged with the committing generation");
    // matching reply: outgoing UI state commits before it is lost
    assert.equal(
      co.acceptCapture(captureReply({ chatId: a, navigationGeneration: genB, draft: "half", anchorItemId: "t9", pinned: true })),
      true,
    );
    assert.equal(h.coordinator.display().draftOf(a), "half");
    assert.deepEqual(h.coordinator.display().anchorOf(a), { anchorItemId: "t9", pinned: true });
    // late reply from the PREVIOUS generation: zero effects
    h.coordinator.display().setDraft(a, "kept");
    assert.equal(co.acceptCapture(captureReply({ chatId: a, navigationGeneration: genA, draft: "stale" })), false);
    assert.equal(h.coordinator.display().draftOf(a), "kept");
  });

  it("no capture port (no Chat renderer): host-mirrored state carries the outgoing draft; activation still succeeds (§11.3 fallback)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    h.coordinator.display().setDraft(a, "mirrored");
    const co = routed(h);
    assert.equal(typeof co.activate(b, "overview"), "number");
    assert.equal(h.coordinator.currentChatId(), b);
    assert.equal(h.activations.length, 2);
    assert.equal(h.coordinator.display().draftOf(a), "mirrored");
  });

  it("target closed before activation: current view unchanged + 'This conversation has closed' status message (§7.3)", () => {
    const notes: Array<{ code: string; params?: unknown }> = [];
    const h = harness({
      notify: ((code: string, params?: unknown) => notes.push({ code, params })) as unknown as
        import("../src/messages/catalog.js").CommandNotice,
    });
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    h.coordinator.activate(b);
    h.registry._remove(a);
    const co = routed(h);
    assert.equal(co.activate(a, "overview"), false);
    assert.equal(h.coordinator.currentChatId(), b);
    assert.equal(h.activations.length, 2, "no presentation for the closed chat");
    assert.deepEqual(notes, [{ code: "chat.already-closed", params: undefined }]);
    // a chatId that was never open stays silent
    assert.equal(co.activate("chat-nope", "overview"), false);
    assert.equal(notes.length, 1);
  });

  it("rapid duplicate history-row clicks on one (agent, cwd, sessionId) create exactly one chat/card (reserveBySession single-flight, AO-13)", async () => {
    // Real registry: the production single-flight seam (CHAT-4/SESS-03).
    const realRegistry = createChatRegistry();
    const service = makeChatService();
    const opRouter = createChatOpRouter(() => realRegistry.focused()?.chatId);
    const coordinator = createOverviewCoordinator({
      registry: realRegistry,
      facts: createProjectFacts(service as never, realRegistry),
      opRouter,
      agentDisplayName: (name) => name,
    });
    let begins = 0;
    const begin = async () => {
      begins += 1;
      await new Promise((r) => setTimeout(r, 0));
      const { chatId } = realRegistry.register({
        agentName: "demo-agent",
        cwd: "/w",
        agentDefinition: { command: "mock", args: [] },
        deps: { log: noopLog } as never,
      });
      return realRegistry.get(chatId)!;
    };
    const first = realRegistry.reserveBySession("demo-agent", "/w", "s1", begin);
    const dup = realRegistry.reserveBySession("demo-agent", "/w", "s1", begin);
    const third = realRegistry.reserveBySession("demo-agent", "/w", "s1", begin);
    const e3 = await third;
    const [e1, e2] = await Promise.all([first, dup]);
    assert.equal(begins, 1, "exactly one open began");
    assert.equal(e1.chatId, e2.chatId, "both clicks joined the same flight");
    assert.equal(e3.chatId, e1.chatId, "a third rapid click joined the same flight");
    assert.equal(coordinator.snapshot().cards.length, 1, "one card");
    coordinator.dispose();
  });

  it("historical-open background completion with a newer user selection in between: the newer selection survives (§12/AO-13)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    h.coordinator.activate(b); // the user picked another conversation while the open was settling
    const co = routed(h);
    assert.equal(co.completeActivation(a), false, "completion must not steal the newer selection");
    assert.equal(h.coordinator.currentChatId(), b);
    assert.equal(h.activations.filter((x) => x.chatId === a).length, 1, "no re-presentation of the completing chat");
    assert.deepEqual(h.snapshots[h.snapshots.length - 1].selection, { t: "conversation", chatId: b });
    // without a newer selection the completion takes the fresh replay path
    const h2 = harness();
    const c = h2.addChat();
    h2.coordinator.activate(c);
    assert.notEqual(routed(h2).completeActivation(c), false);
    assert.equal(h2.activations.length, 2, "fresh snapshot replay on completion");
  });

  it("same-card re-activation reveals without rebuilding: no replay, draft preserved (§7.1)", () => {
    const h = harness();
    const a = h.addChat();
    h.coordinator.activate(a);
    h.coordinator.display().setDraft(a, "wip");
    const co = routed(h);
    const gen2 = co.activate(a, "overview") as number;
    assert.ok(gen2 > 1, "navigation generation still advances");
    assert.equal(h.activations.length, 1, "no second presentation — nothing rebuilt");
    assert.equal(h.coordinator.currentChatId(), a);
    assert.equal(h.coordinator.display().draftOf(a), "wip");
    // a different-card activation still presents
    const b = h.addChat();
    co.activate(b, "overview");
    assert.equal(h.activations.length, 2);
  });

  it("capture replies carrying action-shaped fields are rejected with zero effects (T-06.3-12)", () => {
    const h = harness({ capture: { requestOutgoing: () => undefined } });
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    const co = routed(h);
    const gen = co.activate(b, "overview") as number;
    const base = { chatId: a, navigationGeneration: gen };
    assert.equal(co.acceptCapture(captureReply({ ...base, draft: "x", send: { text: "boom" } })), false);
    assert.equal(co.acceptCapture(captureReply({ ...base, permissionAnswer: "allow" })), false);
    assert.equal(co.acceptCapture(captureReply({ ...base, answer: { form: {} } })), false);
    assert.equal(co.acceptCapture(captureReply({ ...base, openSession: { sessionId: "s" } })), false);
    assert.equal(h.coordinator.display().draftOf(a), "", "smuggled payload produced zero effects");
    // well-formed elicitation input applies through the same gate
    assert.equal(
      co.acceptCapture(captureReply({ ...base, elicitationInputs: [{ interactionId: "i1", value: { a: 1 } }] })),
      true,
    );
    assert.deepEqual(h.coordinator.elicitationInputOf(a, "i1"), { a: 1 });
  });
});

// --- 06.3-08 (§15.3 step 5): action handlers + close-guard group ----------

describe("agentOverviewCoordinator actions (06.3-08 §8.2/§10)", () => {
  type ActionCoordinator = {
    nextInput(): string | false;
    cancelTurn(chatId: string): boolean;
    beginStopping(chatId: string): boolean;
    launcherPrefill(fromChatId?: string): { agentName: string; cwdDir: string } | undefined;
    requestClose(chatId: string): "confirm" | "closing" | "unknown";
  };
  const actions = (h: Harness): ActionCoordinator => h.coordinator as unknown as ActionCoordinator;

  const needsInput = (h: Harness, chatId: string) => {
    chatOf(h, chatId).pending = [{ interactionId: "i", kind: "permission" }];
    h.seams.get(chatId)!.onInteractionsChange();
  };

  it("nextInput cycles Needs-input/Sign-in-required targets in creation order after the last visited, wraps, and uses the activation path (§8.2)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat(), c = h.addChat();
    const co = actions(h);
    assert.equal(co.nextInput(), false, "zero targets → disabled/no-op");
    assert.equal(h.activations.length, 0);
    needsInput(h, b); needsInput(h, c);
    assert.equal(co.nextInput(), b, "first target is the earliest in creation order");
    assert.equal(co.nextInput(), c, "then the next in creation order");
    assert.equal(co.nextInput(), b, "wraps to the first target");
    // the cycle rides the same activation path (§8.2) — current chat follows
    assert.equal(h.coordinator.currentChatId(), b);
    assert.ok(h.activations.at(-1)!.chatId === b);
    // a target that settles drops out; the cycle continues after the last visited
    chatOf(h, c).pending = [];
    h.seams.get(c)!.onInteractionsChange();
    assert.equal(co.nextInput(), b);
  });

  it("close-request opens exactly ONE card-scoped confirmation (§10.4)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a); // selection/focus is on a
    chatOf(h, b).turn = "running";
    const co = actions(h);
    assert.equal(co.requestClose(b), "confirm");
    const snap = h.coordinator.snapshot();
    assert.deepEqual(snap.confirmations, [{ chatId: b, hasDraft: false }], "one card-scoped confirmation");
    assert.equal(snap.cards.find((c) => c.chatId === b)!.draft, false);
    // closing a background conversation leaves the current selection alone
    assert.deepEqual(snap.selection, { t: "conversation", chatId: a });
    // draft mention only when a draft exists
    h.coordinator.display().setDraft(b, "wip");
    h.coordinator.settleCloseConfirmation(b);
    assert.equal(co.requestClose(b), "confirm");
    assert.deepEqual(h.coordinator.snapshot().confirmations, [{ chatId: b, hasDraft: true }]);
    // the coordinator always arms the pending confirmation; the stop guard
    // decides above it whether a confirmation is needed at all
    h.coordinator.settleCloseConfirmation(b);
    h.coordinator.display().setDraft(b, "");
    chatOf(h, b).turn = "idle";
    h.seams.get(b)!.onStateChange(statePayload({ turn: "idle" }));
    assert.equal(co.requestClose(b), "confirm");
    assert.deepEqual(h.coordinator.snapshot().confirmations, [{ chatId: b, hasDraft: false }]);
  });

  it("close-confirm marks Stopping, disables repeat destructive actions, and the closing presentation is removed on teardown completion (§10.4)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    chatOf(h, b).turn = "running";
    h.seams.get(b)!.onStateChange(statePayload({ turn: "running" }));
    const co = actions(h);
    assert.equal(co.requestClose(b), "confirm");
    // approval: beginStopping before teardown
    assert.equal(co.beginStopping(b), true);
    const stopping = h.coordinator.snapshot();
    assert.equal(stopping.cards.find((c) => c.chatId === b)!.primary, "stopping", "Stopping shown while teardown is pending");
    assert.equal(co.beginStopping("chat-nope"), false);
    // repeat destructive actions are disabled while pending
    assert.equal(co.requestClose(b), "closing");
    // the guard is the single decider for BOTH entry points: a second
    // close-request through the same guard cannot double-confirm or bypass
    assert.equal(co.requestClose(b), "closing");
    // teardown completion: registry removal drops the closing presentation
    h.registry._remove(b);
    h.coordinator.retire(b);
    const done = h.coordinator.snapshot();
    assert.equal(done.cards.find((c) => c.chatId === b), undefined, "closing presentation removed");
    assert.equal(done.selection.t, "conversation", "survivor selection intact");
  });

  it("cancelTurn targets the named chat without changing selection (§10.3)", async () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    chatOf(h, b).turn = "running";
    h.seams.get(b)!.onStateChange(statePayload({ turn: "running" }));
    const co = actions(h);
    assert.equal(co.cancelTurn(b), true);
    await Promise.resolve();
    assert.equal(chatOf(h, b).cancelTurns, 1, "the named chat's turn was cancelled");
    assert.equal(chatOf(h, a).cancelTurns, 0);
    assert.equal(h.coordinator.currentChatId(), a, "selection unchanged");
    assert.equal(co.cancelTurn("chat-nope"), false);
  });

  it("launcher prefill resolves the named card's agent/cwd, else the current conversation (§10.1)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat("other");
    const co = actions(h);
    assert.equal(co.launcherPrefill(), undefined, "nothing selected → no prefill (recent-agent/default path)");
    h.coordinator.activate(a);
    assert.deepEqual(co.launcherPrefill(), { agentName: "demo-agent", cwdDir: "/w" });
    assert.deepEqual(co.launcherPrefill(b), { agentName: "other", cwdDir: "/w" }, "card-menu prefill names that card");
    assert.equal(co.launcherPrefill("chat-nope"), undefined);
  });

  it("permittedActions: cancel-turn only while a turn is active; new-with-agent always offered (§11.4 hint)", () => {
    const h = harness();
    const a = h.addChat();
    const has = (action: string) =>
      h.coordinator.snapshot().cards[0].permittedActions.includes(action as never);
    assert.equal(has("cancel-turn"), false);
    assert.equal(has("rename"), true);
    assert.equal(has("stop-and-close"), true);
    assert.equal(has("new-with-agent"), true);
    chatOf(h, a).turn = "waiting";
    h.seams.get(a)!.onStateChange(statePayload({ turn: "waiting" }));
    assert.equal(has("cancel-turn"), true);
  });
});

// --- 06.3-12 (G-06.3-3): §5.2 rung 3 — persisted historical title ---------

describe("agentOverviewCoordinator rung-3 historical title (06.3-12 §5.2)", () => {
  /** Established-session harness: one chat with sessionId "s1", cwd "/w",
   * agent "demo-agent", no user/session title — the rung-3-only case. */
  function rungHarness(
    titleOf: (agentName: string, cwd: string, sessionId: string) => string | undefined,
  ) {
    const calls: { agentName: string; cwd: string; sessionId: string }[] = [];
    const h = harness({
      historicalTitleOf: (agentName, cwd, sessionId) => {
        calls.push({ agentName, cwd, sessionId });
        return titleOf(agentName, cwd, sessionId);
      },
    });
    const a = h.addChat();
    chatOf(h, a).sessionId = "s1";
    h.seams.get(a)!.onStateChange(statePayload()); // publish with sessionId established
    return { h, a, calls };
  }

  it("precedence: user title beats historical; session title beats historical; historical beats ordinal", () => {
    const { h, a } = rungHarness(() => "Old title");
    h.coordinator.setTitle(a, "Mine");
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a)!.title, "Mine");
    h.coordinator.setTitle(a, undefined);
    chatOf(h, a).title = "Agent's";
    h.seams.get(a)!.onSessionInfo({ title: "Agent's" });
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a)!.title, "Agent's");
    chatOf(h, a).title = undefined;
    h.seams.get(a)!.onSessionInfo({ title: undefined });
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a)!.title, "Old title");
  });

  it("a provisional chat (no sessionId) never consults the lookup and falls back to the ordinal", () => {
    const { h, calls } = rungHarness(() => "Old title");
    const b = h.addChat(); // provisional — sessionId undefined
    h.seams.get(b)!.onStateChange(statePayload());
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === b)!.title, "Conversation 2");
    assert.ok(calls.every((c) => c.sessionId !== undefined && typeof c.sessionId === "string"),
      "historicalTitleOf is never called for a provisional chat");
  });

  it("AO-14 dedup: unchanged historical title across two publish cycles keeps the same overviewRev", () => {
    const { h, a } = rungHarness(() => "Stable title");
    h.coordinator.activate(a);
    const rev = h.coordinator.snapshot().overviewRev;
    h.seams.get(a)!.onStateChange(statePayload()); // equal content — deduped
    h.seams.get(a)!.onSessionInfo({ title: undefined });
    assert.equal(h.coordinator.snapshot().overviewRev, rev, "no overviewRev churn from the read-only title input");
  });

  it("a changed historical title (IN-03) bumps overviewRev and updates the card title", () => {
    let current = "First title";
    const { h, a } = rungHarness(() => current);
    h.coordinator.activate(a);
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a)!.title, "First title");
    const rev = h.coordinator.snapshot().overviewRev;
    current = "Renamed mid-session"; // rename persisted to historyStore between publishes
    h.seams.get(a)!.onStateChange(statePayload());
    const snap = h.coordinator.snapshot();
    assert.ok(snap.overviewRev > rev, `overviewRev must bump, got ${snap.overviewRev} vs ${rev}`);
    assert.equal(snap.cards.find((c) => c.chatId === a)!.title, "Renamed mid-session");
  });

  it("titleOf(chatId, agentName) falls back user > session > historical > agentDisplayName", () => {
    const { h, a } = rungHarness(() => "Old title");
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Old title");
    chatOf(h, a).title = "Agent's";
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Agent's");
    h.coordinator.setTitle(a, "Mine");
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Mine");
    h.coordinator.setTitle(a, undefined);
    chatOf(h, a).title = undefined;
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Old title");
    // no sessionId established → display-name rung, no lookup
    chatOf(h, a).sessionId = undefined;
    h.seams.get(a)!.onStateChange(statePayload());
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Demo Agent");
  });
});

// 17-03 Task 2 (QUEUE-06, Pitfall 8): the queued count is HOST-computed in
// the card projection (the aggregate's queuedProjection) — the webview never
// keeps a per-chatId queue map, and onQueuedChange republishes the snapshot.
describe("agentOverviewCoordinator queued card projection (17-03 QUEUE-06)", () => {
  it("card.queued comes from the aggregate's queuedProjection; onQueuedChange republishes", () => {
    const h = harness();
    const a = h.addChat();
    assert.equal((h.snapshots.at(-1)!.cards.find((c) => c.chatId === a)! as { queued?: number }).queued, 0,
      "absent projection reads 0");
    chatOf(h, a).queued = 3;
    h.seams.get(a)!.onQueuedChange?.({ count: 3, items: [] } as never);
    assert.equal((h.snapshots.at(-1)!.cards.find((c) => c.chatId === a)! as { queued?: number }).queued, 3,
      "host-computed count rides the card projection (never a webview map)");
    assert.ok(h.snapshots.length > 1, "onQueuedChange published a fresh snapshot");
  });

  it("card.scheduled counts scheduled rows only and republishes when it changes", () => {
    const h = harness();
    const a = h.addChat();
    const card = (): { queued?: number; scheduled?: number } =>
      h.snapshots.at(-1)!.cards.find((c) => c.chatId === a)! as { queued?: number; scheduled?: number };
    assert.equal("scheduled" in card(), false, "absent when there are none");
    const rev = h.coordinator.snapshot().overviewRev;
    chatOf(h, a).queued = 1;
    chatOf(h, a).scheduled = 2;
    h.seams.get(a)!.onQueuedChange?.({ count: 1, items: [] } as never);
    assert.equal(card().scheduled, 2);
    assert.equal(card().queued, 1, "queued still counts the ordinary queue");
    assert.ok(h.coordinator.snapshot().overviewRev > rev, "a changed scheduled count publishes");
  });
});

