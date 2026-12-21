// 32-01: subagent transcript activity feeds the root turn's single inactivity
// budget through the REAL aggregate routing path. Deterministic: one shared
// fake clock + manual timer, never sleeps.
import assert from "node:assert/strict";
import {
  methods,
  type PromptRequest,
  type PromptResponse,
  type RequestPermissionRequest,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import { makeTreeFixture, waitFor, type TreeFixture } from "./support/sessionTreeHarness.js";
import { createMockAgent } from "./mocks/agent.js";
import { manualPorts, settleTick, type ManualTimer } from "./support/manualTimer.js";
import {
  createTurnWatchdog,
  DEFAULT_INACTIVITY_WARNING_SECONDS,
  type InactivityPolicy,
  type ProgressSignal,
  type TurnHealth,
  type TurnWatchdog,
  type WatchdogIdentity,
  type WatchdogTurnState,
} from "../src/host/turnWatchdog.js";

const THRESHOLD_MS = DEFAULT_INACTIVITY_WARNING_SECONDS * 1000;

type ProgressRecord = { identity: WatchdogIdentity; signal: ProgressSignal };

/** Forward every member explicitly — the fixture exercises the real watchdog. */
function watchProxy(wd: TurnWatchdog, onProgress?: (record: ProgressRecord) => void): TurnWatchdog {
  return {
    configure: (policy: InactivityPolicy) => wd.configure(policy),
    turnState: (identity: WatchdogIdentity, turn: WatchdogTurnState) => wd.turnState(identity, turn),
    progress: (identity: WatchdogIdentity, signal: ProgressSignal) => {
      onProgress?.({ identity, signal });
      return wd.progress(identity, signal);
    },
    descendantWait: (scope: { generation: number }, waiting: boolean) => wd.descendantWait(scope, waiting),
    settle: () => wd.settle(),
    retire: () => wd.retire(),
    health: () => wd.health(),
    dispose: () => wd.dispose(),
  };
}

type SubagentWatchdogFixture = {
  f: TreeFixture;
  ports: ManualTimer;
  health: TurnHealth[];
  /** Every signal the aggregate forwarded to the real watchdog. */
  signals: ProgressRecord[];
};

type FixtureOptions = {
  /** Prompt handler override — a deferred one lets a test settle the turn. */
  prompt?: (params: PromptRequest) => Promise<PromptResponse> | PromptResponse;
  /** Policy/port hook run once, before the turn starts. */
  configure?: (watchdog: TurnWatchdog) => void;
};

function makeSubagentWatchdogFixture(options: FixtureOptions = {}): SubagentWatchdogFixture {
  const ports = manualPorts();
  const health: TurnHealth[] = [];
  const signals: ProgressRecord[] = [];
  const f = makeTreeFixture(
    createMockAgent({ prompt: options.prompt ?? ((): Promise<PromptResponse> => new Promise(() => {})) }),
    "watchdog-subagent",
    {
      createWatchdog: ({ onHealthChange }: { onHealthChange(h: TurnHealth): void }) => {
        const watchdog = createTurnWatchdog(ports, onHealthChange);
        options.configure?.(watchdog);
        return watchProxy(watchdog, (record) => signals.push(record));
      },
      onTurnHealth: (h: TurnHealth) => health.push(h),
    },
  );
  return { f, ports, health, signals };
}

const stalledCount = (health: TurnHealth[]): number =>
  health.filter((h) => h.state === "possibly-stalled").length;

const chunk = (text: string, messageId = "m1"): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } }) as SessionUpdate;

/** Dragnet frames (tool/plan/usage/unknown) are not all in the SDK union. */
const frame = (update: Record<string, unknown>): SessionUpdate => update as unknown as SessionUpdate;

const itemsOf = (f: TreeFixture, sessionId: string) =>
  f.chat.childNodes().find((c) => c.childSessionId === sessionId)?.snapshot().items ?? [];

const rootItemsOf = (f: TreeFixture) => f.chat.snapshot().items;

const nodeOf = (f: TreeFixture, sessionId: string) => {
  const node = f.chat.childNodes().find((c) => c.childSessionId === sessionId);
  assert.ok(node !== undefined, `child node ${sessionId} exists`);
  return node;
};

/** Several event-loop turns — every in-flight ACP frame reaches the aggregate. */
async function flushFrames(): Promise<void> {
  await settleTick();
  await settleTick();
  await settleTick();
}

/** Start a hanging root turn and wait until the aggregate is in `running`. */
async function startRunning(f: TreeFixture): Promise<void> {
  await f.chat.start();
  const sent = f.chat.prompt("root work");
  void sent.catch(() => {});
  await flushFrames();
}

/** Announce one child and wait for its node to be routable. */
async function announceChild(f: TreeFixture): Promise<void> {
  f.mock.announceSubagent("s1", "child-1");
  await waitFor(() => f.chat.childNodes().length === 1, "child node creation");
}

/** Announce a child (or a grandchild under an announced session). */
async function announce(f: TreeFixture, enclosing: string, childSessionId: string, expected: number): Promise<void> {
  f.mock.announceSubagent(enclosing, childSessionId);
  await waitFor(() => f.chat.childNodes().length === expected, `announcement ${childSessionId}`);
}

/** Send a child frame and wait until it landed in the child timeline/state. */
async function sendChildFrame(f: TreeFixture, update: SessionUpdate, marker: string): Promise<void> {
  f.mock.sendChildUpdate("child-1", update);
  await waitFor(
    () => f.chat.childNodes()[0]!.snapshot().items.some((i) => "text" in i && i.text === marker),
    `child frame ${marker}`,
  );
}

/** Send a child frame and wait until its acceptance is observable. */
async function sendAccepted(
  f: TreeFixture,
  sessionId: string,
  update: SessionUpdate,
  when: () => boolean,
  what: string,
): Promise<void> {
  f.mock.sendChildUpdate(sessionId, update);
  await waitFor(when, what);
}

describe("watchdog: subagent activity (32-01)", () => {
  it("an accepted child transcript frame resets the root turn's budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);

      ports.advance(250_000);
      await sendChildFrame(f, chunk("child progress"), "child progress");
      assert.equal(f.chat.turnHealth().state, "healthy", "child progress must not itself warn");

      // Just under the threshold since the CHILD chunk — not the turn start.
      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "no warning before the threshold after child progress");
      assert.equal(f.chat.turnHealth().state, "healthy");

      // ... then the budget genuinely runs out with every descendant silent.
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1, "silence after the last chunk warns exactly once");
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");

      // Fresh child activity clears the warning again.
      await sendChildFrame(f, chunk("more child progress", "m2"), "more child progress");
      assert.equal(f.chat.turnHealth().state, "healthy");
    } finally {
      await f.dispose();
    }
  });
});

describe("watchdog: child frame kinds (32-02, C-1)", () => {
  it("accepted child tool_call and tool_call_update frames reset the budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);

      ports.advance(250_000);
      f.mock.sendChildUpdate("child-1", frame({
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "run tests",
        kind: "execute",
        status: "running",
      }));
      await waitFor(() => itemsOf(f, "child-1").some((i) => i.type === "tool" && i.toolCallId === "t1"), "child tool row");

      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "a child tool_call buys a fresh budget");
      assert.equal(f.chat.turnHealth().state, "healthy");

      ports.advance(1_000);
      assert.equal(stalledCount(health), 1, "silence after the tool frame warns");

      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" }));
      await waitFor(() => itemsOf(f, "child-1").some((i) => i.type === "tool" && i.status === "done"), "child tool completion");
      assert.equal(f.chat.turnHealth().state, "healthy", "a changed tool status clears the warning");
    } finally {
      await f.dispose();
    }
  });

  it("an accepted child plan frame resets the budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);

      ports.advance(250_000);
      f.mock.sendChildUpdate("child-1", frame({
        sessionUpdate: "plan",
        entries: [{ content: "step one", status: "in_progress", priority: "high" }],
      }));
      await waitFor(() => itemsOf(f, "child-1").some((i) => i.type === "plan"), "child plan row");

      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "a child plan frame buys a fresh budget");
      assert.equal(f.chat.turnHealth().state, "healthy");

      ports.advance(1_000);
      assert.equal(stalledCount(health), 1, "silence after the plan frame warns");
    } finally {
      await f.dispose();
    }
  });

  it("a child usage_update whose used value changes resets the budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);
      const node = nodeOf(f, "child-1");

      ports.advance(250_000);
      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "usage_update", used: 10, size: 100 }));
      await waitFor(() => node.usageRecord().reported, "child usage record");

      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "a child usage_update buys a fresh budget");
      assert.equal(f.chat.turnHealth().state, "healthy");

      ports.advance(1_000);
      assert.equal(stalledCount(health), 1, "silence after the usage frame warns");

      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "usage_update", used: 11, size: 100 }));
      await waitFor(() => {
        const record = node.usageRecord();
        return record.reported && record.usage.used === 11;
      }, "changed child usage");
      assert.equal(f.chat.turnHealth().state, "healthy", "a changed usage value clears the warning");
    } finally {
      await f.dispose();
    }
  });

  it("duplicate identical child tool/usage frames do not reset the budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);
      const node = nodeOf(f, "child-1");
      const rev = () => node.snapshot().rev;

      // Establish the tool row and its dedup value, plus the usage baseline.
      f.mock.sendChildUpdate("child-1", frame({
        sessionUpdate: "tool_call",
        toolCallId: "t2",
        title: "build",
        kind: "execute",
        status: "running",
      }));
      await waitFor(() => itemsOf(f, "child-1").some((i) => i.type === "tool" && i.toolCallId === "t2"), "child tool row");
      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed", rawOutput: "ok" }));
      await waitFor(() => itemsOf(f, "child-1").some((i) => i.type === "tool" && i.status === "done"), "child tool completion");
      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "usage_update", used: 10, size: 100 }));
      await waitFor(() => node.usageRecord().reported, "child usage record");

      ports.advance(250_000);

      // Identical repeats are ACCEPTED by the child reducer but are no-ops for
      // the watchdog's value-aware tool/usage memory.
      const beforeTool = rev();
      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed", rawOutput: "ok" }));
      await waitFor(() => rev() > beforeTool, "duplicate tool frame accepted");
      const beforeUsage = rev();
      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "usage_update", used: 10, size: 100 }));
      await waitFor(() => rev() > beforeUsage, "duplicate usage frame accepted");
      assert.equal(f.chat.turnHealth().state, "healthy", "duplicates do not warn by themselves");

      ports.advance(THRESHOLD_MS - 250_000);
      assert.equal(stalledCount(health), 1, "identical child tool/usage frames must not buy a fresh budget");
    } finally {
      await f.dispose();
    }
  });

  it("rejected and unclassified child frames never reset the budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);

      ports.advance(250_000);
      // Rejected by the child reducer (no toolCallId).
      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "tool_call", title: "no id" }));
      // Rejected by the child reducer (update for an id it never created).
      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "tool_call_update", toolCallId: "never-created", status: "completed" }));
      // Rejected by the protocol layer before the aggregate ever sees it.
      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "mysterious_update" }));
      // ACCEPTED by the child reducer, but not a progress kind.
      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "session_info_update", title: "Child title" }));
      await waitFor(() => nodeOf(f, "child-1").snapshot().ownTitle === "Child title", "unclassified child frame");

      // The wire parser normalizes a malformed plan's `entries` to [], so the
      // reducer's non-array rejection is unit-covered (timeline/planItem).

      ports.advance(THRESHOLD_MS - 250_000);
      assert.equal(stalledCount(health), 1, "rejected and unclassified frames must not buy a fresh budget");
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");

      // Ordering sentinel: the connection delivers in order, so this accepted
      // frame proves the probes above were already routed.
      f.mock.sendChildUpdate("child-1", chunk("after probes", "probe-sentinel"));
      await waitFor(
        () => itemsOf(f, "child-1").some((i) => "text" in i && i.text === "after probes"),
        "post-probe sentinel",
      );
      assert.equal(f.chat.turnHealth().state, "healthy", "a later accepted frame still resets");
    } finally {
      await f.dispose();
    }
  });
});

describe("watchdog: child scope, nesting and inertness (32-02, C-4/C-6/C-7)", () => {
  it("identical child-local message and tool ids in two children each reset the budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announce(f, "s1", "child-1", 1);
      await announce(f, "s1", "child-2", 2);

      // Both children mint the same wire-local message id.
      f.mock.sendChildUpdate("child-1", chunk("sibling a", "m1"));
      await waitFor(() => itemsOf(f, "child-1").some((i) => "text" in i && i.text === "sibling a"), "child A chunk");
      f.mock.sendChildUpdate("child-2", chunk("sibling b", "m1"));
      await waitFor(() => itemsOf(f, "child-2").some((i) => "text" in i && i.text === "sibling b"), "child B chunk");

      ports.advance(250_000);
      // Both children mint the same wire-local tool id; the second identical
      // VALUE must still reset because the key is child-scoped.
      for (const sessionId of ["child-1", "child-2"]) {
        f.mock.sendChildUpdate(sessionId, frame({ sessionUpdate: "tool_call", toolCallId: "t1", title: "work", status: "running" }));
        await waitFor(() => itemsOf(f, sessionId).some((i) => i.type === "tool" && i.toolCallId === "t1"), `${sessionId} tool row`);
      }

      ports.advance(100_000);
      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" }));
      await waitFor(() => itemsOf(f, "child-1").some((i) => i.type === "tool" && i.status === "done"), "child A tool completion");
      assert.equal(f.chat.turnHealth().state, "healthy", "child A resets");

      ports.advance(100_000);
      f.mock.sendChildUpdate("child-2", frame({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" }));
      await waitFor(() => itemsOf(f, "child-2").some((i) => i.type === "tool" && i.status === "done"), "child B tool completion");
      assert.equal(f.chat.turnHealth().state, "healthy", "child B's identical id/value resets under its own key");

      // If the keys collapsed across children, the last reset would be child
      // A's at t=350 s and this window would already be stalled.
      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "child B's frame bought a fresh budget");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1);
    } finally {
      await f.dispose();
    }
  });

  it("a grandchild chunk resets the budget through the announced-session router", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announce(f, "s1", "child-1", 1);
      await announce(f, "child-1", "grandchild-1", 2);

      ports.advance(250_000);
      f.mock.sendChildUpdate("grandchild-1", chunk("deep work", "deep-1"));
      await waitFor(
        () => itemsOf(f, "grandchild-1").some((i) => "text" in i && i.text === "deep work"),
        "grandchild chunk",
      );
      assert.equal(f.chat.turnHealth().state, "healthy");

      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "a grandchild frame buys a fresh budget");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1);
    } finally {
      await f.dispose();
    }
  });

  it("an unannounced session's chunk resets nothing", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);

      ports.advance(250_000);
      f.mock.sendChildUpdate("ghost-session", chunk("unattached traffic", "ghost-1"));
      await waitFor(
        () => (f.chat.treeDiagnostics()["unannounced-traffic"]?.count ?? 0) >= 1,
        "unannounced-traffic diagnostic",
      );

      ports.advance(THRESHOLD_MS - 250_000);
      assert.equal(stalledCount(health), 1, "unannounced traffic is never root progress");
    } finally {
      await f.dispose();
    }
  });

  it("child frames after the turn settles publish no health and schedule no timer", async () => {
    let settlePrompt: ((response: PromptResponse) => void) | undefined;
    const { f, ports, health } = makeSubagentWatchdogFixture({
      prompt: () => new Promise<PromptResponse>((resolve) => { settlePrompt = resolve; }),
    });
    try {
      await startRunning(f);
      await announceChild(f);
      assert.ok(settlePrompt !== undefined, "prompt handler is pending");

      ports.advance(THRESHOLD_MS);
      assert.equal(stalledCount(health), 1);

      settlePrompt({ stopReason: "end_turn" });
      await waitFor(() => f.chat.state().turn.phase === "idle", "turn idle");
      const healthLen = health.length;
      assert.deepEqual(ports.scheduled, [], "settlement cancels the timer");

      f.mock.sendChildUpdate("child-1", chunk("post-settle", "late-1"));
      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "tool_call", toolCallId: "late-tool", title: "late" }));
      f.mock.sendChildUpdate("child-1", frame({ sessionUpdate: "usage_update", used: 5, size: 100 }));
      await waitFor(
        () => itemsOf(f, "child-1").some((i) => "text" in i && i.text === "post-settle"),
        "post-settle child frame",
      );
      await flushFrames();

      assert.equal(health.length, healthLen, "no health publication after settlement");
      assert.equal(stalledCount(health), 1, "no new stall after settlement");
      assert.deepEqual(ports.scheduled, [], "no child-driven timer after settlement");
      assert.equal(f.chat.turnHealth().state, "healthy");
    } finally {
      await f.dispose();
    }
  });

  it("child traffic after the chat closes never publishes health", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);

      ports.advance(THRESHOLD_MS);
      assert.equal(stalledCount(health), 1);

      await f.chat.close();
      const healthLen = health.length;
      // Best effort on a closed transport: whatever reaches the aggregate
      // (or fails to) must not republish health.
      const connection = f.mock.connection;
      if (connection !== null) {
        await connection.client
          .notify(methods.client.session.update, { sessionId: "child-1", update: chunk("after close", "closed-1") })
          .catch(() => {});
      }
      await flushFrames();

      assert.equal(health.length, healthLen, "no health publication after close");
      assert.equal(stalledCount(health), 1, "no new stall after close");
      assert.deepEqual(ports.scheduled, [], "no timer after close");
      assert.equal(f.chat.turnHealth().state, "healthy");
    } finally {
      await f.dispose();
    }
  });

  it("a disabled inactivity policy observes no child progress", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture({
      configure: (watchdog) => watchdog.configure({ state: "disabled" }),
    });
    try {
      await startRunning(f);
      await announceChild(f);

      ports.advance(THRESHOLD_MS * 10);
      f.mock.sendChildUpdate("child-1", chunk("disabled progress", "disabled-1"));
      await waitFor(
        () => itemsOf(f, "child-1").some((i) => "text" in i && i.text === "disabled progress"),
        "disabled-policy child frame",
      );
      ports.advance(THRESHOLD_MS * 10);

      assert.equal(stalledCount(health), 0, "a disabled policy never warns");
      assert.equal(health.length, 0, "a disabled policy publishes nothing");
      assert.deepEqual(ports.scheduled, [], "a disabled policy schedules no timer");
      assert.equal(f.chat.turnHealth().state, "healthy");
    } finally {
      await f.dispose();
    }
  });
});

describe("watchdog: accepted announcements (32-03, C-2)", () => {
  it("an accepted child creation resets the root turn's budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      ports.advance(250_000);
      f.mock.announceSubagent("s1", "child-1", { title: "Alpha", state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announcement");
      assert.equal(f.chat.turnHealth().state, "healthy", "an accepted announcement is progress");

      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "the announcement bought a fresh budget");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1, "silence after the announcement warns");
    } finally {
      await f.dispose();
    }
  });

  it("a repeated identical announcement does not reset; a changed title or state view does", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      f.mock.announceSubagent("s1", "child-1", { title: "Alpha", state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announcement");

      // Identical replay: the stall lands on the ORIGINAL deadline.
      ports.advance(250_000);
      f.mock.announceSubagent("s1", "child-1", { title: "Alpha", state: { state: "running" } });
      await flushFrames();
      ports.advance(50_000);
      assert.equal(stalledCount(health), 1, "an identical replay buys no fresh budget");
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");

      // A changed title IS progress.
      f.mock.announceSubagent("s1", "child-1", { title: "Beta" });
      await waitFor(() => nodeOf(f, "child-1").displayTitle() === "Beta", "changed association title");
      assert.equal(f.chat.turnHealth().state, "healthy", "a changed title resets the budget");
      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 1, "no warning before the new deadline");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 2);

      // A changed state view IS progress too.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "requires_action" } });
      await waitFor(
        () => nodeOf(f, "child-1").lastWorkState()?.kind === "requires_action",
        "changed state view",
      );
      assert.equal(f.chat.turnHealth().state, "healthy", "a changed state view resets the budget");
      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 2, "no warning before the new deadline");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 3);
    } finally {
      await f.dispose();
    }
  });

  it("a reordered capabilities record is not new progress", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      f.mock.announceSubagent("s1", "child-1", { capabilities: { streaming: true, tools: true } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announcement");

      ports.advance(250_000);
      // Same record, capability keys delivered in another order.
      f.mock.announceSubagent("s1", "child-1", { capabilities: { tools: true, streaming: true } });
      await flushFrames();

      ports.advance(50_000);
      assert.equal(stalledCount(health), 1, "reordered capability keys buy no fresh budget");
      assert.equal(f.chat.turnHealth().state, "possibly-stalled", "the stall lands on the original deadline");
    } finally {
      await f.dispose();
    }
  });

  it("a rejected association never resets the budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      ports.advance(250_000);
      // The root session announced as its own child → self-parent rejection.
      f.mock.announceSubagent("s1", "s1");
      await waitFor(
        () => (f.chat.treeDiagnostics()["malformed-association"]?.count ?? 0) >= 1,
        "rejection diagnostic",
      );
      assert.equal(f.chat.childNodes().length, 0);
      assert.equal(stalledCount(health), 0);

      ports.advance(50_000);
      assert.equal(stalledCount(health), 1, "a rejected association buys no fresh budget");
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");
    } finally {
      await f.dispose();
    }
  });
});
describe("watchdog: root directed messages (32-04, C-3/C-4)", () => {
  it("a root directed-message upsert resets the running root turn's budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      ports.advance(250_000);
      f.mock.emitSessionMessage("s1", {
        messageId: "root-dm-1",
        senderSessionId: "ghost-peer",
        recipientSessionId: "s1",
        content: [{ type: "text", text: "peer update" }],
      });
      await waitFor(
        () => rootItemsOf(f).some((i) => i.type === "sessionMessage" && i.content === "peer update"),
        "root directed upsert",
      );

      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "a root directed upsert buys a fresh budget");
      assert.equal(f.chat.turnHealth().state, "healthy");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1, "silence after the directed upsert warns");
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");
    } finally {
      await f.dispose();
    }
  });

  it("a root directed-message chunk resets the running root turn's budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      ports.advance(250_000);
      f.mock.emitSessionMessageChunk("s1", "root-dm-2", { type: "text", text: "streamed update" });
      await waitFor(
        () => rootItemsOf(f).some((i) => i.type === "sessionMessage" && i.content === "streamed update"),
        "root directed chunk",
      );

      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "a root directed chunk buys a fresh budget");
      assert.equal(f.chat.turnHealth().state, "healthy");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1, "silence after the directed chunk warns");
    } finally {
      await f.dispose();
    }
  });

  it("an identical repeated root directed upsert buys no fresh budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      const message = {
        messageId: "root-dm-repeat",
        senderSessionId: "ghost-peer",
        recipientSessionId: "s1",
        content: [{ type: "text", text: "peer update" }],
      };
      f.mock.emitSessionMessage("s1", message);
      await waitFor(
        () => rootItemsOf(f).some((i) => i.type === "sessionMessage" && i.content === "peer update"),
        "root directed upsert",
      );

      ports.advance(200_000);
      // Byte-identical re-delivery: no field changes, so no fresh budget.
      f.mock.emitSessionMessage("s1", { ...message, content: [{ type: "text", text: "peer update" }] });
      await flushFrames();

      ports.advance(THRESHOLD_MS - 200_000);
      assert.equal(stalledCount(health), 1, "an identical upsert buys no fresh budget");
      assert.equal(f.chat.turnHealth().state, "possibly-stalled", "the stall lands on the original deadline");
    } finally {
      await f.dispose();
    }
  });

  it("a directed id equal to a live agent chunk id stays in its own key namespace", async () => {
    const { f, ports, health, signals } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      f.mock.emitSessionUpdate("s1", chunk("agent text", "shared-id"));
      await waitFor(
        () => rootItemsOf(f).some((i) => i.type === "agent" && i.text === "agent text"),
        "root agent chunk",
      );
      ports.advance(250_000);
      f.mock.emitSessionMessageChunk("s1", "shared-id", { type: "text", text: "directed payload" });
      await waitFor(
        () => rootItemsOf(f).some((i) => i.type === "sessionMessage" && i.content === "directed payload"),
        "root directed chunk",
      );

      const keys = () => signals.filter((s) => s.signal.kind === "message").map((s) => s.signal.key);
      assert.ok(keys().includes("shared-id"), "the agent chunk keeps its unprefixed key");
      assert.ok(keys().includes("dm:shared-id"), "the directed message uses the dm: namespace");

      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "the directed message bought a fresh budget");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1);

      // A plan frame closes the agent text run; the next same-id chunk opens a
      // NEW run and must still report progress under its unprefixed key.
      f.mock.emitSessionUpdate("s1", frame({
        sessionUpdate: "plan",
        entries: [{ content: "next step", status: "in_progress", priority: "high" }],
      }));
      await waitFor(() => rootItemsOf(f).some((i) => i.type === "plan"), "root plan row");
      assert.equal(f.chat.turnHealth().state, "healthy");

      ports.advance(1_000);
      f.mock.emitSessionUpdate("s1", chunk(" fresh run", "shared-id"));
      await waitFor(
        () => rootItemsOf(f).some((i) => i.type === "agent" && i.text === " fresh run"),
        "fresh same-id agent run",
      );
      assert.equal(f.chat.turnHealth().state, "healthy", "a same-id agent chunk still resets");
      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 1, "the same-id agent chunk bought a fresh budget");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 2);
    } finally {
      await f.dispose();
    }
  });
});

describe("watchdog: child directed messages (32-04, C-3/C-4)", () => {
  it("child directed-message upserts and chunks each reset the shared budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);

      ports.advance(250_000);
      f.mock.emitSessionMessage("child-1", {
        messageId: "child-dm-1",
        senderSessionId: "s1",
        recipientSessionId: "child-1",
        content: [{ type: "text", text: "parent note" }],
      });
      await waitFor(
        () => itemsOf(f, "child-1").some((i) => i.type === "sessionMessage" && i.content === "parent note"),
        "child directed upsert",
      );
      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "a child directed upsert buys a fresh budget");
      assert.equal(f.chat.turnHealth().state, "healthy");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1, "silence after the child directed upsert warns");

      f.mock.emitSessionMessageChunk("child-1", "child-dm-2", { type: "text", text: "streamed note" });
      await waitFor(
        () => itemsOf(f, "child-1").some((i) => i.type === "sessionMessage" && i.content === "streamed note"),
        "child directed chunk",
      );
      assert.equal(f.chat.turnHealth().state, "healthy", "a child directed chunk clears the warning");
      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 1, "the chunk bought a fresh budget");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 2);
    } finally {
      await f.dispose();
    }
  });

  it("the same directed id in two children both count under child-prefixed keys", async () => {
    const { f, ports, health, signals } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announce(f, "s1", "child-1", 1);
      await announce(f, "s1", "child-2", 2);

      ports.advance(250_000);
      f.mock.emitSessionMessageChunk("child-1", "dm-shared", { type: "text", text: "for one" });
      await waitFor(
        () => itemsOf(f, "child-1").some((i) => i.type === "sessionMessage" && i.content === "for one"),
        "child A directed chunk",
      );
      ports.advance(250_000);
      f.mock.emitSessionMessageChunk("child-2", "dm-shared", { type: "text", text: "for two" });
      await waitFor(
        () => itemsOf(f, "child-2").some((i) => i.type === "sessionMessage" && i.content === "for two"),
        "child B directed chunk",
      );

      const keys = signals.filter((s) => s.signal.kind === "message").map((s) => s.signal.key);
      const childAId = nodeOf(f, "child-1").childId;
      const childBId = nodeOf(f, "child-2").childId;
      assert.ok(keys.includes(`${childAId}:dm:dm-shared`), "child A's directed key is child-prefixed");
      assert.ok(keys.includes(`${childBId}:dm:dm-shared`), "child B's identical id keeps its own key");

      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "child B's identical id bought a fresh budget");
      assert.equal(f.chat.turnHealth().state, "healthy");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1);
    } finally {
      await f.dispose();
    }
  });

  it("a directed message for an unannounced enclosing session resets nothing", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);

      ports.advance(250_000);
      f.mock.emitSessionMessage("ghost-session", {
        messageId: "ghost-dm-1",
        senderSessionId: "s1",
        recipientSessionId: "ghost-session",
        content: [{ type: "text", text: "unattached note" }],
      });
      await waitFor(
        () => (f.chat.treeDiagnostics()["unannounced-traffic"]?.count ?? 0) >= 1,
        "unannounced directed-message diagnostic",
      );

      ports.advance(THRESHOLD_MS - 250_000);
      assert.equal(stalledCount(health), 1, "an unresolved enclosing is never progress");
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");
    } finally {
      await f.dispose();
    }
  });
});

describe("watchdog: descendant user waits (32-05, C-5/C-6/C-7)", () => {
  const childPermission = (sessionId: string, toolCallId: string): RequestPermissionRequest => ({
    sessionId,
    toolCall: { toolCallId, title: `Run ${toolCallId}` },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" as const },
      { optionId: "deny", name: "Deny", kind: "reject_once" as const },
    ],
  });

  const childCard = (f: TreeFixture) => {
    const card = f.chat.pendingInteractions()[0];
    assert.ok(card !== undefined, "the child card is registered");
    assert.ok(card.child !== undefined, "the card is descendant-scoped");
    return card;
  };

  it("a pending child permission clears an existing warning and never accrues", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);
      ports.advance(THRESHOLD_MS);
      assert.equal(stalledCount(health), 1, "the root turn warned");

      void f.mock.requestPermission(childPermission("child-1", "t1"));
      await waitFor(() => f.chat.pendingInteractions().length === 1, "child card registered");
      assert.equal(f.chat.turnHealth().state, "healthy", "a descendant user wait clears the warning");

      ports.advance(10 * 60_000);
      assert.equal(stalledCount(health), 1, "waiting on the user publishes no warning");
      assert.equal(f.chat.turnHealth().state, "healthy");
    } finally {
      await f.dispose();
    }
  });

  it("answering the child card resumes the remaining budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);
      ports.advance(200_000);

      void f.mock.requestPermission(childPermission("child-1", "t2"));
      await waitFor(() => f.chat.pendingInteractions().length === 1, "child card registered");
      ports.advance(10 * 60_000);
      assert.equal(stalledCount(health), 0, "the descendant wait is excluded time");

      const card = childCard(f);
      assert.equal(
        f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }),
        true,
      );
      await waitFor(() => f.chat.pendingInteractions().length === 0, "child card answered");

      ports.advance(THRESHOLD_MS - 200_000 - 1_000);
      assert.equal(stalledCount(health), 0, "only the remaining 100s are eligible");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1);
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");
    } finally {
      await f.dispose();
    }
  });

  it("the child card leaves the root turn running and is the only pending interaction", async () => {
    const { f, ports } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);

      void f.mock.requestPermission(childPermission("child-1", "t3"));
      await waitFor(() => f.chat.pendingInteractions().length === 1, "child card registered");
      ports.advance(10 * 60_000);

      assert.equal(f.chat.state().turn.phase, "running", "a descendant request never transitions the root turn");
      const pending = f.chat.pendingInteractions();
      assert.equal(pending.length, 1, "exactly the child card is pending");
      assert.equal(pending[0]!.child?.childSessionId, "child-1");
    } finally {
      await f.dispose();
    }
  });

  it("a nested grandchild permission pauses the clock and answering resumes it", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);
      await announce(f, "child-1", "grandchild-1", 2);
      ports.advance(200_000);

      void f.mock.requestPermission(childPermission("grandchild-1", "g1"));
      await waitFor(() => f.chat.pendingInteractions().length === 1, "grandchild card registered");
      ports.advance(10 * 60_000);
      assert.equal(stalledCount(health), 0, "a nested descendant wait is excluded time");

      const card = childCard(f);
      assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "deny" } }), true);
      await waitFor(() => f.chat.pendingInteractions().length === 0, "grandchild card answered");

      ports.advance(THRESHOLD_MS - 200_000 - 1_000);
      assert.equal(stalledCount(health), 0);
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1);
    } finally {
      await f.dispose();
    }
  });

  it("a child card pending across settlement keeps the next turn paused", async () => {
    let settlePrompt: ((response: PromptResponse) => void) | undefined;
    const { f, ports, health } = makeSubagentWatchdogFixture({
      prompt: () => new Promise<PromptResponse>((resolve) => { settlePrompt = resolve; }),
    });
    try {
      await startRunning(f);
      await announceChild(f);
      void f.mock.requestPermission(childPermission("child-1", "t4"));
      await waitFor(() => f.chat.pendingInteractions().length === 1, "child card registered");

      settlePrompt!({ stopReason: "end_turn" });
      await waitFor(() => f.chat.state().turn.phase === "idle", "root turn settled");

      const next = f.chat.prompt("second turn");
      void next.catch(() => {});
      await flushFrames();
      ports.advance(10 * 60_000);
      assert.equal(stalledCount(health), 0, "the next turn starts paused while the child still waits");

      const card = childCard(f);
      assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
      await waitFor(() => f.chat.pendingInteractions().length === 0, "child card answered");
      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "the remainder starts when the card is answered");
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1);
    } finally {
      await f.dispose();
    }
  });

  it("a child elicitation card pauses the clock as well", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);
      ports.advance(200_000);

      void f.mock.elicitationCreate({
        sessionId: "child-1",
        mode: "form",
        message: "Pick one",
        requestedSchema: { type: "object", properties: {} },
      } as never);
      await waitFor(() => f.chat.pendingInteractions().length === 1, "child elicitation registered");
      ports.advance(10 * 60_000);
      assert.equal(stalledCount(health), 0, "an elicitation is an excluded descendant wait");

      const card = childCard(f);
      assert.equal(f.chat.resolveInteraction(card.interactionId, { action: "accept" }), true);
      await waitFor(() => f.chat.pendingInteractions().length === 0, "elicitation answered");
      ports.advance(THRESHOLD_MS - 200_000 - 1_000);
      assert.equal(stalledCount(health), 0);
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1);
    } finally {
      await f.dispose();
    }
  });
});
