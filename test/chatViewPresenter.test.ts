import { strict as assert } from "node:assert";
import { createChatViewPresenter, createSnapshotDelivery, subscribeChatOperations } from "../src/presentation/chatViewPresenter.js";
import type { ProjectFactEvent } from "../src/application/projectFacts.js";
import { projectChatInteractions, projectSnapshot, projectTurn } from "../src/presentation/chatSemantics.js";

describe("chat view presenter", () => {
  it("projects root and child snapshots and turn state", () => {
    const snapshot = { rev: 3, items: ["item"] };
    assert.deepEqual(projectSnapshot("chat", snapshot, null), { t: "snapshot", chatId: "chat", rev: 3, items: ["item"], firstUnseenItemId: null });
    assert.deepEqual(projectSnapshot("chat", snapshot, "item", "child"), { t: "snapshot", chatId: "chat", childId: "child", rev: 3, items: ["item"], firstUnseenItemId: "item" });
    assert.deepEqual(projectTurn("chat", { turn: { phase: "running" }, lifecycle: { phase: "ready" } }, "Working"), { t: "turn", chatId: "chat", phase: "running", ready: true, stateWord: "Working", identity: null, sendNowOffered: false, sendNowDefault: false });
    // 40-13 (AM-08): an active turn projects its captured target; absent
    // stays an explicit null (never fabricated).
    assert.deepEqual(
      projectTurn("chat", { turn: { phase: "running" }, lifecycle: { phase: "ready" }, turnIdentity: { status: "active", generation: 4, turnToken: 2 } }, "Working"),
      { t: "turn", chatId: "chat", phase: "running", ready: true, stateWord: "Working", identity: { generation: 4, turnToken: 2 }, sendNowOffered: false, sendNowDefault: false },
    );
  });
  it("replays the turn and its in-progress flag together", () => {
    const presenter = createChatViewPresenter();
    const messages: unknown[] = [];
    const flags: boolean[] = [];
    for (const phase of ["running", "waiting", "cancelRequested", "idle"] as const) {
      presenter.replayTurn("chat", { turn: { phase }, lifecycle: { phase: "ready" } }, null,
        (active) => flags.push(active), (message) => messages.push(message));
    }
    assert.deepEqual(flags, [true, true, true, false]);
    assert.deepEqual(messages.map((message) => (message as { phase: string }).phase), ["running", "waiting", "cancelRequested", "idle"]);
  });
  it("replays each semantic projection in native order on every presentation", () => {
    const output: string[] = [];
    const presenter = createChatViewPresenter();
    const steps = {
      auth: () => output.push("auth"),
      interactions: () => output.push("interactions"),
      queue: () => output.push("queue"),
      attachments: () => output.push("attachments"),
      attention: () => output.push("attention"),
      recovery: () => output.push("recovery"),
      restart: () => output.push("restart"),
      health: () => output.push("health"),
    };
    presenter.replay(steps);
    presenter.replay(steps);
    const expected = ["auth", "interactions", "queue", "attachments", "attention", "recovery", "restart", "health"];
    assert.deepEqual(output, [...expected, ...expected]);
  });
});

describe("interaction projections by owner scope (finding 27)", () => {
  it("keeps child-owned settled cards out of the root view and keeps the child view to its own", () => {
    const kid = { childId: "kid", childSessionId: "s-kid", label: "Kid", rootChatId: "c", rootSessionId: "s", generation: 1 };
    const chat: Parameters<typeof projectChatInteractions>[1] = {
      pendingInteractions: () => [],
      answeredPermissions: () => [
        { interactionId: "root-p", title: "Root", options: [], chosenOptionId: "allow", autoPicked: false, outcome: "answered" },
        { interactionId: "kid-p", title: "Kid", options: [], chosenOptionId: "allow", autoPicked: false, outcome: "answered", child: kid },
      ],
      answeredElicitations: () => [
        { interactionId: "root-e", kind: "elicitation", mode: "form", message: "root", outcome: "accept" },
        { interactionId: "kid-e", kind: "elicitation", mode: "form", message: "kid", outcome: "accept", child: kid },
      ],
      autoApprove: () => false,
      connectionIdentity: () => undefined,
      sessionOptions: () => undefined,
      availableCommands: () => undefined,
      latestUsage: () => undefined,
    };
    const root = projectChatInteractions("c", chat);
    assert.deepEqual(root.settled.map((card) => card.interactionId), ["root-p"]);
    assert.deepEqual(root.settledElicitations.map((card) => card.interactionId), ["root-e"]);
    const child = projectChatInteractions("c", chat, "kid");
    assert.deepEqual(child.settled.map((card) => card.interactionId), ["kid-p"]);
    assert.deepEqual(child.settledElicitations.map((card) => card.interactionId), ["kid-e"]);
  });
});

describe("snapshot delivery", () => {
  it("flushes reentrant operations after installation in order", () => {
    const delivered: number[] = [];
    let revision = 0;
    const delivery = createSnapshotDelivery<number>((op) => {
      if (op > revision) delivered.push(op);
      if (op === 3) delivery.deliver(4);
    });
    delivery.begin();
    delivery.deliver(2);
    delivery.deliver(3);
    delivery.finish(() => { revision = 2; });
    assert.deepEqual(delivered, [3, 4]);
  });
});

describe("authoritative operation subscriptions", () => {
  it("routes only operation facts and releases its own subscription", () => {
    const listeners = new Set<(event: ProjectFactEvent) => void>();
    const facts = { subscribe(callback: (event: ProjectFactEvent) => void) { listeners.add(callback); return () => { listeners.delete(callback); }; } };
    const a: string[] = [];
    const b: string[] = [];
    const stop = subscribeChatOperations(facts, (event) => a.push(event.seam));
    subscribeChatOperations(facts, (event) => b.push(event.seam));
    const emit: ProjectFactEvent = { type: "aggregate", chatId: "a", seam: "emit", args: [{ chatId: "a", rev: 1, op: { kind: "remove", id: "i" } }] };
    const childOp: ProjectFactEvent = { type: "aggregate", chatId: "a", seam: "onChildOp", args: [{ rootChatId: "a", childId: "k", rev: 1, op: { kind: "remove", id: "i" } }] };
    for (const listener of listeners) listener(emit);
    stop();
    for (const listener of listeners) listener(childOp);
    for (const listener of listeners) listener({ type: "membership", chatIds: [] });
    assert.deepEqual(a, ["emit"]);
    assert.deepEqual(b, ["emit", "onChildOp"]);
  });
});

describe("snapshot boundary (49 D-11)", () => {
  it("drops buffered operations the snapshot base already covers and keeps newer ones", () => {
    const delivered: number[] = [];
    let installed = false;
    const delivery = createSnapshotDelivery<{ rev: number }>(
      (op) => { assert.ok(installed, "the tail replays only after install"); delivered.push(op.rev); },
      (op) => op.rev,
    );
    delivery.begin();
    delivery.deliver({ rev: 5 });
    delivery.deliver({ rev: 6 });
    delivery.finish(() => { installed = true; }, { baseRev: 5 });
    assert.deepEqual(delivered, [6]);
  });

  it("finishes an empty buffer with a base revision and delivers nothing", () => {
    const delivered: number[] = [];
    const delivery = createSnapshotDelivery<{ rev: number }>((op) => delivered.push(op.rev), (op) => op.rev);
    delivery.begin();
    delivery.finish(() => {}, { baseRev: 5 });
    assert.deepEqual(delivered, []);
  });

  it("replays every buffered operation when no revision extractor is configured", () => {
    const delivered: number[] = [];
    const delivery = createSnapshotDelivery<{ rev: number }>((op) => delivered.push(op.rev));
    delivery.begin();
    delivery.deliver({ rev: 5 });
    delivery.deliver({ rev: 6 });
    delivery.finish(() => {}, { baseRev: 5 });
    assert.deepEqual(delivered, [5, 6]);
  });
});
