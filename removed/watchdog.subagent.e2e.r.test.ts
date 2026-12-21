// Extracted from ./watchdog.subagent.e2e.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 32-01: subagent transcript activity feeds the root turn's single inactivity
// budget through the REAL aggregate routing path. Deterministic: one shared
// fake clock + manual timer, never sleeps.
import assert from "node:assert/strict";
import { type PromptRequest, type PromptResponse, type SessionUpdate } from "@agentclientprotocol/sdk/unstable";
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

/** Dragnet frames (tool/plan/usage/unknown) are not all in the SDK union. */
const frame = (update: Record<string, unknown>): SessionUpdate => update as unknown as SessionUpdate;

const itemsOf = (f: TreeFixture, sessionId: string) =>
  f.chat.childNodes().find((c) => c.childSessionId === sessionId)?.snapshot().items ?? [];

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

  it("a turn with no child activity still warns at the threshold", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f); // announced, but silent

      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0);
      ports.advance(1_000);
      assert.equal(stalledCount(health), 1);
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");
    } finally {
      await f.dispose();
    }
  });

  it("a rejected child frame does not reset the budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);

      ports.advance(250_000);
      // tool_call_update for an id the child reducer never created → rejected.
      f.mock.sendChildUpdate("child-1", {
        sessionUpdate: "tool_call_update",
        toolCallId: "never-created",
        status: "completed",
      } as unknown as SessionUpdate);
      await settleTick();
      await settleTick();

      ports.advance(THRESHOLD_MS - 250_000);
      assert.equal(stalledCount(health), 1, "a rejected frame must not buy a fresh budget");
      assert.equal(f.chat.turnHealth().state, "possibly-stalled");
    } finally {
      await f.dispose();
    }
  });
});

describe("watchdog: child frame kinds (32-02, C-1)", () => {

  it("an accepted child agent_thought_chunk resets the budget", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture();
    try {
      await startRunning(f);
      await announceChild(f);

      ports.advance(250_000);
      f.mock.sendChildUpdate("child-1", frame({
        sessionUpdate: "agent_thought_chunk",
        messageId: "th1",
        content: { type: "text", text: "weighing options" },
      }));
      await waitFor(() => itemsOf(f, "child-1").some((i) => i.type === "thought" && i.text === "weighing options"), "child thought row");

      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalledCount(health), 0, "a child thought chunk buys a fresh budget");
      assert.equal(f.chat.turnHealth().state, "healthy");

      ports.advance(1_000);
      assert.equal(stalledCount(health), 1, "silence after the thought chunk warns");
    } finally {
      await f.dispose();
    }
  });
});
