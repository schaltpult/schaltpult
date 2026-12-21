// N-1: the host-neutral chat command layer. Fake aggregates are typed partials
// (`Pick` of the ports each function reads), so a renamed aggregate method fails
// to compile here instead of passing against a stale fake.

import assert from "node:assert/strict";
import type { ChatAggregate } from "../src/chat/chatTypes.js";
import {
  answerElicitation,
  answerPermission,
  cancelCapturedTurn,
  cancelToolItem,
  childCancelEffect,
  clearQueueForTeardown,
  clearQueuedPrompts,
  confirmReplacement,
  decideLaunch,
  dismissTurnHealth,
  grantShownConsent,
  launchRefusal,
  locateToolLocation,
  readQueuedPromptText,
  replacementOutcomeNotice,
  resolveUrlCard,
  removeQueuedPrompt,
  restartConfirmNotice,
  resolveDirectedCounterpart,
  retryFailedNotice,
  setChatAutoApprove,
  startReplacementSession,
} from "../src/application/chatCommands.js";
import type { NoticeFrame } from "../src/messages/noticeFrames.js";
import type { StartOutcome } from "../src/application/chatService.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ConsentStore } from "../src/discovery/consent.js";
import { createPromptQueue, type QueuedPromptProjection } from "../src/chat/promptQueue.js";
import type { AnsweredPermission, PendingInteraction } from "../src/wire/interactionTypes.js";

/** Typed partial fake: only the named ports exist; anything else is a compile error. */
function fake<K extends keyof ChatAggregate>(ports: Pick<ChatAggregate, K>): Pick<ChatAggregate, K> {
  return ports;
}

function projection(...items: Array<{ id: string; state?: "delivering" | "sent" }>): QueuedPromptProjection {
  return { count: items.filter((i) => i.state === undefined).length, items: items.map((i) => ({ id: i.id, preview: i.id, truncated: false, attachments: 0, ...(i.state ? { state: i.state } : {}) })) };
}

const PERMISSION = (interactionId: string, childId?: string): PendingInteraction => ({
  kind: "permission",
  requestId: `req-${interactionId}`,
  title: "",
  toolKind: "",
  rawInput: "",
  locations: [{ path: "src/a.ts", line: 3 }],
  options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
  interactionId,
  ...(childId !== undefined ? { child: { childId } as NonNullable<PendingInteraction["child"]> } : {}),
});

const ANSWERED = (interactionId: string, childId?: string, path = `${interactionId}.ts`): AnsweredPermission => ({
  interactionId,
  title: "",
  locations: [{ path, line: 3 }],
  options: [],
  chosenOptionId: "allow",
  autoPicked: false,
  outcome: "answered",
  ...(childId !== undefined ? { child: { childId } as NonNullable<AnsweredPermission["child"]> } : {}),
});

const FORM = (interactionId: string, extra: Partial<Extract<PendingInteraction, { kind: "elicitation" }>> = {}): PendingInteraction => ({
  kind: "elicitation",
  requestId: `req-${interactionId}`,
  mode: "form",
  message: "",
  fields: [{ name: "name", label: "Name", control: "text", required: true }],
  required: ["name"],
  interactionId,
  ...extra,
});

describe("chatCommands queue", () => {
  it("removeQueuedPrompt acts when the aggregate removes the id", () => {
    const seen: string[] = [];
    const chat = fake<"removeQueued">({ removeQueued: (id) => { seen.push(id); return true; } });
    assert.deepEqual(removeQueuedPrompt(chat, "q1"), { acted: true });
    assert.deepEqual(seen, ["q1"]);
  });

  it("removeQueuedPrompt reports the aggregate's refusal of a foreign id", () => {
    const seen: string[] = [];
    const chat = fake<"removeQueued">({ removeQueued: (id) => { seen.push(id); return false; } });
    assert.deepEqual(removeQueuedPrompt(chat, "ghost"), { acted: false, reason: "unknown-id" });
    assert.deepEqual(seen, ["ghost"]);
  });

  it("clearQueuedPrompts skips when only the delivering row is left, and when the queue is empty", () => {
    let cleared = 0;
    const delivering = fake<"clearQueued" | "queuedProjection">({
      clearQueued: () => { cleared += 1; },
      queuedProjection: () => projection({ id: "d", state: "delivering" }),
    });
    assert.deepEqual(clearQueuedPrompts(delivering), { acted: false, reason: "none-queued" });
    const sent = fake<"clearQueued" | "queuedProjection">({
      clearQueued: () => { cleared += 1; },
      queuedProjection: () => projection({ id: "s", state: "sent" }),
    });
    assert.deepEqual(clearQueuedPrompts(sent), { acted: false, reason: "none-queued" });
    const empty = fake<"clearQueued" | "queuedProjection">({
      clearQueued: () => { cleared += 1; },
      queuedProjection: () => projection(),
    });
    assert.deepEqual(clearQueuedPrompts(empty), { acted: false, reason: "none-queued" });
    assert.equal(cleared, 0);
  });

  it("readQueuedPromptText returns present text or absent for unknown ids", () => {
    const chat = fake<"queuedPromptText">({
      queuedPromptText: (id) => (id === "q1" ? { found: true, text: "full text" } : { found: false }),
    });
    assert.deepEqual(readQueuedPromptText(chat, "q1"), { present: true, text: "full text" });
    assert.deepEqual(readQueuedPromptText(chat, "ghost"), { present: false });
  });

  it("clearQueuedPrompts clears when a row still waits", () => {
    let cleared = 0;
    const chat = fake<"clearQueued" | "queuedProjection">({
      clearQueued: () => { cleared += 1; },
      queuedProjection: () => projection({ id: "d", state: "delivering" }, { id: "w" }),
    });
    assert.deepEqual(clearQueuedPrompts(chat), { acted: true });
    assert.equal(cleared, 1);
  });

  it("clear and teardown count only waiting rows while a handoff row remains", () => {
    function handoffQueue() {
      let n = 0;
      const queue = createPromptQueue(() => `q-${++n}`);
      queue.enqueue("handoff", [], "act-head");
      const waiting = queue.enqueue("waiting", []);
      const head = queue.shift()!;
      return { queue, head, waiting };
    }

    const one = handoffQueue();
    let clearCalls = 0;
    let notices = 0;
    const chat = fake<"clearQueued" | "appendNotice" | "queuedProjection">({
      clearQueued: () => { clearCalls += 1; one.queue.clear(); },
      appendNotice: () => { notices += 1; },
      queuedProjection: () => one.queue.projection(one.head, "sent"),
    });
    assert.deepEqual(clearQueueForTeardown(chat), { cleared: 1, clearedNext: 0 });
    assert.equal(notices, 1, "one waiting row still appends the teardown notice once");
    const after = one.queue.projection(one.head, "sent");
    assert.equal(after.count, 0);
    assert.equal(after.items.length, 1, "the handoff row stays projected");
    assert.equal(after.items[0]!.id, one.head.id);
    assert.deepEqual(clearQueuedPrompts(chat), { acted: false, reason: "none-queued" });
    assert.equal(clearCalls, 1);

    const handoffOnly = handoffQueue();
    handoffOnly.queue.clear(); // drop the waiting row, leave only the handoff row
    let noticesOnly = 0;
    const handoffChat = fake<"clearQueued" | "appendNotice" | "queuedProjection">({
      clearQueued: () => { throw new Error("must not clear"); },
      appendNotice: () => { noticesOnly += 1; },
      queuedProjection: () => handoffOnly.queue.projection(handoffOnly.head, "sent"),
    });
    assert.deepEqual(clearQueueForTeardown(handoffChat), { cleared: 0, clearedNext: 0 });
    assert.equal(noticesOnly, 0, "a handoff row alone emits no cleared notice");
    assert.deepEqual(clearQueuedPrompts(handoffChat), { acted: false, reason: "none-queued" });
  });
  it("teardown clears queued and next rows and appends the next-row sentence", () => {
    let n = 0;
    const queue = createPromptQueue(() => `q-${++n}`);
    queue.enqueue("waiting", []);
    queue.enqueueNext("next", []);
    const notices: string[] = [];
    let includeNext: boolean | undefined;
    const chat = fake<"clearQueued" | "appendNotice" | "queuedProjection">({
      clearQueued: (withNext?: boolean) => {
        includeNext = withNext;
        if (withNext === true) queue.discardAll();
        else queue.clear();
      },
      appendNotice: (text: string) => { notices.push(text); },
      queuedProjection: () => queue.projection(),
    });
    assert.deepEqual(clearQueueForTeardown(chat), { cleared: 1, clearedNext: 1 });
    assert.equal(includeNext, true, "teardown clears next rows too");
    assert.deepEqual(notices, [
      "Queued messages cleared: this chat was closed.",
      "Cleared 1 message that was about to send.",
    ]);
    assert.equal(queue.projection().items.length, 0);

    const nextOnly = createPromptQueue(() => `n-${++n}`);
    nextOnly.enqueueNext("next only", []);
    const nextNotices: string[] = [];
    const nextChat = fake<"clearQueued" | "appendNotice" | "queuedProjection">({
      clearQueued: (withNext?: boolean) => { if (withNext === true) nextOnly.discardAll(); },
      appendNotice: (text: string) => { nextNotices.push(text); },
      queuedProjection: () => nextOnly.projection(),
    });
    assert.deepEqual(clearQueueForTeardown(nextChat), { cleared: 0, clearedNext: 1 });
    assert.deepEqual(nextNotices, ["Cleared 1 message that was about to send."],
      "a next-only teardown never claims queued messages cleared");
  });
});

describe("chatCommands health, auto-approve, tool rows", () => {
  it("dismissTurnHealth passes the expected pair only when both halves are present", () => {
    const calls: Array<{ generation: number; turnToken: number } | undefined> = [];
    const chat = fake<"dismissHealth">({ dismissHealth: (expected) => { calls.push(expected); return "dismissed"; } });
    assert.equal(dismissTurnHealth(chat, { generation: 2, turnToken: 5 }), "dismissed");
    dismissTurnHealth(chat, { generation: 2 });
    dismissTurnHealth(chat, { turnToken: 5 });
    dismissTurnHealth(chat, {});
    assert.deepEqual(calls, [{ generation: 2, turnToken: 5 }, undefined, undefined, undefined]);
  });

  it("setChatAutoApprove forwards the flag", () => {
    const seen: boolean[] = [];
    const chat = fake<"setAutoApprove">({ setAutoApprove: (enabled) => { seen.push(enabled); } });
    setChatAutoApprove(chat, true);
    setChatAutoApprove(chat, false);
    assert.deepEqual(seen, [true, false]);
  });

  it("cancelToolItem returns the aggregate's result", async () => {
    const chat = fake<"cancelItem">({ cancelItem: async (id) => (id === "row" ? { ok: true } : { ok: false, reason: "gone" }) });
    assert.deepEqual(await cancelToolItem(chat, "row"), { ok: true });
    assert.deepEqual(await cancelToolItem(chat, "x"), { ok: false, reason: "gone" });
  });
});

describe("chatCommands answerPermission", () => {
  function chatWith(cards: PendingInteraction[], settle: boolean) {
    const resolved: Array<{ id: string; result: unknown }> = [];
    const chat = fake<"pendingInteractions" | "resolveInteraction">({
      pendingInteractions: () => cards,
      resolveInteraction: (id, result) => { resolved.push({ id, result }); return settle; },
    });
    return { chat, resolved };
  }

  it("reports a tracker refusal as not-pending", () => {
    const { chat } = chatWith([PERMISSION("i-1")], false);
    assert.deepEqual(answerPermission(chat, { interactionId: "i-1", optionId: "allow" }, { childId: undefined }), { settled: false, reason: "not-pending" });
  });

  it("an unknown interaction id has no pending card and never reaches the tracker", () => {
    const { chat, resolved } = chatWith([PERMISSION("i-1")], true);
    assert.deepEqual(answerPermission(chat, { interactionId: "gone", optionId: "allow" }, { childId: undefined }), { settled: false, reason: "no-pending-card" });
    assert.deepEqual(resolved, []);
  });

  it("a root card and a child card never alias", () => {
    const { chat, resolved } = chatWith([PERMISSION("i-1", "kid")], true);
    assert.deepEqual(
      answerPermission(chat, { interactionId: "i-1", optionId: "allow" }, { childId: undefined }),
      { settled: false, reason: "no-pending-card" },
    );
    assert.deepEqual(
      answerPermission(chat, { interactionId: "i-1", optionId: "allow" }, { childId: "other" }),
      { settled: false, reason: "no-pending-card" },
    );
    assert.deepEqual(resolved, []);
    assert.deepEqual(
      answerPermission(chat, { interactionId: "i-1", optionId: "allow" }, { childId: "kid" }),
      { settled: true },
    );
    assert.deepEqual(resolved, [{ id: "i-1", result: { outcome: { outcome: "selected", optionId: "allow" } } }]);
  });

  it("a root card answers for the root owner only", () => {
    const { chat, resolved } = chatWith([PERMISSION("i-1")], true);
    assert.deepEqual(answerPermission(chat, { interactionId: "i-1", optionId: "allow" }, { childId: "kid" }), { settled: false, reason: "no-pending-card" });
    assert.deepEqual(answerPermission(chat, { interactionId: "i-1", optionId: "allow" }, { childId: undefined }), { settled: true });
    assert.equal(resolved.length, 1);
  });

  it("a non-permission card is not a pending permission", () => {
    const { chat } = chatWith([FORM("i-1")], true);
    assert.deepEqual(
      answerPermission(chat, { interactionId: "i-1", optionId: "allow" }, { childId: undefined }),
      { settled: false, reason: "no-pending-card" },
    );
  });
});

describe("chatCommands answerElicitation", () => {
  function chatWith(cards: PendingInteraction[], settle = true) {
    const resolved: Array<{ id: string; result: unknown }> = [];
    const chat = fake<"pendingInteractions" | "resolveInteraction">({
      pendingInteractions: () => cards,
      resolveInteraction: (id, result) => { resolved.push({ id, result }); return settle; },
    });
    return { chat, resolved };
  }

  const ROOT = { childId: undefined };

  it("accept re-validates against the captured form and settles the rebuilt values", () => {
    const { chat, resolved } = chatWith([FORM("e-1")]);
    const outcome = answerElicitation(chat, { interactionId: "e-1", action: "accept", content: { name: "ada", extra: "dropped" } }, ROOT);
    assert.deepEqual(outcome, { kind: "settled" });
    assert.deepEqual(resolved, [{ id: "e-1", result: { action: "accept", content: { name: "ada" } } }]);
  });

  it("an invalid accept settles cancelled and names the failing fields", () => {
    const { chat, resolved } = chatWith([FORM("e-1")]);
    const outcome = answerElicitation(chat, { interactionId: "e-1", action: "accept", content: {} }, ROOT);
    assert.deepEqual(outcome, { kind: "cancelled-invalid", cancelled: true, errorFields: ["name"], unsupportedRequired: false });
    assert.deepEqual(resolved, [{ id: "e-1", result: { action: "cancel" } }]);
  });

  it("an unconstructable form never accepts", () => {
    const { chat, resolved } = chatWith([FORM("e-1", { unconstructable: "malformed-schema" })]);
    assert.deepEqual(
      answerElicitation(chat, { interactionId: "e-1", action: "accept", content: { name: "ada" } }, ROOT),
      { kind: "cancelled-unconstructable", cancelled: true },
    );
    assert.deepEqual(resolved, [{ id: "e-1", result: { action: "cancel" } }]);
  });

  it("reports a tracker refusal as not-pending", () => {
    const { chat } = chatWith([FORM("e-1")], false);
    assert.deepEqual(answerElicitation(chat, { interactionId: "e-1", action: "accept", content: { name: "ada" } }, ROOT), { kind: "not-pending" });
  });

  it("requires a pending elicitation card of the same owner, for every action", () => {
    const { chat, resolved } = chatWith([FORM("e-1"), PERMISSION("p-1")]);
    for (const [interactionId, childId] of [["gone", undefined], ["p-1", undefined], ["e-1", "kid"]] as const) {
      for (const action of ["accept", "decline", "cancel"] as const) {
        assert.deepEqual(
          answerElicitation(chat, { interactionId, action, content: { name: "ada" } }, { childId }),
          { kind: "no-pending-card" },
        );
      }
    }
    assert.deepEqual(resolved, []);
  });

  it("a child-owned card answers for its own child only", () => {
    const { chat, resolved } = chatWith([FORM("e-1", { child: { childId: "kid" } as NonNullable<PendingInteraction["child"]> })]);
    assert.deepEqual(answerElicitation(chat, { interactionId: "e-1", action: "decline" }, ROOT), { kind: "no-pending-card" });
    assert.deepEqual(answerElicitation(chat, { interactionId: "e-1", action: "decline" }, { childId: "other" }), { kind: "no-pending-card" });
    assert.deepEqual(resolved, []);
    assert.deepEqual(answerElicitation(chat, { interactionId: "e-1", action: "decline" }, { childId: "kid" }), { kind: "settled" });
  });

  it("an accept for a url card is inert", () => {
    const url: PendingInteraction = { kind: "elicitation", requestId: "r", mode: "url", message: "", url: "https://example.com/", interactionId: "u-1" };
    const { chat, resolved } = chatWith([url]);
    assert.deepEqual(answerElicitation(chat, { interactionId: "u-1", action: "accept", content: {} }, ROOT), { kind: "not-a-form" });
    assert.deepEqual(resolved, []);
  });

  it("unsupported required fields cancel even when the values validate", () => {
    const { chat, resolved } = chatWith([FORM("e-1", { unsupportedRequired: ["blob"] })]);
    assert.deepEqual(
      answerElicitation(chat, { interactionId: "e-1", action: "accept", content: { name: "ada" } }, ROOT),
      { kind: "cancelled-invalid", cancelled: true, errorFields: [], unsupportedRequired: true },
    );
    assert.deepEqual(resolved, [{ id: "e-1", result: { action: "cancel" } }]);
  });

  it("onRejected runs before the forced cancel resolves, and only for a failed re-validation", () => {
    const order: string[] = [];
    const chat = fake<"pendingInteractions" | "resolveInteraction">({
      pendingInteractions: () => [FORM("e-1"), FORM("e-2", { unconstructable: "malformed-schema" })],
      resolveInteraction: (id) => { order.push(`resolve ${id}`); return true; },
    });
    const onRejected = (r: { errorFields: string[]; unsupportedRequired: boolean }) => { order.push(`rejected ${r.errorFields.join(",")}/${r.unsupportedRequired}`); };
    answerElicitation(chat, { interactionId: "e-1", action: "accept", content: {} }, ROOT, { onRejected });
    answerElicitation(chat, { interactionId: "e-2", action: "accept", content: {} }, ROOT, { onRejected });
    assert.deepEqual(order, ["rejected name/false", "resolve e-1", "resolve e-2"]);
  });

  it("a valid accept, a decline and a cancel settle", () => {
    const { chat, resolved } = chatWith([FORM("e-1")]);
    assert.deepEqual(answerElicitation(chat, { interactionId: "e-1", action: "accept", content: { name: "ada" } }, ROOT), { kind: "settled" });
    assert.deepEqual(answerElicitation(chat, { interactionId: "e-1", action: "decline" }, ROOT), { kind: "settled" });
    assert.deepEqual(answerElicitation(chat, { interactionId: "e-1", action: "cancel" }, ROOT), { kind: "settled" });
    assert.deepEqual(resolved.map((r) => r.result), [{ action: "accept", content: { name: "ada" } }, { action: "decline" }, { action: "cancel" }]);
  });
});

describe("chatCommands locateToolLocation", () => {
  type Entry = Parameters<typeof locateToolLocation>[0];
  const tool = (toolCallId: string, path: string) => ({ type: "tool" as const, toolCallId, locations: [{ path, line: 7 }] });

  function entryOf(): Entry {
    const rootItems = [tool("t-root", "root.ts")];
    const kidItems = [tool("t-kid", "kid.ts")];
    const kid = {
      childId: "kid",
      snapshot: () => ({ items: kidItems }),
      effectiveDirs: () => ({ cwd: "/kid-effective" }),
      receiptContext: (id: string) => (id === "t-kid" ? { cwd: "/kid-receipt" } : undefined),
    };
    return {
      cwd: "/root",
      chat: fake<"childNodes" | "snapshot" | "pendingInteractions" | "answeredPermissions">({
        childNodes: () => [kid] as unknown as ReturnType<ChatAggregate["childNodes"]>,
        snapshot: () => ({ items: rootItems }) as unknown as ReturnType<ChatAggregate["snapshot"]>,
        pendingInteractions: () => [PERMISSION("p-root"), PERMISSION("p-kid", "kid")],
        answeredPermissions: () => [
          ANSWERED("s-root", undefined, "settled-root.ts"),
          ANSWERED("s-kid", "kid", "settled-kid.ts"),
        ],
      }),
    };
  }

  it("reads a root tool row against the root cwd", () => {
    assert.deepEqual(
      locateToolLocation(entryOf(), { toolCallId: "t-root", locationIndex: 0 }, { displayedChildId: undefined }),
      { location: { path: "root.ts", line: 7 }, cwd: "/root" },
    );
  });

  it("a child tool row reads the child snapshot and takes the receipt-time cwd", () => {
    assert.deepEqual(
      locateToolLocation(entryOf(), { toolCallId: "t-kid", locationIndex: 0 }, { displayedChildId: "kid" }),
      { location: { path: "kid.ts", line: 7 }, cwd: "/kid-receipt" },
    );
    // The root's rows are not reachable from the child view.
    assert.equal(
      locateToolLocation(entryOf(), { toolCallId: "t-root", locationIndex: 0 }, { displayedChildId: "kid" }).location,
      undefined,
    );
  });

  it("a child cwd falls back from receipt to effective to root", () => {
    assert.equal(
      locateToolLocation(entryOf(), { toolCallId: "no-receipt", locationIndex: 0 }, { displayedChildId: "kid" }).cwd,
      "/kid-effective",
    );
    const entry = entryOf();
    const bare = { ...entry, chat: { ...entry.chat, childNodes: () => [] as unknown as ReturnType<ChatAggregate["childNodes"]> } };
    assert.equal(locateToolLocation(bare, { toolCallId: "t-kid", locationIndex: 0 }, { displayedChildId: "kid" }).cwd, "/root");
  });

  it("a missing row or index has no location", () => {
    assert.equal(locateToolLocation(entryOf(), { toolCallId: "nope", locationIndex: 0 }, { displayedChildId: undefined }).location, undefined);
    assert.equal(locateToolLocation(entryOf(), { toolCallId: "t-root", locationIndex: 4 }, { displayedChildId: undefined }).location, undefined);
  });

  it("a permission card is filtered to the displayed scope's owner", () => {
    assert.equal(
      locateToolLocation(entryOf(), { interactionId: "p-kid", index: 0 }, { displayedChildId: undefined }).location,
      undefined,
    );
    assert.deepEqual(
      locateToolLocation(entryOf(), { interactionId: "p-root", index: 0 }, { displayedChildId: undefined }),
      { location: { path: "src/a.ts", line: 3 }, cwd: "/root" },
    );
    assert.deepEqual(
      locateToolLocation(entryOf(), { interactionId: "p-kid", index: 0 }, { displayedChildId: "kid" }),
      { location: { path: "src/a.ts", line: 3 }, cwd: "/kid-effective" },
    );
    assert.equal(
      locateToolLocation(entryOf(), { interactionId: "p-root", index: 0 }, { displayedChildId: "kid" }).location,
      undefined,
    );
  });

  it("a settled permission card resolves after pending lookup, in its displayed scope only", () => {
    assert.deepEqual(
      locateToolLocation(entryOf(), { interactionId: "s-root", index: 0 }, { displayedChildId: undefined }),
      { location: { path: "settled-root.ts", line: 3 }, cwd: "/root" },
    );
    assert.equal(
      locateToolLocation(entryOf(), { interactionId: "s-kid", index: 0 }, { displayedChildId: undefined }).location,
      undefined,
      "the child's settled card is out of scope in the root view",
    );
    assert.deepEqual(
      locateToolLocation(entryOf(), { interactionId: "s-kid", index: 0 }, { displayedChildId: "kid" }),
      { location: { path: "settled-kid.ts", line: 3 }, cwd: "/kid-effective" },
      "the child's settled card resolves against the child's effective dir",
    );
    assert.equal(
      locateToolLocation(entryOf(), { interactionId: "s-root", index: 0 }, { displayedChildId: "kid" }).location,
      undefined,
      "the root settled card is out of scope in the child view",
    );
    assert.equal(
      locateToolLocation(entryOf(), { interactionId: "s-root", index: 4 }, { displayedChildId: undefined }).location,
      undefined,
      "out-of-range settled index has no location",
    );
  });

  it("a pending permission card wins over a settled card with the same id", () => {
    const entry = entryOf();
    const withSettledDuplicate: Entry = {
      ...entry,
      chat: { ...entry.chat, answeredPermissions: () => [ANSWERED("p-root", undefined, "settled-dup.ts")] },
    };
    assert.deepEqual(
      locateToolLocation(withSettledDuplicate, { interactionId: "p-root", index: 0 }, { displayedChildId: undefined }),
      { location: { path: "src/a.ts", line: 3 }, cwd: "/root" },
    );
  });
});

describe("chatCommands cancelCapturedTurn", () => {
  it("cancels only with a complete captured identity", async () => {
    const seen: Array<{ generation: number; turnToken: number }> = [];
    const chat = fake<"cancelTurn">({ cancelTurn: async (target) => { seen.push(target); return true; } });
    for (const identity of [{}, { generation: 1 }, { turnToken: 2 }]) {
      assert.deepEqual(cancelCapturedTurn(chat, identity), { acted: false, reason: "incomplete-identity" });
    }
    assert.deepEqual(seen, []);
    const outcome = cancelCapturedTurn(chat, { generation: 0, turnToken: 0 });
    assert.equal(outcome.acted, true);
    if (outcome.acted) assert.equal(await outcome.accepted, true);
    assert.deepEqual(seen, [{ generation: 0, turnToken: 0 }]);
  });

  it("hands back the aggregate's own refusal", async () => {
    const chat = fake<"cancelTurn">({ cancelTurn: async () => false });
    const outcome = cancelCapturedTurn(chat, { generation: 3, turnToken: 4 });
    assert.equal(outcome.acted && (await outcome.accepted), false);
  });
});

describe("chatCommands resolveDirectedCounterpart", () => {
  type DirectedChat = Pick<ChatAggregate, "snapshot" | "state" | "childNodes">;
  const row = (messageId: string, participants: { sender?: string; recipient?: string }, linkable?: boolean) => ({
    type: "sessionMessage" as const,
    messageId,
    participants,
    ...(linkable !== undefined ? { link: { linkable, linkTitle: "" } } : {}),
  });

  function chatOf(items: unknown[], state: { sessionId?: string } = { sessionId: "root" }): DirectedChat {
    return fake<"snapshot" | "state" | "childNodes">({
      snapshot: () => ({ items }) as unknown as ReturnType<ChatAggregate["snapshot"]>,
      state: () => state as unknown as ReturnType<ChatAggregate["state"]>,
      childNodes: () => [{ childId: "kid", childSessionId: "kid-session" }] as unknown as ReturnType<ChatAggregate["childNodes"]>,
    });
  }

  it("resolves the other side of a root exchange to the announced child", () => {
    const chat = chatOf([row("m1", { sender: "root", recipient: "kid-session" }, true), row("m2", { sender: "kid-session", recipient: "root" }, true)]);
    for (const messageId of ["m1", "m2"]) {
      assert.deepEqual(resolveDirectedCounterpart(chat, messageId), { acted: true, childId: "kid" });
    }
  });

  it("an unknown message or an unknown root session is inert", () => {
    assert.deepEqual(resolveDirectedCounterpart(chatOf([]), "m1"), { acted: false, reason: "unknown-message" });
    const chat = chatOf([row("m1", { sender: "root", recipient: "kid-session" }, true)], {});
    assert.deepEqual(resolveDirectedCounterpart(chat, "m1"), { acted: false, reason: "unknown-message" });
  });

  it("refuses a row the store did not mark linkable, whether it is unlinked or has no link at all", () => {
    const chat = chatOf([row("unlinked", { sender: "root", recipient: "kid-session" }, false), row("nolink", { sender: "root", recipient: "kid-session" })]);
    for (const messageId of ["unlinked", "nolink"]) {
      assert.deepEqual(resolveDirectedCounterpart(chat, messageId), { acted: false, reason: "not-linkable" });
    }
  });

  it("refuses a child-to-child exchange, a self link, a missing side and an unannounced peer", () => {
    const chat = chatOf([
      row("c2c", { sender: "a", recipient: "b" }, true),
      row("self", { sender: "root", recipient: "root" }, true),
      row("lonely", { sender: "root" }, true),
      row("ghost", { sender: "root", recipient: "ghost-session" }, true),
    ]);
    assert.deepEqual(resolveDirectedCounterpart(chat, "c2c"), { acted: false, reason: "not-root-exchange" });
    assert.deepEqual(resolveDirectedCounterpart(chat, "self"), { acted: false, reason: "no-counterpart" });
    assert.deepEqual(resolveDirectedCounterpart(chat, "lonely"), { acted: false, reason: "no-counterpart" });
    assert.deepEqual(resolveDirectedCounterpart(chat, "ghost"), { acted: false, reason: "unannounced" });
  });
});

describe("chatCommands decideLaunch", () => {
  const entry = (name: string): CatalogEntry => ({ name, agentDefinition: { command: "run", args: [] } }) as unknown as CatalogEntry;
  const consentOf = (granted: string[]): Pick<ConsentStore, "has"> => ({ has: (name) => granted.includes(name) });

  it("an agent missing from the current catalog is unknown, without consulting consent", () => {
    const consent: Pick<ConsentStore, "has"> = { has: () => { throw new Error("must not consult consent"); } };
    assert.deepEqual(decideLaunch([entry("a")], consent, "b"), { kind: "unknown-agent" });
  });

  it("returns the current catalog entry, granted or needing consent", () => {
    const catalog = [entry("a"), entry("b")];
    assert.deepEqual(decideLaunch(catalog, consentOf(["a"]), "a"), { kind: "granted", entry: catalog[0] });
    assert.deepEqual(decideLaunch(catalog, consentOf(["a"]), "b"), { kind: "consent-required", entry: catalog[1] });
  });
});

describe("chatCommands startReplacementSession", () => {
  const agent = { name: "a", agentDefinition: { command: "run", args: [] } } as unknown as CatalogEntry;

  function service(outcome: StartOutcome) {
    const calls: Array<{ entry: CatalogEntry; options: { cwdDir?: string } }> = [];
    return {
      calls,
      startConversation: async (entry: CatalogEntry, options: { cwdDir?: string }) => { calls.push({ entry, options }); return outcome; },
    };
  }

  it("starts in the replaced chat's directory and reports a different chat as started", async () => {
    const svc = service({ status: "started", chatId: "new" });
    assert.deepEqual(await startReplacementSession(svc, agent, { chatId: "old", cwd: "/work" }), { kind: "started", chatId: "new" });
    assert.deepEqual(svc.calls, [{ entry: agent, options: { cwdDir: "/work" } }]);
  });

  it("the very chat it was meant to replace is not a replacement", async () => {
    assert.deepEqual(await startReplacementSession(service({ status: "started", chatId: "old" }), agent, { chatId: "old", cwd: "/" }), { kind: "not-started" });
  });

  it("maps every other start outcome", async () => {
    const error = new Error("boom");
    const run = (outcome: StartOutcome) => startReplacementSession(service(outcome), agent, { chatId: "old", cwd: "/" });
    assert.deepEqual(await run({ status: "consent-required", entry: agent }), { kind: "consent-required", entry: agent });
    assert.deepEqual(await run({ status: "failed", error }), { kind: "failed", error });
    assert.deepEqual(await run({ status: "unknown-agent" }), { kind: "unknown-agent" });
    assert.deepEqual(await run({ status: "cancelled" }), { kind: "not-started" });
    assert.deepEqual(await run({ status: "stale" }), { kind: "not-started" });
  });

  it("lets a thrown start propagate to the host", async () => {
    const svc = { startConversation: async (): Promise<StartOutcome> => { throw new Error("spawn failed"); } };
    await assert.rejects(startReplacementSession(svc, agent, { chatId: "old", cwd: "/" }), /spawn failed/);
  });
});

describe("chatCommands confirmReplacement", () => {
  const chatWith = (binding: unknown) => fake<"state">({ state: () => ({ binding }) as unknown as ReturnType<ChatAggregate["state"]> });
  const gone = { state: "failed-open", reason: "gone", intent: { kind: "open-existing" } };
  const established = { state: "established" };

  it("is valid only for the armed chat whose binding still needs recovery", () => {
    assert.deepEqual(confirmReplacement("c1", "c1", chatWith(gone)), { valid: true });
  });

  it("a confirm for a chat that was not armed is refused, armed for another chat or not armed at all", () => {
    assert.deepEqual(confirmReplacement(undefined, "c1", chatWith(gone)), { valid: false, reason: "not-armed" });
    assert.deepEqual(confirmReplacement("c2", "c1", chatWith(gone)), { valid: false, reason: "not-armed" });
  });

  it("a vanished chat or a binding that recovered since arming is refused", () => {
    assert.deepEqual(confirmReplacement("c1", "c1", undefined), { valid: false, reason: "unknown-chat" });
    assert.deepEqual(confirmReplacement("c1", "c1", chatWith(established)), { valid: false, reason: "no-recovery" });
    assert.deepEqual(confirmReplacement("c1", "c1", chatWith(undefined)), { valid: false, reason: "no-recovery" });
  });
});

describe("chatCommands launchRefusal", () => {
  const entry = (name: string, command = "run"): CatalogEntry => ({ name, agentDefinition: { command, args: [] } }) as unknown as CatalogEntry;
  const consentOf = (granted: string[]): Pick<ConsentStore, "has"> => ({ has: (name) => granted.includes(name) });

  it("a chat or project that is not live is refused as unknown", () => {
    const refused = { reason: "unknown-chat", message: "Reconnect refused: chat c1 is no longer live." };
    assert.deepEqual(launchRefusal("c1", undefined, { catalog: [entry("a")], consent: consentOf(["a"]) }), refused);
    assert.deepEqual(launchRefusal("c1", { agentName: "a" }, undefined), refused);
  });

  it("an agent missing from the effective catalog is refused before consent is consulted", () => {
    const consent: Pick<ConsentStore, "has"> = { has: () => { throw new Error("must not consult consent"); } };
    assert.deepEqual(launchRefusal("c1", { agentName: "a" }, { catalog: [entry("b")], consent }), {
      reason: "missing-agent-definition",
      message: 'Reconnect refused: agent definition "a" is not in the current effective catalog. Add or restore it in the agent management surface, then reconnect.',
    });
  });

  it("a definition without a consent grant is refused", () => {
    assert.deepEqual(launchRefusal("c1", { agentName: "a" }, { catalog: [entry("a")], consent: consentOf([]) }), {
      reason: "consent-required",
      message: 'Reconnect refused: the current agent definition for "a" has not been consented. Launch it again to review the command and grant consent.',
    });
  });

  it("a catalogued and consented agent is not refused; consent is asked about the CURRENT definition", () => {
    const asked: unknown[] = [];
    const consent: Pick<ConsentStore, "has"> = { has: (name, tuple) => { asked.push([name, tuple.command]); return true; } };
    assert.equal(launchRefusal("c1", { agentName: "a" }, { catalog: [entry("a", "current")], consent }), undefined);
    assert.deepEqual(asked, [["a", "current"]]);
  });
});

describe("chatCommands grantShownConsent", () => {
  const def = (command: string, args: string[] = []) => ({ command, args });
  const entry = (name: string, command: string, args: string[] = []): CatalogEntry => ({ name, agentDefinition: def(command, args) }) as unknown as CatalogEntry;
  const store = () => {
    const granted: unknown[] = [];
    return { granted, grant: (name: string, tuple: unknown) => { granted.push([name, tuple]); } };
  };

  it("grants the current catalog entry when its launch identity is the one shown", () => {
    const consent = store();
    const catalog = [entry("a", "run", ["--x"])];
    assert.deepEqual(grantShownConsent(catalog, consent, { agentName: "a", agentDefinition: def("run", ["--x"]) }), { kind: "granted", entry: catalog[0] });
    assert.deepEqual(consent.granted, [["a", catalog[0]!.agentDefinition]]);
  });

  it("undefined args and an empty list are the same identity", () => {
    const consent = store();
    const catalog = [{ name: "a", agentDefinition: { command: "run" } } as unknown as CatalogEntry];
    assert.equal(grantShownConsent(catalog, consent, { agentName: "a", agentDefinition: def("run", []) }).kind, "granted");
  });

  it("withdraws the grant when the command or args changed since the card was shown", () => {
    const consent = store();
    assert.deepEqual(grantShownConsent([entry("a", "other")], consent, { agentName: "a", agentDefinition: def("run") }), { kind: "identity-changed" });
    assert.deepEqual(grantShownConsent([entry("a", "run", ["--new"])], consent, { agentName: "a", agentDefinition: def("run") }), { kind: "identity-changed" });
    assert.deepEqual(consent.granted, []);
  });

  it("withdraws the grant when only env changed since the card was shown", () => {
    const consent = store();
    const shown = { command: "run", args: [], env: { A: "1" } };
    const current = { name: "a", agentDefinition: { command: "run", args: [], env: { A: "2" } } } as unknown as CatalogEntry;
    assert.deepEqual(grantShownConsent([current], consent, { agentName: "a", agentDefinition: shown }), { kind: "identity-changed" });
    assert.deepEqual(grantShownConsent([current], consent, { agentName: "a", agentDefinition: { ...shown, env: { A: "2" } } }), { kind: "granted", entry: current });
    assert.deepEqual(consent.granted, [["a", current.agentDefinition]]);
  });

  it("withdraws the grant when the agent is gone from the catalog", () => {
    const consent = store();
    assert.deepEqual(grantShownConsent([entry("b", "run")], consent, { agentName: "a", agentDefinition: def("run") }), { kind: "identity-changed" });
    assert.deepEqual(consent.granted, []);
  });

});

describe("chatCommands childCancelEffect", () => {
  it("a sent or already-pending activation shows nothing", () => {
    assert.equal(childCancelEffect({ kind: "sent", childSessionId: "s" }), "none");
    assert.equal(childCancelEffect({ kind: "already-pending", childSessionId: "s" }), "none");
  });

  it("a refused activation is a stale action and a failed send is a send failure", () => {
    assert.equal(childCancelEffect({ kind: "refused", reason: "not-a-member" }), "stale-action");
    assert.equal(childCancelEffect({ kind: "refused", reason: "confirmed-idle" }), "stale-action");
    assert.equal(childCancelEffect({ kind: "send-failed", childSessionId: "s" }), "send-failed");
  });
});

describe("chatCommands resolveUrlCard", () => {
  const URL_CARD = (interactionId: string, url: string | undefined, childId?: string): PendingInteraction => ({
    kind: "elicitation",
    requestId: `req-${interactionId}`,
    mode: "url",
    message: "",
    ...(url === undefined ? {} : { url }),
    interactionId,
    ...(childId !== undefined ? { child: { childId } as NonNullable<PendingInteraction["child"]> } : {}),
  });
  const chatWith = (cards: PendingInteraction[]) => fake<"pendingInteractions">({ pendingInteractions: () => cards });

  it("resolves a root card for the root owner only, and a child card for its own child only", () => {
    const root = URL_CARD("root", "https://example.com/auth");
    const child = URL_CARD("kid", "https://example.com/kid", "child-1");
    assert.deepEqual(resolveUrlCard(chatWith([root, child]), "root", undefined), { kind: "openable", url: "https://example.com/auth" });
    assert.deepEqual(resolveUrlCard(chatWith([root, child]), "root", "child-1"), { kind: "no-card" });
    assert.deepEqual(resolveUrlCard(chatWith([root, child]), "kid", "child-1"), { kind: "openable", url: "https://example.com/kid" });
    assert.deepEqual(resolveUrlCard(chatWith([root, child]), "kid", undefined), { kind: "no-card" });
    assert.deepEqual(resolveUrlCard(chatWith([root, child]), "kid", "child-2"), { kind: "no-card" });
  });

  it("refuses non-url cards, missing cards, absent URLs and non-openable URLs", () => {
    assert.deepEqual(resolveUrlCard(chatWith([FORM("form")]), "form", undefined), { kind: "no-card" });
    assert.deepEqual(resolveUrlCard(chatWith([URL_CARD("missing-url", undefined)]), "missing-url", undefined), { kind: "no-card" });
    assert.deepEqual(resolveUrlCard(chatWith([URL_CARD("vanished", "https://example.com")]), "gone", undefined), { kind: "no-card" });
    assert.deepEqual(resolveUrlCard(undefined, "c", undefined), { kind: "no-card" });
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "not a url"]) {
      assert.deepEqual(resolveUrlCard(chatWith([URL_CARD("bad", url)]), "bad", undefined), { kind: "not-openable" }, url);
    }
  });
});

describe("chatCommands recovery notices", () => {
  const text = (frame: NoticeFrame | undefined): string => frame?.text ?? "";

  it("retryFailedNotice quotes the error message with the error tone", () => {
    assert.deepEqual(retryFailedNotice(new Error("retry boom")), {
      t: "notice",
      code: "recovery.retry-failed",
      text: "retry boom",
      tone: "error",
    });
    assert.equal(text(retryFailedNotice("plain failure")), "plain failure");
  });

  it("replacementOutcomeNotice sends the server's sentence for every non-started outcome", () => {
    const entry = { name: "agent", agentDefinition: { command: "run" } } as CatalogEntry;
    const table: Array<[Parameters<typeof replacementOutcomeNotice>[0], string | undefined]> = [
      [{ kind: "failed", error: new Error("boom") }, "Could not start a new session: boom. Your unsent message is still in this chat."],
      [{ kind: "unknown-agent" }, 'Could not start a new session: agent definition "agent" is not in the current effective catalog. Your unsent message is still in this chat.'],
      [{ kind: "consent-required", entry }, 'Could not start a new session: launch consent is required for "agent". Your unsent message is still in this chat.'],
      [{ kind: "not-started" }, "Could not start a new session: the launch changed before it could start. Your unsent message is still in this chat."],
      [{ kind: "started", chatId: "next" }, undefined],
    ];
    for (const [outcome, expected] of table) {
      const notice = replacementOutcomeNotice(outcome, "agent");
      assert.equal(notice?.code, expected === undefined ? undefined : "recovery.new-session-failed", outcome.kind);
      assert.equal(notice?.tone, expected === undefined ? undefined : "error", outcome.kind);
      assert.equal(notice?.text, expected, outcome.kind);
      assert.equal(notice?.chatId, undefined, "the host addresses the frame");
    }
  });

  it("restartConfirmNotice warns for a stale confirm unless a refusal was already posted", () => {
    assert.deepEqual(restartConfirmNotice("stale", false), {
      t: "notice",
      code: "recovery.restart-stale",
      text: "That restart confirmation is no longer valid. Nothing was restarted.",
      tone: "warning",
    });
    assert.equal(restartConfirmNotice("stale", true), undefined);
    assert.equal(restartConfirmNotice("started", false), undefined);
  });
});
