// 8D2 (R-1) P: the prompt delivery/queue module through its public surface with
// a fake ctx. Covers queue ordering and projections, drop settlement, the v2
// cancelled-queue failure and every drain hold gate that the real aggregate
// cannot reach deterministically (no connection, mid-turn v1, retained binding).

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import {
  createPromptDelivery,
  type PromptDelivery,
  type PromptDeliveryCtx,
} from "../src/chat/promptDelivery.js";
import { AttachmentSendError } from "../src/attachments/blockBuilder.js";
import { PromptTooLargeError } from "../src/attachments/promptBudget.js";
import type { PeerCapabilities } from "../src/connection/initializeTypes.js";
import type { PromptResult } from "../src/protocol/peer.js";
import type { ChatAggregateDeps, GenerationOwner } from "../src/chat/chatTypes.js";
import type { SessionBinding } from "../src/connection/sessionBinding.js";
import type { QueuedPromptProjection } from "../src/chat/promptQueue.js";
import { createRequestTracker } from "../src/chat/requestTracker.js";
import { createSessionRouter } from "../src/subagents/router.js";
import { createTimelineReducer } from "../src/timeline/reducer.js";
import { fakePeer } from "./support/fakePeer.js";
import { settle, until } from "./support/ticks.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


function makeOwner(version: 1 | 2, opts: { sessionId?: string; capabilities?: PeerCapabilities } = {}): GenerationOwner {
  const owner: GenerationOwner = {
    identity: { chatId: "fake-chat", generation: 1 },
    tracker: createRequestTracker(noopLog),
    cancellation: new AbortController(),
    retired: false,
    pendingUpdates: [],
    foregroundSeen: false,
    interactions: [],
    answered: [],
    answeredElicitations: [],
    cancelRequested: new Set<string>(),
    router: createSessionRouter(() => undefined),
    ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
  };
  owner.connection = { peer: fakePeer(version), close: () => {} };
  if (opts.capabilities !== undefined) owner.capabilities = opts.capabilities;
  return owner;
}

type Records = {
  queued: QueuedPromptProjection[];
  delivered: string[];
  failures: string[];
  settled: Array<{ actionId: string; outcome: string }>;
  dropped: string[];
  rows: string[];
  logs: string[];
};

type Harness = {
  delivery: PromptDelivery;
  records: Records;
  owner: GenerationOwner;
  setDisposed(disposed: boolean): void;
};

function makeHarness(options: {
  version?: 1 | 2;
  binding?: SessionBinding;
  turn?: "idle" | "running";
  lifecycle?: "initial" | "connecting" | "ready" | "crashed";
  connection?: boolean;
  capabilities?: PeerCapabilities;
  disposed?: boolean;
} = {}): Harness {
  const records: Records = { queued: [], delivered: [], failures: [], settled: [], dropped: [], rows: [], logs: [] };
  const owner = makeOwner(options.version ?? 1, { sessionId: "s1", ...(options.capabilities !== undefined ? { capabilities: options.capabilities } : {}) });
  if (options.connection === false) owner.connection = undefined;
  let binding: SessionBinding = options.binding ?? { state: "established", sessionId: "s1", intent: { kind: "first-send" } };
  let turn: "idle" | "running" = options.turn ?? "idle";
  let lifecycle: "initial" | "connecting" | "ready" | "crashed" = options.lifecycle ?? "ready";
  let disposed = options.disposed ?? false;
  let seq = 0;
  const deps: ChatAggregateDeps = {
    spawnAgent: () => { throw new Error("not used"); },
    createConnection: () => { throw new Error("not used"); },
    initialize: async () => { throw new Error("not used"); },
    isAuthIntent: () => false,
    isAuthRequired: () => false,
    log: collectLog((line) => records.logs.push(line)),
    emit: () => {},
    onStateChange: () => {},
    onQueuedChange: (projection) => records.queued.push(projection),
    onQueuedDelivery: (delivery) => records.delivered.push(delivery.text),
    onQueuedDeliveryFailure: (failure) => records.failures.push(failure.text),
    onQueuedDeliverySettled: (settled) => records.settled.push({ actionId: settled.actionId, outcome: settled.outcome }),
    onQueuedItemDropped: (actionId) => records.dropped.push(actionId),
  };
  const ctx: PromptDeliveryCtx = {
    chatId: "fake-chat",
    cwd: "/ws",
    deps,
    owns: () => true,
    reducer: createTimelineReducer("fake-chat"),
    rewinding: () => false,
    isDisposed: () => disposed,
    current: () => owner,
    lifecycle: () => ({ phase: lifecycle }),
    turn: () => ({ phase: turn }),
    binding: () => binding,
    setBinding: (next) => { binding = next; },
    setCreatingSession: () => {},
    protocolVersionOf: (o) => o.connection?.peer.protocolVersion,
    nextQueueId: () => `queued-${++seq}`,
    sessionOptionsCache: {
      initialConfigOptions: () => [],
      adoptNewSession: async () => {},
    },
    drainPending: () => {},
    observeActivity: () => {},
    applyTurn: () => true,
    emitOp: () => {},
    emitHostRow: (item) => records.rows.push(item.type),
    nextRowId: (prefix) => `${prefix}-${++seq}`,
    // The aggregate writes the row and raises the bar entry; the harness only counts the row.
    emitRecord: () => { records.rows.push("notice"); },
    promptFailureSpec: (_error, localDetail) => ({ code: "prompt.failed", params: { detail: localDetail } }),
    publishInteractions: () => {},
    settleV2Insertion: () => {},
    applyUpdate: () => true,
    routeAuthError: () => {},
    routePromptAuthError: () => {},
    notifyStateChange: () => {},
    noteV2Insertion: () => {},
  };
  return { delivery: createPromptDelivery(ctx), records, owner, setDisposed: (value) => { disposed = value; } };
}

const states = (records: Records) => records.queued.map((projection) => projection.items.map((item) => item.state));

describe("promptDelivery (8D2)", () => {
  it("projects the FIFO in order and removes by host id", () => {
    const h = makeHarness();
    h.delivery.enqueuePrompt("first");
    const projection = h.delivery.enqueuePrompt("second");
    assert.deepEqual(projection.items.map((item) => item.preview), ["first", "second"]);
    assert.equal(projection.count, 2);
    assert.equal(projection.lastDelta, "enqueued");
    assert.equal(h.delivery.removeQueued("forged"), false);
    assert.equal(h.delivery.removeQueued(projection.items[0]!.id), true);
    assert.deepEqual(h.delivery.queueProjectionNow().items.map((item) => item.preview), ["second"]);
    h.delivery.clearQueued();
    assert.equal(h.delivery.queueProjectionNow().count, 0);
    assert.equal(h.delivery.queueProjectionNow().lastDelta, "cleared");
  });

  it("queuedPromptText reads waiting items and the in-flight handoff row, and reports unknown/removed ids absent", async () => {
    const h = makeHarness({ version: 2 });
    const first = h.delivery.enqueuePrompt("waiting full text");
    const waitId = first.items[0]!.id;
    assert.deepEqual(h.delivery.queuedPromptText(waitId), { found: true, text: "waiting full text" });
    assert.deepEqual(h.delivery.queuedPromptText("forged"), { found: false });
    assert.equal(h.delivery.removeQueued(waitId), true);
    assert.deepEqual(h.delivery.queuedPromptText(waitId), { found: false });
    assert.equal(h.delivery.removeQueued("forged"), false);

    const pending: Array<() => void> = [];
    h.owner.connection!.peer.prompt = () => new Promise((resolve) => {
      pending.push(() => resolve({ accepted: {}, completion: "response", stopReason: "end_turn" }));
    });
    const queued = h.delivery.enqueuePrompt("sent handoff text", undefined, "act-sent");
    const id = queued.items[0]!.id;
    await settle();
    assert.ok(h.delivery.queueProjectionNow().items.some((item) => item.id === id && item.state === "sent"),
      "the v2 handoff row reaches sent while the response is pending");
    assert.deepEqual(h.delivery.queuedPromptText(id), { found: true, text: "sent handoff text" });
    pending[0]!();
    await settle();
    assert.deepEqual(h.delivery.queuedPromptText(id), { found: false }, "settled row leaves the handoff");
  });

  it("settles only owner-carrying items when the queue is cleared", () => {
    const h = makeHarness();
    h.delivery.enqueuePrompt("owner", undefined, "act-1");
    h.delivery.enqueuePrompt("ownerless");
    h.delivery.clearQueued();
    assert.deepEqual(h.records.dropped, ["act-1"]);
  });

  for (const version of [1, 2] as const) {
    it(`pauses a non-empty queue on Stop and keeps every row (v${version})`, () => {
      const h = makeHarness({ version });
      h.delivery.enqueuePrompt("owner", undefined, "act-1");
      h.delivery.enqueuePrompt("draft-one");
      h.delivery.enqueuePrompt("draft-two");
      h.delivery.pauseQueueOnStop(h.owner);
      const projection = h.delivery.queueProjectionNow();
      assert.equal(projection.paused, true);
      assert.equal(projection.count, 3);
      assert.equal(projection.lastDelta, "paused");
      assert.deepEqual(h.records.settled, [], "no queued row is failed on Stop");
      assert.deepEqual(h.records.failures, []);
      assert.deepEqual(h.records.rows, []);
    });
  }

  it("does not pause an empty queue on Stop and is a no-op on unpaused resume", () => {
    const empty = makeHarness({ version: 2 });
    empty.delivery.pauseQueueOnStop(empty.owner);
    assert.equal(empty.delivery.queueProjectionNow().paused, undefined);
    assert.equal(empty.delivery.resumeQueue(), false);

    const h = makeHarness({ version: 1 });
    h.delivery.enqueuePrompt("one");
    assert.equal(h.delivery.resumeQueue(), false, "an unpaused queue is not resumable");
  });

  it("drains nothing while paused, keeps new enqueues at the back, and resumes on request", async () => {
    const h = makeHarness({ version: 2 });
    h.delivery.enqueuePrompt("first");
    h.delivery.pauseQueueOnStop(h.owner);
    h.delivery.enqueuePrompt("second");
    assert.equal(h.delivery.queueProjectionNow().count, 2);
    assert.equal(h.delivery.queueProjectionNow().paused, true);
    h.delivery.scheduleQueueDrain(h.owner);
    await settle();
    assert.deepEqual(h.records.delivered, [], "paused FIFO drains nothing");
    assert.equal(h.delivery.queueProjectionNow().count, 2);
    assert.equal(h.delivery.resumeQueue(), true);
    assert.equal(h.delivery.queueProjectionNow().paused, undefined);
    assert.equal(h.delivery.queueProjectionNow().lastDelta, "resumed");
    await settle();
    assert.deepEqual(h.records.delivered, ["first", "second"], "resume drains the FIFO in order");
  });

  it("ends the pause when removal or clear empties the FIFO", () => {
    const h = makeHarness({ version: 2 });
    const first = h.delivery.enqueuePrompt("one");
    h.delivery.pauseQueueOnStop(h.owner);
    assert.equal(h.delivery.removeQueued(first.items[0]!.id), true);
    assert.equal(h.delivery.queueProjectionNow().paused, undefined);
    assert.equal(h.delivery.queueProjectionNow().lastDelta, "removed");

    const cleared = makeHarness({ version: 1 });
    cleared.delivery.enqueuePrompt("one");
    cleared.delivery.pauseQueueOnStop(cleared.owner);
    cleared.delivery.clearQueued();
    assert.equal(cleared.delivery.queueProjectionNow().paused, undefined);
    assert.equal(cleared.delivery.queueProjectionNow().lastDelta, "cleared");
  });

  it("holds the drain without a live connection", async () => {
    const h = makeHarness({ connection: false });
    h.delivery.enqueuePrompt("held");
    h.delivery.scheduleQueueDrain(h.owner);
    await settle();
    assert.equal(states(h.records).some((row) => row.length === 0), false);
    assert.equal(h.delivery.queueProjectionNow().count, 1);
  });

  it("holds the drain while a v1 turn is running", async () => {
    const h = makeHarness({ version: 1, turn: "running" });
    h.delivery.enqueuePrompt("held");
    h.delivery.scheduleQueueDrain(h.owner);
    await settle();
    assert.equal(states(h.records).some((row) => row.length === 0), false);
    assert.equal(h.delivery.queueProjectionNow().count, 1);
  });

  it("holds the drain while a v2 turn is running and drains once idle", async () => {
    const running = makeHarness({ version: 2, turn: "running" });
    running.delivery.enqueuePrompt("held");
    running.delivery.scheduleQueueDrain(running.owner);
    await settle();
    assert.deepEqual(running.records.delivered, [], "no queued delivery while the v2 turn runs");
    assert.equal(running.delivery.queueProjectionNow().count, 1);

    const idle = makeHarness({ version: 2, turn: "idle" });
    idle.delivery.enqueuePrompt("goes");
    await settle();
    assert.deepEqual(idle.records.delivered, ["goes"], "the idle v2 queue drains");
    assert.equal(idle.delivery.queueProjectionNow().count, 0);
  });

  it("clears only waiting rows while a handoff row remains, and refuses a handoff remove", async () => {
    const h = makeHarness({ version: 2 });
    let finish!: () => void;
    h.owner.connection!.peer.prompt = () => new Promise((resolve) => {
      finish = () => resolve({ accepted: { messageId: "m1" }, completion: "state" });
    });
    h.delivery.enqueuePrompt("handoff", undefined, "act-handoff");
    await settle();
    const handoff = h.delivery.queueProjectionNow();
    assert.equal(handoff.items.length, 1);
    assert.ok(handoff.items[0]!.state !== undefined, "the delivery row is the handoff row");
    assert.equal(handoff.count, 0, "a handoff row alone is not a queued row");
    assert.equal(h.delivery.removeQueued(handoff.items[0]!.id), false, "a handoff row remove is refused");
    assert.ok(h.delivery.queueProjectionNow().items.some((item) => item.id === handoff.items[0]!.id),
      "the refused remove changed nothing");

    h.delivery.enqueuePrompt("q1");
    h.delivery.enqueuePrompt("q2");
    const before = h.delivery.queueProjectionNow();
    assert.equal(before.count, 2);
    assert.equal(before.items.length, 3, "handoff row first, then two waiting rows");
    h.delivery.clearQueued();
    const after = h.delivery.queueProjectionNow();
    assert.equal(after.count, 0);
    assert.equal(after.items.length, 1, "Clear removes only the queued rows");
    assert.equal(after.items[0]!.id, handoff.items[0]!.id);
    assert.equal(after.lastDelta, "cleared");
    finish();
    await settle();
  });

  it("holds the drain on a retained failed-open binding", async () => {
    const h = makeHarness({
      binding: { state: "failed-open", sessionId: "s1", reason: "error", intent: { kind: "reconnect-restore" } },
    });
    h.delivery.enqueuePrompt("held");
    h.delivery.scheduleQueueDrain(h.owner);
    await settle();
    assert.equal(states(h.records).some((row) => row.length === 0), false);
    assert.equal(h.delivery.queueProjectionNow().count, 1);
  });

  it("resolves settleInFlightDelivery with no settling attempt", async () => {
    const h = makeHarness();
    await h.delivery.settleInFlightDelivery();
  });
});


const compactQueued = (projections: QueuedPromptProjection[]): string[] =>
  projections.map((projection) =>
    [
      String(projection.count),
      projection.lastDelta ?? "-",
      projection.paused === true ? "paused" : "-",
      projection.items.map((item) =>
        `${item.preview}:${item.state ?? "-"}${item.cancelable === true ? ":c" : ""}`).join(","),
    ].join("|"));

const HELD_CANCEL_CAPABILITIES: PeerCapabilities = {
  loadSession: false,
  prompt: true,
  mcp: false,
  session: true,
  sessionList: false,
  sessionResume: false,
  sessionClose: true,
  auth: false,
  providers: false,
  nes: false,
  promptImage: false,
  promptAudio: false,
  promptEmbeddedContext: false,
  sessionDelete: false,
  sessionTitle: false,
  sessionFork: false,
  sessionOptions: false, authStatus: false, authLogout: false,
  additionalDirectories: false,
  mcpStdio: false,
  mcpHttp: false,
  heldPromptCancel: true,
};

describe("promptDelivery onQueuedChange order (characterisation)", () => {
  it("records enqueue and idle drain in order", async () => {
    const h = makeHarness({ version: 1 });
    h.delivery.enqueuePrompt("one");
    await settle();
    await settle();
    assert.deepEqual(compactQueued(h.records.queued), [
      "1|enqueued|-|one:-",
      "0|delivered|-|",
    ]);
    assert.deepEqual(h.records.delivered, ["one"]);
  });

  it("records enqueueNextPrompt and drain in order", async () => {
    const h = makeHarness({ version: 1 });
    h.delivery.enqueueNextPrompt("next-one");
    await settle();
    await settle();
    assert.deepEqual(compactQueued(h.records.queued), [
      "0|-|-|next-one:next",
      "0|-|-|",
    ]);
    assert.deepEqual(h.records.delivered, ["next-one"]);
  });

  it("records a v2 handoff delivering, sent, then cleared after the response", async () => {
    const h = makeHarness({ version: 2 });
    let resolvePrompt: ((result: PromptResult) => void) | undefined;
    h.owner.connection!.peer.prompt = () => new Promise<PromptResult>((resolve) => {
      resolvePrompt = resolve;
    });
    h.delivery.enqueuePrompt("handoff", undefined, "act-1");
    await until(() => resolvePrompt !== undefined, "the queued prompt request");
    assert.deepEqual(compactQueued(h.records.queued), [
      "1|enqueued|-|handoff:-",
      "0|delivered|-|",
      "0|delivered|-|handoff:delivering",
      "0|delivered|-|handoff:sent",
    ]);
    resolvePrompt!({ accepted: { messageId: "m1" }, completion: "state" });
    await settle();
    await settle();
    assert.deepEqual(compactQueued(h.records.queued), [
      "1|enqueued|-|handoff:-",
      "0|delivered|-|",
      "0|delivered|-|handoff:delivering",
      "0|delivered|-|handoff:sent",
      "0|delivered|-|",
    ]);
  });

  it("records a held-prompt cancel as a removed row with no settlement", async () => {
    const h = makeHarness({ version: 2, capabilities: HELD_CANCEL_CAPABILITIES });
    let rejectPrompt: ((error: unknown) => void) | undefined;
    h.owner.connection!.peer.prompt = () => new Promise<PromptResult>((_resolve, reject) => {
      rejectPrompt = reject;
    });
    const projection = h.delivery.enqueuePrompt("withdraw-me", undefined, "act-w");
    const id = projection.items[0]!.id;
    await until(() => rejectPrompt !== undefined, "the queued prompt request");
    assert.equal(h.delivery.removeQueued(id), true);
    rejectPrompt!(new RequestError(-32800, "cancelled"));
    await settle();
    await settle();
    assert.deepEqual(compactQueued(h.records.queued), [
      "1|enqueued|-|withdraw-me:-",
      "0|delivered|-|",
      "0|delivered|-|withdraw-me:delivering:c",
      "0|delivered|-|withdraw-me:sent:c",
      "0|removed|-|",
    ]);
    assert.deepEqual(h.records.dropped, ["act-w"]);
    assert.deepEqual(h.records.settled, []);
    assert.deepEqual(h.records.failures, []);
  });

  it("records Stop pause and resume without draining a running v1 turn", async () => {
    const h = makeHarness({ version: 1, turn: "running" });
    h.delivery.enqueuePrompt("a");
    h.delivery.enqueuePrompt("b");
    h.delivery.pauseQueueOnStop(h.owner);
    assert.equal(h.delivery.resumeQueue(), true);
    await settle();
    assert.deepEqual(compactQueued(h.records.queued), [
      "1|enqueued|-|a:-",
      "2|enqueued|-|a:-,b:-",
      "2|paused|paused|a:-,b:-",
      "2|resumed|-|a:-,b:-",
    ]);
  });

  it("records clearQueued in order", async () => {
    const h = makeHarness({ version: 1, turn: "running" });
    h.delivery.enqueuePrompt("a");
    h.delivery.enqueuePrompt("b");
    h.delivery.clearQueued();
    await settle();
    assert.deepEqual(compactQueued(h.records.queued), [
      "1|enqueued|-|a:-",
      "2|enqueued|-|a:-,b:-",
      "0|cleared|-|",
    ]);
  });

  type FailureCell = {
    name: string;
    version: 1 | 2;
    capabilities?: PeerCapabilities;
    run: (h: Harness) => Promise<void>;
    expected: string[];
    check?: (h: Harness) => void;
  };

  const rejectPrompt = (h: Harness, error: unknown): void => {
    h.owner.connection!.peer.prompt = () => Promise.reject(error);
  };

  const failureCells: FailureCell[] = [
    {
      name: "hold",
      version: 1,
      run: async (h) => {
        rejectPrompt(h, new Error("chat is not ready"));
        h.delivery.enqueuePrompt("hold-me");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|hold-me:-",
        "0|delivered|-|",
        "1|-|-|hold-me:-",
      ],
    },
    {
      name: "hold",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new Error("chat is not ready"));
        h.delivery.enqueuePrompt("hold-me");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|hold-me:-",
        "0|delivered|-|",
        "0|delivered|-|hold-me:delivering",
        "0|delivered|-|hold-me:sent",
        "0|delivered|-|",
        "1|-|-|hold-me:-",
      ],
    },
    {
      name: "hold while disposed",
      version: 1,
      run: async (h) => {
        h.owner.connection!.peer.prompt = () => {
          h.setDisposed(true);
          return Promise.reject(new Error("chat is not ready"));
        };
        h.delivery.enqueuePrompt("hold-disposed");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|hold-disposed:-",
        "0|delivered|-|",
      ],
    },
    {
      name: "hold while disposed",
      version: 2,
      run: async (h) => {
        h.owner.connection!.peer.prompt = () => {
          h.setDisposed(true);
          return Promise.reject(new Error("chat is not ready"));
        };
        h.delivery.enqueuePrompt("hold-disposed");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|hold-disposed:-",
        "0|delivered|-|",
        "0|delivered|-|hold-disposed:delivering",
        "0|delivered|-|hold-disposed:sent",
        "0|delivered|-|",
      ],
    },
    {
      name: "owner-carrying refused",
      version: 1,
      run: async (h) => {
        rejectPrompt(h, new RequestError(-32602, "agent refused"));
        h.delivery.enqueuePrompt("owned", undefined, "act-o");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|owned:-",
        "0|delivered|-|",
        "0|delivered|-|owned:delivering",
        "0|delivered|-|",
        "0|failed|-|",
      ],
      check: (h) => assert.deepEqual(h.records.settled, [{ actionId: "act-o", outcome: "failed" }]),
    },
    {
      name: "owner-carrying refused",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new RequestError(-32602, "agent refused"));
        h.delivery.enqueuePrompt("owned", undefined, "act-o");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|owned:-",
        "0|delivered|-|",
        "0|delivered|-|owned:delivering",
        "0|delivered|-|owned:sent",
        "0|delivered|-|",
        "0|failed|-|",
      ],
      check: (h) => assert.deepEqual(h.records.settled, [{ actionId: "act-o", outcome: "failed" }]),
    },
    {
      name: "owner-carrying cancelled",
      version: 1,
      run: async (h) => {
        rejectPrompt(h, new RequestError(-32800, "cancelled"));
        h.delivery.enqueuePrompt("owned-cancel", undefined, "act-oc");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|owned-cancel:-",
        "0|delivered|-|",
        "0|delivered|-|owned-cancel:delivering",
        "0|delivered|-|",
      ],
      check: (h) => {
        assert.deepEqual(h.records.delivered, ["owned-cancel"]);
        assert.deepEqual(h.records.settled, [{ actionId: "act-oc", outcome: "sent" }]);
      },
    },
    {
      name: "owner-carrying cancelled",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new RequestError(-32800, "cancelled"));
        h.delivery.enqueuePrompt("owned-cancel", undefined, "act-oc");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|owned-cancel:-",
        "0|delivered|-|",
        "0|delivered|-|owned-cancel:delivering",
        "0|delivered|-|owned-cancel:sent",
        "0|delivered|-|",
        "0|failed|-|",
      ],
      check: (h) => assert.deepEqual(h.records.settled, [{ actionId: "act-oc", outcome: "failed" }]),
    },
    {
      name: "ownerless cancelled",
      version: 1,
      run: async (h) => {
        rejectPrompt(h, new RequestError(-32800, "cancelled"));
        h.delivery.enqueuePrompt("ownerless-cancel");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|ownerless-cancel:-",
        "0|delivered|-|",
      ],
      check: (h) => assert.deepEqual(h.records.delivered, ["ownerless-cancel"]),
    },
    {
      name: "v2 restore",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new RequestError(-32800, "cancelled"));
        h.delivery.enqueuePrompt("ownerless-cancel");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|ownerless-cancel:-",
        "0|delivered|-|",
        "0|delivered|-|ownerless-cancel:delivering",
        "0|delivered|-|ownerless-cancel:sent",
        "0|delivered|-|",
      ],
      check: (h) => {
        assert.deepEqual(h.records.failures, ["ownerless-cancel"]);
        assert.equal(h.records.rows.length, 1, "one prompt.failed record");
      },
    },
    {
      name: "too-large",
      version: 1,
      run: async (h) => {
        rejectPrompt(h, new PromptTooLargeError(40 * 1024 * 1024));
        h.delivery.enqueuePrompt("too-big");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|too-big:-",
        "0|delivered|-|",
      ],
      check: (h) => {
        assert.deepEqual(h.records.failures, ["too-big"]);
        assert.equal(h.records.rows.length, 1, "one prompt.failed record");
      },
    },
    {
      name: "too-large",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new PromptTooLargeError(40 * 1024 * 1024));
        h.delivery.enqueuePrompt("too-big");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|too-big:-",
        "0|delivered|-|",
        "0|delivered|-|too-big:delivering",
        "0|delivered|-|too-big:sent",
        "0|delivered|-|",
      ],
      check: (h) => {
        assert.deepEqual(h.records.failures, ["too-big"]);
        assert.equal(h.records.rows.length, 1, "one prompt.failed record");
      },
    },
    {
      name: "fail-drop",
      version: 1,
      run: async (h) => {
        rejectPrompt(h, new Error("boom-plain"));
        h.delivery.enqueuePrompt("plain-fail");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|plain-fail:-",
        "0|delivered|-|",
      ],
      check: (h) => assert.equal(h.records.rows.length, 1, "one prompt.failed record"),
    },
    {
      name: "fail-drop",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new Error("boom-plain"));
        h.delivery.enqueuePrompt("plain-fail");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|plain-fail:-",
        "0|delivered|-|",
        "0|delivered|-|plain-fail:delivering",
        "0|delivered|-|plain-fail:sent",
        "0|delivered|-|",
      ],
      check: (h) => assert.equal(h.records.rows.length, 1, "one prompt.failed record"),
    },
    {
      name: "attachment fail-drop",
      version: 1,
      run: async (h) => {
        rejectPrompt(h, new AttachmentSendError([{ attachmentId: "a1", name: "x.png", reason: "not readable" }]));
        h.delivery.enqueuePrompt("att-fail");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|att-fail:-",
        "0|delivered|-|",
      ],
      check: (h) => assert.equal(h.records.rows.length, 1, "one prompt.failed record"),
    },
    {
      name: "attachment fail-drop",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new AttachmentSendError([{ attachmentId: "a1", name: "x.png", reason: "not readable" }]));
        h.delivery.enqueuePrompt("att-fail");
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|att-fail:-",
        "0|delivered|-|",
        "0|delivered|-|att-fail:delivering",
        "0|delivered|-|att-fail:sent",
        "0|delivered|-|",
      ],
      check: (h) => assert.equal(h.records.rows.length, 1, "one prompt.failed record"),
    },
  ];

  for (const cell of failureCells) {
    it(`settleQueuedFailure ${cell.name} (v${cell.version})`, async () => {
      const h = makeHarness({ version: cell.version, ...(cell.capabilities !== undefined ? { capabilities: cell.capabilities } : {}) });
      await cell.run(h);
      assert.deepEqual(compactQueued(h.records.queued), cell.expected);
      cell.check?.(h);
    });
  }

  it("settleQueuedFailure withdrawn (v2)", async () => {
    const h = makeHarness({ version: 2, capabilities: HELD_CANCEL_CAPABILITIES });
    let rejectPrompt: ((error: unknown) => void) | undefined;
    h.owner.connection!.peer.prompt = () => new Promise<PromptResult>((_resolve, reject) => {
      rejectPrompt = reject;
    });
    const projection = h.delivery.enqueuePrompt("withdraw-me", undefined, "act-w");
    await until(() => rejectPrompt !== undefined, "the queued prompt request");
    assert.equal(h.delivery.removeQueued(projection.items[0]!.id), true);
    rejectPrompt!(new RequestError(-32800, "cancelled"));
    await settle();
    await settle();
    assert.deepEqual(compactQueued(h.records.queued), [
      "1|enqueued|-|withdraw-me:-",
      "0|delivered|-|",
      "0|delivered|-|withdraw-me:delivering:c",
      "0|delivered|-|withdraw-me:sent:c",
      "0|removed|-|",
    ]);
    assert.deepEqual(h.records.dropped, ["act-w"]);
    assert.deepEqual(h.records.settled, []);
    assert.deepEqual(h.records.failures, []);
  });
});
