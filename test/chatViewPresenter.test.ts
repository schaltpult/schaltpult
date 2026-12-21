import { strict as assert } from "node:assert";
import { createChatViewPresenter } from "../src/presentation/chatViewPresenter.js";
import { projectSnapshot, projectTurn } from "../src/presentation/chatSemantics.js";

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
  it("projects the host send-now offer flag", () => {
    const message = projectTurn(
      "chat",
      { turn: { phase: "running" }, lifecycle: { phase: "ready" }, sendNowOffered: true },
      "Working",
    );
    assert.equal(message.sendNowOffered, true);
  });
  it("projects the host busy-send default flag", () => {
    const message = projectTurn(
      "chat",
      { turn: { phase: "running" }, lifecycle: { phase: "ready" }, sendNowOffered: true, sendNowDefault: true },
      "Working",
    );
    assert.equal(message.sendNowDefault, true);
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

describe("snapshot delivery", () => {
  it("flushes reentrant operations after installation in order", () => {
    const { createSnapshotDelivery } = require("../src/presentation/chatViewPresenter.js") as typeof import("../src/presentation/chatViewPresenter.js");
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
    const { subscribeChatOperations } = require("../src/presentation/chatViewPresenter.js") as typeof import("../src/presentation/chatViewPresenter.js");
    const listeners = new Set<(event: any) => void>();
    const facts = { subscribe(callback: (event: any) => void) { listeners.add(callback); return () => { listeners.delete(callback); }; } };
    const a: string[] = [];
    const b: string[] = [];
    const stop = subscribeChatOperations(facts, (event) => a.push(event.seam));
    subscribeChatOperations(facts, (event) => b.push(event.seam));
    for (const listener of listeners) listener({ type: "aggregate", chatId: "a", seam: "emit", args: [{}] });
    stop();
    for (const listener of listeners) listener({ type: "aggregate", chatId: "a", seam: "onChildOp", args: [{}] });
    for (const listener of listeners) listener({ type: "membership", chatIds: [] });
    assert.deepEqual(a, ["emit"]);
    assert.deepEqual(b, ["emit", "onChildOp"]);
  });
});

describe("snapshot boundary (49 D-11)", () => {
  type Delivery = ReturnType<typeof import("../src/presentation/chatViewPresenter.js").createSnapshotDelivery<{ rev: number }>>;
  // RED-phase shim: revOf is an additive second argument (49 D-11).
  type MakeDelivery = <T>(deliver: (operation: T) => void, revOf?: (operation: T) => number | undefined) => ReturnType<typeof import("../src/presentation/chatViewPresenter.js").createSnapshotDelivery<T>>;
  // RED-phase shim: finish() gains an additive options argument.
  const finishWithBase = (delivery: Delivery, install: () => void, baseRev: number): void =>
    (delivery.finish as unknown as (install: () => void, options?: { baseRev?: number }) => void)(install, { baseRev });

  it("drops buffered operations the snapshot base already covers and keeps newer ones", () => {
    const { createSnapshotDelivery } = require("../src/presentation/chatViewPresenter.js") as typeof import("../src/presentation/chatViewPresenter.js");
    const makeDelivery = createSnapshotDelivery as unknown as MakeDelivery;
    const delivered: number[] = [];
    let installed = false;
    const delivery = makeDelivery<{ rev: number }>(
      (op) => { assert.ok(installed, "the tail replays only after install"); delivered.push(op.rev); },
      (op) => op.rev,
    );
    delivery.begin();
    delivery.deliver({ rev: 5 });
    delivery.deliver({ rev: 6 });
    finishWithBase(delivery, () => { installed = true; }, 5);
    assert.deepEqual(delivered, [6]);
  });

  it("finishes an empty buffer with a base revision and delivers nothing", () => {
    const { createSnapshotDelivery } = require("../src/presentation/chatViewPresenter.js") as typeof import("../src/presentation/chatViewPresenter.js");
    const makeDelivery = createSnapshotDelivery as unknown as MakeDelivery;
    const delivered: number[] = [];
    const delivery = makeDelivery<{ rev: number }>((op) => delivered.push(op.rev), (op) => op.rev);
    delivery.begin();
    finishWithBase(delivery, () => {}, 5);
    assert.deepEqual(delivered, []);
  });

  it("replays every buffered operation when no revision extractor is configured", () => {
    const { createSnapshotDelivery } = require("../src/presentation/chatViewPresenter.js") as typeof import("../src/presentation/chatViewPresenter.js");
    const delivered: number[] = [];
    const delivery = createSnapshotDelivery<{ rev: number }>((op) => delivered.push(op.rev));
    delivery.begin();
    delivery.deliver({ rev: 5 });
    delivery.deliver({ rev: 6 });
    finishWithBase(delivery, () => {}, 5);
    assert.deepEqual(delivered, [5, 6]);
  });
});
