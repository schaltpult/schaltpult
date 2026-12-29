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

describe("agentOverviewCoordinator (06.3-05 §16.2 group 2)", () => {
  it("rapid A→B→A activation ends on A — last activation wins, generations increase", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    h.coordinator.activate(b);
    const gen = h.coordinator.activate(a);
    assert.equal(h.coordinator.currentChatId(), a);
    assert.equal(h.activations.map((x) => x.chatId).join(","), [a, b, a].join(","));
    assert.equal(h.coordinator.navigationGeneration(), gen);
    assert.ok(typeof gen === "number" && gen >= 3);
    assert.deepEqual(h.activations[h.activations.length - 1], { t: "chat", chatId: a, generation: gen });
  });

  it("stale continuation for an older generation produces zero effects (§7.3/§11.1)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    const staleGen = h.coordinator.navigationGeneration();
    h.coordinator.activate(b);
    assert.equal(h.coordinator.acceptContinuation(a, staleGen), false);
    // zero effects: selection unchanged, nothing displayed for the stale chat
    assert.equal(h.coordinator.currentChatId(), b);
    assert.equal(h.activations.filter((x) => x.chatId === a).length, 1);
    // fresh continuation for the CURRENT generation+member is accepted
    assert.equal(h.coordinator.acceptContinuation(b, h.coordinator.navigationGeneration()), true);
    assert.equal(h.coordinator.acceptContinuation("chat-nope", h.coordinator.navigationGeneration()), false);
  });

  it("unread: background emit flags; visible display with snapshot installed clears; hidden replay keeps it (AO-09)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    // b is background: an append op rev 5 > 0 flags b unread
    h.seams.get(b)!.emit(env(b, 5, "i1"));
    assert.equal(h.coordinator.display().hasUnread(b), true);
    // replay while Chat is hidden does NOT clear
    h.setVisible(false);
    h.coordinator.activate(b);
    assert.equal(h.coordinator.markDisplayed(b), null);
    assert.equal(h.coordinator.display().hasUnread(b), true);
    // visible display with snapshot installed clears and returns firstUnseen
    h.setVisible(true);
    assert.deepEqual(h.coordinator.markDisplayed(b), { cleared: true, firstItemId: "i1" });
    assert.equal(h.coordinator.display().hasUnread(b), false);
  });

  it("unread: focused+visible emit is delivered live; background op at rev <= snapshotRev never re-flags (R6 bound)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    h.seams.get(a)!.emit(env(a, 7, "x"));
    assert.deepEqual(h.delivered, [{ chatId: a, rev: 7 }]);
    assert.equal(h.coordinator.display().hasUnread(a), false);
    h.coordinator.opRouter().snapshotted(b, 5);
    h.seams.get(b)!.emit(env(b, 3, "y"));
    assert.equal(h.coordinator.display().hasUnread(b), false);
    // a hidden panel makes even the focused chat unread-eligible (D-09)
    h.setVisible(false);
    h.seams.get(a)!.emit(env(a, 9, "z"));
    assert.equal(h.coordinator.display().hasUnread(a), true);
  });

  it("07-01 strict shared gate: state and interaction changes of a covered current chat flag unread (WR-02)", () => {
    const h = harness({ isDisplayed: () => false }); // launcher/consent cover keeps currentId set
    const a = h.addChat();
    h.coordinator.activate(a);
    assert.equal(h.coordinator.display().hasUnread(a), false);
    h.seams.get(a)!.onStateChange(statePayload({ turn: "running" }));
    assert.equal(h.coordinator.display().hasUnread(a), true, "a state change the user cannot see flags unread");
    h.coordinator.display().clearUnread(a);
    h.seams.get(a)!.onInteractionsChange();
    assert.equal(h.coordinator.display().hasUnread(a), true, "an interaction change under the cover flags unread");
  });

  it("a hidden panel flags unread for a displayed chat's new pending request (same rule as state changes)", () => {
    const h = harness();
    const a = h.addChat();
    h.coordinator.activate(a);
    h.setVisible(false);
    chatOf(h, a).pending = [{ interactionId: "i1", kind: "permission" }];
    h.seams.get(a)!.onInteractionsChange();
    assert.equal(h.coordinator.display().hasUnread(a), true);
  });

  it("settling a request while the panel is hidden does not newly mark either hidden chat", () => {
    let currentId = "";
    const h = harness({ isDisplayed: (id) => id === currentId });
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    currentId = a;
    chatOf(h, a).pending = [{ interactionId: "a-i", kind: "permission" }];
    chatOf(h, b).pending = [{ interactionId: "b-i", kind: "permission" }];
    h.seams.get(a)!.onInteractionsChange();
    h.seams.get(b)!.onInteractionsChange();
    assert.equal(h.coordinator.display().hasUnread(a), false, "displayed request arrival is not unread");
    assert.equal(h.coordinator.display().hasUnread(b), true, "background request arrival flags unread");
    h.coordinator.display().clearUnread(b);
    h.setVisible(false);
    chatOf(h, a).pending = [];
    chatOf(h, b).pending = [];
    h.seams.get(a)!.onInteractionsChange();
    h.seams.get(b)!.onInteractionsChange();
    assert.equal(h.coordinator.display().hasUnread(a), false, "settlement while hidden does not newly mark the displayed chat");
    assert.equal(h.coordinator.display().hasUnread(b), false, "nor the non-displayed chat");
  });

  it("07-01 strict shared gate: an absent predicate or a detached view is NOT display — emissions flag unread (WR-02)", () => {
    const h = harness({ noViewPredicate: true });
    const a = h.addChat();
    h.coordinator.activate(a);
    h.seams.get(a)!.emit(env(a, 3, "i1"));
    assert.deepEqual(h.delivered, [], "no positive display answer → no live delivery");
    assert.equal(h.coordinator.display().hasUnread(a), true);
    // same for a view that was uninstalled after presenting (disposal)
    const h2 = harness();
    const b = h2.addChat();
    h2.coordinator.activate(b);
    h2.coordinator.setView(undefined);
    h2.seams.get(b)!.emit(env(b, 4, "i2"));
    assert.deepEqual(h2.delivered, [], "no view installed → no live delivery");
    assert.equal(h2.coordinator.display().hasUnread(b), true);
  });

  it("routine refresh / duplicate events never create unread for the displayed conversation (§8.1)", () => {
    const h = harness();
    const a = h.addChat();
    h.coordinator.activate(a);
    h.seams.get(a)!.onSessionInfo({ title: "T" });
    h.seams.get(a)!.onSessionInfo({ title: "T" });
    h.seams.get(a)!.onStateChange(statePayload());
    h.seams.get(a)!.onInteractionsChange();
    assert.equal(h.coordinator.display().hasUnread(a), false);
  });


  it("neighbor rule (§7.4): closing B of [A,B,C] selects C; closing C selects B; closing the only chat → launcher", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat(), c = h.addChat();
    assert.equal(h.coordinator.neighborAfter(b), c);
    assert.equal(h.coordinator.neighborAfter(c), b);
    assert.equal(h.coordinator.neighborAfter(a), b);
    const solo = harness();
    const s = solo.addChat();
    assert.equal(solo.coordinator.neighborAfter(s), undefined);
    // a newer user selection during pending teardown wins over the rule
    const genAtClose = h.coordinator.navigationGeneration();
    h.coordinator.activate(a); // user picked a survivor while B's teardown pended
    assert.equal(h.coordinator.selectAfterClose(b, genAtClose), undefined);
    // unchanged generation → the rule applies
    const gen2 = h.coordinator.navigationGeneration();
    assert.equal(h.coordinator.selectAfterClose(c, gen2), b);
  });

  it("same-chat generation bump (AO-12 / 8ab8a65): re-focusing the closing chat still selects the neighbor", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat(), c = h.addChat();
    h.coordinator.activate(b);
    const genAtClose = h.coordinator.navigationGeneration();
    h.coordinator.activate(b); // panel-internal re-focus of the closing chat itself: gen bumps, currentId === b
    assert.notEqual(h.coordinator.navigationGeneration(), genAtClose, "gen must have bumped");
    assert.equal(h.coordinator.selectAfterClose(b, genAtClose), c,
      "gen bump on the closing chat itself must NOT suppress the survivor rule");
  });

  it("draft/anchor presence and per-(chatId,interactionId) input survive switching; invalidated on resolve and retire (AO-07)", () => {
    const h = harness();
    const a = h.addChat();
    chatOf(h, a).pending = [{ interactionId: "i1", kind: "elicitation", mode: "form" }];
    h.coordinator.setElicitationInput(a, "i1", { answer: "half" });
    h.coordinator.display().setDraft(a, "wip");
    h.coordinator.display().setAnchor(a, { anchorItemId: "t3", pinned: false });
    const b = h.addChat();
    h.coordinator.activate(b);
    assert.deepEqual(h.coordinator.elicitationInputOf(a, "i1"), { answer: "half" });
    assert.equal(h.coordinator.display().draftOf(a), "wip");
    assert.deepEqual(h.coordinator.display().anchorOf(a), { anchorItemId: "t3", pinned: false });
    // the request resolves/cancels → saved input invalidated
    chatOf(h, a).pending = [];
    h.seams.get(a)!.onInteractionsChange();
    assert.equal(h.coordinator.elicitationInputOf(a, "i1"), undefined);
    // retire drops everything for the chat
    h.coordinator.setElicitationInput(a, "i2", { v: 1 });
    h.coordinator.retire(a);
    assert.equal(h.coordinator.elicitationInputOf(a, "i2"), undefined);
    assert.equal(h.coordinator.display().draftOf(a), "");
  });

  it("cross-conversation leakage: inputs are keyed per chat and never bleed (AO-07)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.setElicitationInput(a, "i1", { from: "a" });
    h.coordinator.setElicitationInput(b, "i1", { from: "b" });
    assert.deepEqual(h.coordinator.elicitationInputOf(a, "i1"), { from: "a" });
    assert.deepEqual(h.coordinator.elicitationInputOf(b, "i1"), { from: "b" });
  });

  it("snapshot publication fires on every §11.5 source and dedups equal content", () => {
    const h = harness();
    const a = h.addChat();
    h.coordinator.activate(a);
    assert.deepEqual(h.snapshots[h.snapshots.length - 1].selection, { t: "conversation", chatId: a });
    const mark = () => ({ n: h.snapshots.length, rev: h.snapshots[h.snapshots.length - 1].overviewRev });
    let m = mark();
    const bumped = (what: string) =>
      assert.ok(h.snapshots.length > m.n && h.snapshots[h.snapshots.length - 1].overviewRev > m.rev, what);
    // 1. registry membership
    m = mark();
    h.addChat();
    bumped("registry change must bump");
    // 2. state/turn change (the aggregate is the card's source of truth)
    m = mark();
    chatOf(h, a).turn = "running";
    h.seams.get(a)!.onStateChange(statePayload({ turn: "running" }));
    bumped("state change must bump");
    // 3. interactions change (a gains a pending request → needs-input)
    m = mark();
    chatOf(h, a).pending = [{ interactionId: "i9", kind: "permission" }];
    h.seams.get(a)!.onInteractionsChange();
    bumped("interactions change must bump");
    // 4. session title change
    m = mark();
    chatOf(h, a).title = "Named";
    h.seams.get(a)!.onSessionInfo({ title: "Named" });
    bumped("title change must bump");
    // 5. draft empty → non-empty
    m = mark();
    h.coordinator.display().setDraft(a, "drafting");
    bumped("draft transition must bump");
    // non-empty → non-empty keeps presence: deduped
    m = mark();
    h.coordinator.display().setDraft(a, "still drafting");
    assert.equal(h.snapshots.length, m.n, "draft presence unchanged → deduped");
    // 6. confirmation change
    m = mark();
    chatOf(h, a).turn = "running";
    assert.equal(h.coordinator.requestClose(a), "confirm");
    bumped("confirmation must bump");
    assert.deepEqual(h.snapshots[h.snapshots.length - 1].confirmations, [{ chatId: a, hasDraft: true }]);
    // duplicate equal-content state event → deduped (no bump, no publish)
    m = mark();
    h.seams.get(a)!.onStateChange(statePayload({ turn: "running" }));
    assert.equal(h.snapshots.length, m.n, "duplicate content must not publish");
  });

  it("snapshot(): creation-order cards with ordinals, unread/draft flags, explicit selection, counts", () => {
    const h = harness();
    const a = h.addChat();
    const b = h.addChat("other");
    h.coordinator.display().setDraft(a, "wip");
    h.seams.get(b)!.emit(env(b, 2, "n1"));
    const snap = h.coordinator.snapshot();
    assert.equal(snap.overviewRev, h.snapshots[h.snapshots.length - 1].overviewRev);
    assert.deepEqual(snap.cards.map((c) => c.chatId), [a, b]);
    assert.equal(snap.cards[0].title, "Conversation 1");
    assert.equal(snap.cards[1].title, "Conversation 2");
    assert.equal(snap.cards[0].agentDisplayName, "Demo Agent");
    assert.equal(snap.cards[0].draft, true);
    assert.equal(snap.cards[0].unread, false);
    assert.equal(snap.cards[1].unread, true);
    assert.deepEqual(snap.selection, { t: "none" });
    assert.equal(snap.counts.open, 2);
    // custom title wins over the ordinal (§5.2 precedence)
    h.coordinator.setTitle(b, "Renamed");
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === b)!.title, "Renamed");

    // E2: the native host's card carries the aggregate's activity fact.
    chatOf(h, a).activity = 1_796_000_000_000;
    h.seams.get(a)!.onStateChange(statePayload());
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a)!.lastActivityAt, 1_796_000_000_000);
    // the closing path (retire + registry removal) drops the card
    h.coordinator.retire(b);
    h.registry._remove(b);
    assert.deepEqual(h.coordinator.snapshot().cards.map((c) => c.chatId), [a]);
  });

  it("attaches to the chatService exactly once and routes chatRegistered through activation", () => {
    const h = harness();
    assert.equal(h.service.attached.length, 1);
    const a = h.addChat();
    h.service.attached[0].events.chatRegistered(a);
    assert.equal(h.coordinator.currentChatId(), a);
    assert.equal(h.activations[h.activations.length - 1].chatId, a);
    h.service.attached[0].events.chatRegistered("chat-nope"); // unknown — zero effects
    assert.equal(h.activations.length, 1);
  });

  it("07-01 external removal retires the COMPLETE record set: draft, anchor, title, unread, ordinal, load overlay (WR-03)", () => {
    const h = harness();
    const a = h.addChat(); // never had an elicitation input
    h.coordinator.display().setDraft(a, "wip");
    h.coordinator.display().setAnchor(a, { anchorItemId: "t2", pinned: true });
    h.coordinator.display().setTitle(a, "Named");
    h.coordinator.display().flagUnread(a, "i1");
    h.coordinator.display().setLoading(a, true, "Loading…");
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Named");

    h.registry._remove(a); // external membership removal — no elicitation involved

    const d = h.coordinator.display();
    assert.equal(d.draftOf(a), "", "draft retired");
    assert.deepEqual(d.anchorOf(a), { pinned: false }); // anchor retired
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Demo Agent", "custom title retired (fallback shown)");
    assert.equal(d.hasUnread(a), false, "unread retired");
    assert.equal(d.isLoading(a), false, "load overlay retired");
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a), undefined, "no card");
  });

  it("07-01 retire releases pending capture ownership for that chat (WR-03/IN-04)", () => {
    const h = harness({ capture: { requestOutgoing: () => undefined } });
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    const gen = h.coordinator.activate(b, "overview") as number;
    // manual retirement (e.g. teardown-before-write) while the chat is still
    // a registry member: the outstanding capture must lose its owner
    h.coordinator.retire(a);
    assert.equal(
      h.coordinator.acceptCapture({ t: "chat-capture", chatId: a, navigationGeneration: gen, draft: "late" }),
      false,
      "no outstanding capture accepts a reply after retire",
    );
    assert.equal(h.coordinator.display().draftOf(a), "", "the reply committed nothing");
  });

  it("dispose unsubscribes without detaching application ingestion", () => {
    const h = harness();
    h.addChat();
    h.coordinator.dispose();
    h.coordinator.dispose();
    assert.equal(h.service.detaches(), 0, "presenter disposal leaves ingestion attached");
  });

  it("07-01 after disposal, captured aggregate seams cannot recreate retired records (IN-04)", () => {
    const h = harness();
    const a = h.addChat();
    h.coordinator.activate(a);
    const seam = h.seams.get(a)!;
    const published: number[] = [];
    h.coordinator.subscribe((snap) => published.push(snap.overviewRev));
    const baseline = published.length; // subscribe's immediate replay is not a continuation
    h.coordinator.dispose();

    seam.emit(env(a, 9, "late"));
    seam.onStateChange(statePayload({ turn: "running" }));
    seam.onInteractionsChange();
    seam.onSessionInfo({ title: "late" });

    assert.equal(h.coordinator.display().hasUnread(a), false, "a retired coordinator records nothing");
    assert.equal(published.length - baseline, 0, "no publication from retired continuations");
    assert.equal(h.coordinator.currentChatId(), undefined);
  });

  it("07-01 coordinator recreation creates exactly one functioning attachment (IN-04)", () => {
    const registry = makeRegistry();
    const service = makeChatService();
    const facts = createProjectFacts(service as never, registry as never);
    const deps = () => ({
      registry: registry as unknown as ChatRegistry,
      facts,
      opRouter: createChatOpRouter(() => registry.focused()?.chatId),
      agentDisplayName: (name: string) => name,
    });
    const first = createOverviewCoordinator(deps());
    first.dispose();
    const second = createOverviewCoordinator(deps());
    assert.equal(service.attached.length, 1, "one attachment per application");
    const chatId = registry.register().chatId;
    service.attached[0].events.chatRegistered(chatId);
    assert.equal(second.currentChatId(), chatId, "the replacement attachment is fully live");
    assert.equal(first.currentChatId(), undefined, "the retired coordinator selected nothing");
  });
});

