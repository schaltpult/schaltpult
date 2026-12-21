// 20-01 (ATTN-01/02/03): child-owned interaction records — receipt-time
// policy snapshot, composite-key ownership, exactly-once resolution, child
// identity on audit records. Table rows run through the production
// transport via the shared tree harness (no hand-injected parsed objects).

import assert from "node:assert/strict";
import { makeTreeFixture, waitFor } from "../support/sessionTreeHarness.js";
import {
  childRequestKey,
  policyApplicationProbe,
  snapshotEffectivePolicy,
  trackerKeyFor,
  type DurableAutoApproveSetting,
} from "../../src/subagents/interactions.js";
import { createSessionRouter } from "../../src/subagents/router.js";
import { createChildNode } from "../../src/subagents/childNode.js";
import { projectPendingInteractions, projectToolItemGates } from "../../src/wire/interactionPresenter.js";
import { validatePanelIntent, type PanelHostState } from "../../src/wire/intentValidator.js";
import type { RequestPermissionRequest } from "@agentclientprotocol/sdk/unstable";
import type { PendingInteraction } from "../../src/wire/interactionTypes.js";
import { noopLog } from "../../src/util/log.js";

const permissionParams = (sessionId: string): RequestPermissionRequest => ({
  sessionId,
  toolCall: { toolCallId: "t", title: "Sandbox" },
  options: [
    { optionId: "allow", name: "Allow", kind: "allow_once" as const },
    { optionId: "deny", name: "Deny", kind: "reject_once" as const },
  ],
});

describe("subagents/interactions key algebra (ATTN-03, T-20-01)", () => {
  it("numeric 1 and string \"1\" never share a key — in one child, across children, and vs the root", () => {
    const numeric = childRequestKey(1, { childId: "c1", idKind: "number" });
    const stringy = childRequestKey("1", { childId: "c1", idKind: "string" });
    assert.notEqual(numeric, stringy);
    assert.notEqual(numeric, childRequestKey(1, { childId: "c2", idKind: "number" }), "two children never collide");
    assert.notEqual(numeric, trackerKeyFor(1), "child and root never collide");
    assert.equal(trackerKeyFor(1), "1", "root keeps the bare stringified id (root path byte-unchanged)");
  });

  it("WR-02 review fix: a forged root requestId can never reproduce a child key (incl. NUL-bearing ids)", () => {
    const childKey = childRequestKey(5, { childId: "c1", idKind: "number" });
    // A root card is keyed by String(requestId) alone — whatever the
    // untrusted agent sends (delimiters, NUL bytes, JSON array text) must
    // never collide with the structural child key.
    const forged = ["child c1 number 5", "child\0c1\0number 5", JSON.stringify(["child", "c1", "number", "5"])];
    for (const id of forged) {
      assert.notEqual(trackerKeyFor(id), childKey, `root requestId ${JSON.stringify(id)} must not forge a child key`);
      assert.notEqual(trackerKeyFor(id), childRequestKey("5", { childId: "c1", idKind: "string" }));
    }
  });

  it("policy snapshot: the source names its authority and layer, and the durable setting is decided first (36-03, SET-03)", () => {
    const ask = { mode: "ask" } as const;
    const globalOn = { mode: "allowAll", layer: "global" } as const;
    const projectOn = { mode: "allowAll", layer: "project" } as const;
    assert.deepEqual(snapshotEffectivePolicy(ask, false), { mode: "ask" });
    assert.deepEqual(snapshotEffectivePolicy(ask, true), { mode: "allowAll", source: "chat" });
    assert.deepEqual(snapshotEffectivePolicy(globalOn, false), { mode: "allowAll", source: "setting-global" });
    assert.deepEqual(snapshotEffectivePolicy(projectOn, false), { mode: "allowAll", source: "setting-project" });
    assert.deepEqual(
      snapshotEffectivePolicy(globalOn, true),
      { mode: "allowAll", source: "setting-global" },
      "both-on never claims the chat toggle overrode the global setting",
    );
    assert.deepEqual(
      snapshotEffectivePolicy(projectOn, true),
      { mode: "allowAll", source: "setting-project" },
      "both-on names the project layer when it defined the value",
    );
    assert.deepEqual(snapshotEffectivePolicy(undefined, false), { mode: "ask" });
    assert.deepEqual(snapshotEffectivePolicy(undefined, true), { mode: "allowAll", source: "chat" });
  });
});

describe("subagents/interactions aggregate behavior (ATTN-01/02/03)", () => {
  it("a child permission request becomes a child-owned card answerable while the root is idle; policy flips never re-decide it", async () => {
    let setting: DurableAutoApproveSetting = { mode: "ask" };
    const f = makeTreeFixture(undefined, "int-root", { autoApproveSetting: () => setting });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn"); // settles idle
      f.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      policyApplicationProbe.count = 0;
      const pending = f.mock.requestPermission(permissionParams("child-1"));
      const card = await waitForCard(f, "child-1");
      assert.equal(card.kind, "permission");
      assert.ok(card.child, "card carries child identity at creation");
      assert.equal(card.child!.label, "Researcher");
      assert.equal(card.child!.childSessionId, "child-1");
      assert.equal(card.child!.rootChatId, "int-root");
      assert.equal(card.policy!.mode, "ask", "receipt-time snapshot recorded");
      assert.equal(f.chat.state().turn.phase, "idle", "child request never transitions the root turn (SUB-08)");
      // Flip the policy AFTER receipt — the pending card stays decided by its snapshot.
      setting = { mode: "allowAll", layer: "global" };
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(f.chat.pendingInteractions().length, 1, "post-receipt flip never auto-answers the pending card");
      // The agent receives exactly the user's answer.
      const answered = f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "deny" } });
      assert.equal(answered, true);
      assert.deepEqual(await pending, { outcome: { outcome: "selected", optionId: "deny" } });
      // Exactly-once: a second resolve of the same card is a no-op.
      assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), false);
    } finally {
      await f.dispose();
    }
  });

  it("a permission under effective allow-all auto-picks and the audit record identifies the child (ATTN-01)", async () => {
    const f = makeTreeFixture(undefined, "int-auto", {
      autoApproveSetting: () => ({ mode: "allowAll", layer: "global" }),
    });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "Builder" });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      policyApplicationProbe.count = 0;
      const answered = f.mock.requestPermission(permissionParams("child-1"));
      assert.deepEqual(await answered, { outcome: { outcome: "selected", optionId: "allow" } });
      assert.equal(f.chat.pendingInteractions().length, 0, "auto-picked card is not pending");
      const record = f.chat.answeredPermissions().at(-1)!;
      assert.equal(record.autoPicked, true);
      assert.equal(record.autoApprovalSource, "setting-global", "child settle carries the root chat's receipt-time source (36-03)");
      assert.ok(record.child, "audit record identifies the child even for automatic approvals");
      assert.equal(record.child!.label, "Builder");
      assert.equal(policyApplicationProbe.count, 1, "policy applied exactly once, at registration");
    } finally {
      await f.dispose();
    }
  });

  it("two children's same-id-shaped requests stay owner-scoped; settling one never touches the sibling (ATTN-03)", async () => {
    const f = makeTreeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "One" });
      f.mock.announceSubagent("s1", "child-2", { title: "Two" });
      await waitFor(() => f.chat.childNodes().length === 2, "children announced");
      const a = f.mock.requestPermission(permissionParams("child-1"));
      const b = f.mock.requestPermission(permissionParams("child-2"));
      const cardA = await waitForCard(f, "child-1");
      const cardB = await waitForCard(f, "child-2");
      assert.notEqual(cardA.interactionId, cardB.interactionId);
      // Cancel child A only — child B stays pending and still answerable.
      assert.equal(f.chat.cancelInteraction(cardA.interactionId), true);
      assert.equal(f.chat.pendingInteractions().length, 1);
      assert.equal(f.chat.pendingInteractions()[0]!.child!.childSessionId, "child-2");
      assert.deepEqual(await a, { outcome: { outcome: "cancelled" } });
      assert.equal(f.chat.resolveInteraction(cardB.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
      assert.deepEqual(await b, { outcome: { outcome: "selected", optionId: "allow" } });
      // Duplicate id registration under one child drops the duplicate card (WR-02 parity).
    } finally {
      await f.dispose();
    }
  });

  it("an elicitation under effective allow-all stays an explicit card and never consults the policy function (ATTN-02)", async () => {
    const f = makeTreeFixture(undefined, "int-eli", {
      autoApproveSetting: () => ({ mode: "allowAll", layer: "global" }),
    });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "Ask" });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      policyApplicationProbe.count = 0;
      const pending = f.mock.elicitationCreate({ sessionId: "child-1", mode: "form", message: "Pick", requestedSchema: { type: "object", properties: {} } } as never);
      const card = await waitForCard(f, "child-1", "elicitation");
      assert.equal(card.kind, "elicitation");
      assert.ok(card.child, "elicitation card carries child identity");
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(f.chat.pendingInteractions().length, 1, "no auto-submit, no auto-accept under allow-all");
      assert.equal(policyApplicationProbe.count, 0, "elicitation path structurally never reaches the policy function");
      assert.equal(f.chat.resolveInteraction(card.interactionId, { action: "cancel" }), true);
      assert.deepEqual(await pending, { action: "cancel" });
    } finally {
      await f.dispose();
    }
  });
});

// --- 20-06 (CANC-06, T-20-12): retired-generation inertness -----------------

describe("subagents/interactions retired-generation inertness (CANC-06, T-20-12)", () => {
  it("after generation retire, late answers, cancels, captures and cancel activations are inert — no frame, no state change, no second settle", async () => {
    const f = makeTreeFixture(undefined, "int-retired-1");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      const permissionP = f.mock.requestPermission(permissionParams("child-1"));
      const elicitationP = f.mock.elicitationCreate({ sessionId: "child-1", mode: "form", message: "Pick", requestedSchema: { type: "object", properties: {} } } as never);
      await waitFor(() => f.chat.pendingInteractions().length === 2, "two child cards");
      const cards = f.chat.pendingInteractions();
      const permId = cards.find((c) => c.kind === "permission")!.interactionId;
      const eliId = cards.find((c) => c.kind === "elicitation")!.interactionId;
      await f.chat.close();
      // Retirement settled both exactly once through the retirement path.
      assert.deepEqual(await permissionP, { outcome: { outcome: "cancelled" } });
      assert.deepEqual(await elicitationP, { action: "cancel" });
      assert.equal(f.chat.pendingInteractions().length, 0, "no card stays pending after retire");
      assert.equal(
        f.chat.answeredPermissions().filter((a) => a.outcome === "cancelled" && a.child?.childSessionId === "child-1").length,
        1,
        "permission frozen cancelled exactly once",
      );
      // Late callbacks on the retired generation: all inert.
      assert.equal(f.chat.resolveInteraction(permId, { outcome: { outcome: "selected", optionId: "allow" } }), false, "late permission answer");
      assert.equal(f.chat.cancelInteraction(eliId), false, "late elicitation cancel");
      assert.equal(f.chat.completeElicitation("eli-late"), false, "late elicitation/complete capture");
      assert.equal(f.chat.cancelChildWork("c1").kind, "refused", "late child-targeted cancel activation");
      assert.equal(
        f.chat.answeredPermissions().filter((a) => a.outcome === "cancelled" && a.child?.childSessionId === "child-1").length,
        1,
        "no second settle",
      );
      // No wire frame ever named the child: zero child cancels, zero child closes.
      assert.equal(f.mock.received.cancel.filter((c) => c.sessionId === "child-1").length, 0);
      assert.equal(f.mock.received.close.filter((c) => c.sessionId === "child-1").length, 0);
    } finally {
      await f.dispose();
    }
  });

  it("settle-once through retirement: pre-settled cards are never re-frozen; pending cards settle exactly once", async () => {
    const f = makeTreeFixture(undefined, "int-retired-2");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "R" });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      const answeredP = f.mock.requestPermission({ ...permissionParams("child-1"), toolCall: { toolCallId: "a", title: "First" } });
      const pendingP = f.mock.requestPermission({ ...permissionParams("child-1"), toolCall: { toolCallId: "b", title: "Second" } });
      await waitFor(() => f.chat.pendingInteractions().length === 2, "two cards");
      const first = f.chat.pendingInteractions().find((c) => c.kind === "permission" && c.title === "First")!;
      assert.equal(f.chat.resolveInteraction(first.interactionId, { outcome: { outcome: "selected", optionId: "deny" } }), true);
      assert.deepEqual(await answeredP, { outcome: { outcome: "selected", optionId: "deny" } });
      await f.chat.close();
      // The answered card keeps its actual outcome — never re-frozen cancelled.
      const answered = f.chat.answeredPermissions().filter((a) => a.title === "First");
      assert.equal(answered.length, 1);
      assert.equal(answered[0]!.outcome, "answered");
      // The pending card settled cancelled exactly once through retirement.
      assert.deepEqual(await pendingP, { outcome: { outcome: "cancelled" } });
      assert.equal(f.chat.answeredPermissions().filter((a) => a.title === "Second" && a.outcome === "cancelled").length, 1);
    } finally {
      await f.dispose();
    }
  });

  it("the retired child node stays historical with usage retained, and its pending-cancel flag is inert (CR-01, CANC-06)", async () => {
    const f = makeTreeFixture(undefined, "int-retired-3");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      f.mock.sendChildUpdate("child-1", { sessionUpdate: "usage_update", used: 7, size: 9, cost: { amount: 0.1, currency: "USD" } });
      await waitFor(() => f.chat.childNodes()[0]!.usageRecord().reported === true, "usage reported");
      assert.equal(f.chat.cancelChildWork("c1").kind, "sent", "pending flag set before retire");
      await f.chat.close();
      const node = f.chat.childNodes()[0]!;
      const record = node.usageRecord();
      assert.ok(record.reported === true && record.historical === true, "usage retained, labeled historical");
      assert.equal(node.snapshot().historical, true);
      assert.equal(node.cancelPending(), false, "retire cleared the flag");
      node.setCancelPending(true); // a stale activation attempt on a retired node
      assert.equal(node.cancelPending(), false, "historical node never re-arms the pending flag");
    } finally {
      await f.dispose();
    }
  });

  it("the router's table is invalidated on generation retire — no reachable handle survives (T-20-12)", () => {
    const node = createChildNode({ rootChatId: "r", childId: "c1", childSessionId: "child-1", lifetime: 1, ports: { log: noopLog } });
    let rootSessionId: string | undefined = "s1";
    const router = createSessionRouter(() => rootSessionId);
    router.registerAnnouncement("child-1", node);
    assert.equal(router.resolve("child-1").kind, "child");
    router.invalidate(); // generation retire/loss
    rootSessionId = undefined;
    assert.equal(router.resolve("child-1").kind, "unknown", "retired session id no longer routes");
    assert.equal(router.isAnnounced("child-1"), false);
    assert.equal(router.announced().size, 0, "no node handle stays reachable through the table");
  });
});

async function waitForCard(
  f: ReturnType<typeof makeTreeFixture>,
  childSessionId: string,
  kind: "permission" | "elicitation" = "permission",
): Promise<PendingInteraction> {
  let found: PendingInteraction | undefined;
  await waitFor(() => {
    found = f.chat.pendingInteractions().find((c) => c.child?.childSessionId === childSessionId && c.kind === kind);
    return found !== undefined;
  }, `child-owned ${kind} card`);
  return found!;
}

// --- 21-04 (INSP-02, T-21-06): child-owned cards in the child view ---------

const panelState = (over: Partial<PanelHostState> = {}): PanelHostState => {
  const base: PanelHostState = {
    view: "show-child",
    chatId: "root-1",
    live: true,
    crashed: false,
    openChatIds: ["root-1"],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
    childIdsByChat: { "root-1": ["c1", "c2"] },
  };
  return { ...base, ...over };
};

const permissionGate = (interactionId: string, childId?: string) => ({
  kind: "permission" as const,
  interactionId,
  ...(childId !== undefined ? { childId } : {}),
  options: ["allow", "deny"],
});

describe("subagents/interactions child-view card routing (21-04, INSP-02, T-21-06)", () => {
  /** Cards over the production transport: one root card, two child cards. */
  async function mixedCards(): Promise<{
    cards: PendingInteraction[];
    childACard: PendingInteraction;
    childBCard: PendingInteraction;
    rootCard: PendingInteraction;
  }> {
    const f = makeTreeFixture(undefined, "int-view");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "One" });
      f.mock.announceSubagent("s1", "child-2", { title: "Two" });
      await waitFor(() => f.chat.childNodes().length === 2, "children announced");
      void f.mock.requestPermission(permissionParams("child-1"));
      void f.mock.requestPermission(permissionParams("child-2"));
      const rootPending = f.mock.requestPermission(permissionParams("s1"));
      await waitFor(() => f.chat.pendingInteractions().length === 3, "three cards");
      const cards = f.chat.pendingInteractions();
      const byOwner = (childId?: string) =>
        cards.find((c) => c.kind === "permission" && c.child?.childId === childId)!;
      void rootPending; // stays pending — the fixture disposes below
      return {
        cards,
        childACard: byOwner("c1"),
        childBCard: byOwner("c2"),
        rootCard: cards.find((c) => c.child === undefined)!,
      };
    } catch (error) {
      await f.dispose();
      throw error;
    }
  }

  it("projectPendingInteractions carries childId exactly when card.child is defined (optional spread, key-stable)", async () => {
    const { childACard, rootCard } = await mixedCards();
    const [childDto] = projectPendingInteractions([childACard], { childId: "c1" });
    assert.equal(childDto.kind, "permission");
    assert.equal((childDto as { childId?: string }).childId, "c1", "child card DTO carries its frozen childId");
    const [rootDto] = projectPendingInteractions([rootCard], {});
    assert.equal("childId" in rootDto, false, "root card DTO never carries a childId");
    // Key-stable for publish dedup: the same card projects to a deep-equal DTO.
    assert.deepEqual(projectPendingInteractions([childACard], { childId: "c1" })[0], childDto);
  });

  it("a child target projects exactly the displayed child's set — root and sibling cards excluded (D selection)", async () => {
    const { cards, childACard } = await mixedCards();
    const childView = projectPendingInteractions(cards, { childId: "c1" });
    assert.equal(childView.length, 1, "only the displayed child's card reaches the child view");
    assert.equal(childView[0]!.kind, "permission");
    assert.equal((childView[0] as { childId?: string }).childId, "c1");
    // The root view never shows child cards.
    const rootView = projectPendingInteractions(cards, {});
    assert.equal(rootView.length, 1, "only the root's own card reaches the root view");
    assert.equal("childId" in rootView[0]!, false);
    // The displayed child's set is exactly the frozen owner's.
    assert.equal((childView[0] as { interactionId: string }).interactionId, childACard.interactionId);
  });

  it("answering a child card from the child view resolves the original owner exactly once; a forged owner is inert (20-01 tracker semantics)", async () => {
    const f = makeTreeFixture(undefined, "int-answer");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "One" });
      f.mock.announceSubagent("s1", "child-2", { title: "Two" });
      await waitFor(() => f.chat.childNodes().length === 2, "children announced");
      const pending = f.mock.requestPermission(permissionParams("child-1"));
      const card = await waitForCard(f, "child-1");
      const gates = permissionGate(card.interactionId, "c1");
      const state = panelState({ pendingInteractions: [gates] });
      // The child view's answer is child-targeted at the frozen owner.
      const ok = validatePanelIntent(
        { command: "chat/permission-answer", chatId: "root-1", childId: "c1", interactionId: card.interactionId, optionId: "deny" },
        state,
      );
      assert.equal(ok.accepted, true, "child-targeted answer validates from the child view");
      assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "deny" } }), true);
      assert.deepEqual(await pending, { outcome: { outcome: "selected", optionId: "deny" } }, "the agent receives exactly the user's answer");
      // Exactly-once: a second resolve of the same card is a no-op.
      assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), false);
    } finally {
      await f.dispose();
    }
  });

  it("a forged answer naming another child or no child never resolves the child's card (regression, T-21-06)", async () => {
    const { childACard } = await mixedCards();
    const gates = permissionGate(childACard.interactionId, "c1");
    const state = panelState({ pendingInteractions: [gates] });
    // Sibling owner: rejected by the frozen-owner match.
    const sibling = validatePanelIntent(
      { command: "chat/permission-answer", chatId: "root-1", childId: "c2", interactionId: childACard.interactionId, optionId: "allow" },
      state,
    );
    assert.equal(sibling.accepted, false);
    assert.match(sibling.reason, /does not own/);
    // A childless (root-shaped) answer on a child card fails closed.
    const childless = validatePanelIntent(
      { command: "chat/permission-answer", chatId: "root-1", interactionId: childACard.interactionId, optionId: "allow" },
      state,
    );
    assert.equal(childless.accepted, false);
    // 21-04: the child view requires child-targeted answers BEFORE the
    // frozen-owner match — either rejection is a fail-closed refusal.
    assert.match(childless.reason, /does not own|requires a childId/);
  });

  it("tool/file/diff gates project over the child's own snapshot items and permit only the supported actions (INSP-02)", async () => {
    const f = makeTreeFixture(undefined, "int-tools");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "Worker" });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      f.mock.sendChildUpdate("child-1", {
        sessionUpdate: "tool_call",
        toolCallId: "ct-1",
        title: "Edit file",
        kind: "edit",
        status: "in_progress",
        locations: [{ path: "/w/a.ts", line: 2 }],
        rawInput: { path: "/w/a.ts" },
      });
      await waitFor(() => {
 const node = f.chat.childNodes()[0]!;
        return node.snapshot().items.some((i) => i.type === "tool" && i.toolCallId === "ct-1");
      }, "child tool item stored");
      const node = f.chat.childNodes()[0]!;
      const childItems = node.snapshot().items.filter((i) => i.type === "tool");
      const gates = projectToolItemGates(childItems as never);
      assert.equal(gates.length, 1);
      assert.equal(gates[0]!.toolCallId, "ct-1");
      assert.deepEqual(gates[0]!.locations, [{ path: "/w/a.ts", line: 2 }]);
      assert.equal(gates[0]!.hasRawInput, true);
      assert.equal(gates[0]!.hasRawOutput, false, "no raw output yet — copy-raw(output) stays unavailable");
      // The existing gate matrix over the child item: open-location passes,
      // an out-of-range location index and a missing raw output are rejected.
      const state = panelState({
        view: "show-child" as never,
        pendingInteractions: [],
        toolItems: gates,
      });
      const open = validatePanelIntent(
        { command: "tool/open-location", chatId: "root-1", toolCallId: "ct-1", locationIndex: 0 },
        state,
      );
      assert.equal(open.accepted, true, "supported file action over the child item validates from the child view");
      const outOfRange = validatePanelIntent(
        { command: "tool/open-location", chatId: "root-1", toolCallId: "ct-1", locationIndex: 5 },
        state,
      );
      assert.equal(outOfRange.accepted, false);
      const copyOutput = validatePanelIntent(
        { command: "tool/copy-raw", chatId: "root-1", toolCallId: "ct-1", field: "output" },
        state,
      );
      assert.equal(copyOutput.accepted, false, "unsupported action stays unavailable over the child item");
    } finally {
      await f.dispose();
    }
  });
});
