// 32 gap audit: behavioural coverage for the contract items that the
// execution suites left only structurally pinned — one shared timer (C-7),
// every accepted announcement field counting as changed state (C-2), and
// repeated identical child directed upserts staying no-ops (C-4/WR-02).
import assert from "node:assert/strict";
import type { PromptResponse, SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { makeTreeFixture, waitFor, type TreeFixture } from "./support/sessionTreeHarness.js";
import { createMockAgent } from "./mocks/agent.js";
import { manualPorts, settleTick, type ManualTimer } from "./support/manualTimer.js";
import {
  createTurnWatchdog,
  DEFAULT_INACTIVITY_WARNING_SECONDS,
  type TurnHealth,
} from "../src/host/turnWatchdog.js";

const THRESHOLD_MS = DEFAULT_INACTIVITY_WARNING_SECONDS * 1000;

type Fixture = { f: TreeFixture; ports: ManualTimer; health: TurnHealth[] };

function fixture(name: string): Fixture {
  const ports = manualPorts();
  const health: TurnHealth[] = [];
  const f = makeTreeFixture(
    createMockAgent({ prompt: (): Promise<PromptResponse> => new Promise(() => {}) }),
    name,
    {
      createWatchdog: ({ onHealthChange }: { onHealthChange(h: TurnHealth): void }) =>
        createTurnWatchdog(ports, onHealthChange),
      onTurnHealth: (h: TurnHealth) => health.push(h),
    },
  );
  return { f, ports, health };
}

async function flushFrames(): Promise<void> {
  await settleTick();
  await settleTick();
  await settleTick();
}

async function startRunning(f: TreeFixture): Promise<void> {
  await f.chat.start();
  const sent = f.chat.prompt("root work");
  void sent.catch(() => {});
  await flushFrames();
}

async function announce(f: TreeFixture, sessionId: string, fields: Record<string, unknown>, expected: number): Promise<void> {
  f.mock.announceSubagent("s1", sessionId, fields);
  await waitFor(() => f.chat.childNodes().length === expected, `announcement ${sessionId}`);
}

const stalled = (health: TurnHealth[]): number => health.filter((h) => h.state === "possibly-stalled").length;

const chunk = (text: string, messageId: string): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } }) as SessionUpdate;

describe("watchdog contract gaps (32 gap audit)", () => {
  it("C-7: child activity keeps exactly one shared timer", async () => {
    const { f, ports, health } = fixture("gap-single-timer");
    try {
      await startRunning(f);
      await announce(f, "child-1", {}, 1);
      await announce(f, "child-2", {}, 2);
      assert.equal(ports.scheduled.length, 1, "two announced children still share one timer");

      ports.advance(100_000);
      f.mock.sendChildUpdate("child-1", chunk("child one", "m1"));
      await waitFor(
        () => f.chat.childNodes()[0]!.snapshot().items.some((i) => "text" in i && i.text === "child one"),
        "child one frame",
      );
      assert.equal(ports.scheduled.length, 1, "child A progress reschedules the same single timer");

      ports.advance(100_000);
      f.mock.sendChildUpdate("child-2", chunk("child two", "m2"));
      await waitFor(
        () => f.chat.childNodes()[1]!.snapshot().items.some((i) => "text" in i && i.text === "child two"),
        "child two frame",
      );
      assert.equal(ports.scheduled.length, 1, "child B progress reschedules the same single timer");

      // The shared budget is measured from the last descendant frame (t=200s).
      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalled(health), 0, "no per-child budget warns early");
      ports.advance(1_000);
      assert.equal(stalled(health), 1, "the one shared budget expires once");

      // A warned turn's next child frame leaves exactly one fresh timer.
      f.mock.sendChildUpdate("child-1", chunk("after warning", "m3"));
      await waitFor(
        () => f.chat.childNodes()[0]!.snapshot().items.some((i) => "text" in i && i.text === "after warning"),
        "post-warning child frame",
      );
      assert.equal(ports.scheduled.length, 1, "the warning's timer and the reset timer never stack");
      assert.equal(f.chat.turnHealth().state, "healthy");
    } finally {
      await f.dispose();
    }
  });

  it("C-7: two watchdogs have independent single timers", async () => {
    const a = fixture("gap-timer-a");
    const b = fixture("gap-timer-b");
    try {
      await startRunning(a.f);
      await startRunning(b.f);
      await announce(a.f, "child-a", {}, 1);
      await announce(b.f, "child-b", {}, 1);
      assert.equal(a.ports.scheduled.length, 1);
      assert.equal(b.ports.scheduled.length, 1);

      a.f.mock.sendChildUpdate("child-a", chunk("a", "m1"));
      await waitFor(() => a.f.chat.childNodes()[0]!.snapshot().items.length > 0, "a frame");
      assert.equal(a.ports.scheduled.length, 1);
      assert.equal(b.ports.scheduled.length, 1, "A's reset never schedules on B's ports");
    } finally {
      await a.f.dispose();
      await b.f.dispose();
    }
  });

  for (const [field, first, second] of [
    ["description", "first role", "second role"],
    ["capabilities", { review: true }, { review: true, cancel: {} }],
    ["cwd", "/workspace/one", "/workspace/two"],
    ["additionalDirectories", ["/workspace/extra-one"], ["/workspace/extra-two"]],
  ] as const) {
    it(`C-2: a changed announcement ${field} resets the budget`, async () => {
      const { f, ports, health } = fixture(`gap-ann-${field}`);
      try {
        await startRunning(f);
        await announce(f, "child-1", { [field]: first }, 1);

        ports.advance(250_000);
        f.mock.announceSubagent("s1", "child-1", { [field]: second });
        await flushFrames();
        assert.equal(f.chat.turnHealth().state, "healthy", `${field} is accepted as changed state`);

        ports.advance(THRESHOLD_MS - 1_000);
        assert.equal(stalled(health), 0, `${field} bought a fresh budget`);
        ports.advance(1_000);
        assert.equal(stalled(health), 1, `silence after the ${field} change warns`);
      } finally {
        await f.dispose();
      }
    });
  }

  it("C-4: an identical repeated child directed upsert buys no fresh budget", async () => {
    const { f, ports, health } = fixture("gap-child-dm-repeat");
    try {
      await startRunning(f);
      await announce(f, "child-1", {}, 1);
      const message = {
        messageId: "child-dm-repeat",
        senderSessionId: "s1",
        recipientSessionId: "child-1",
        content: [{ type: "text", text: "parent note" }],
      };
      f.mock.emitSessionMessage("child-1", message);
      await waitFor(
        () => f.chat.childNodes()[0]!.snapshot().items.some((i) => i.type === "sessionMessage" && i.content === "parent note"),
        "child directed upsert",
      );

      ports.advance(200_000);
      f.mock.emitSessionMessage("child-1", { ...message, content: [{ type: "text", text: "parent note" }] });
      await flushFrames();

      ports.advance(THRESHOLD_MS - 200_000);
      assert.equal(stalled(health), 1, "a repeated identical child directed upsert is a no-op");
      assert.equal(f.chat.turnHealth().state, "possibly-stalled", "the stall lands on the original deadline");
    } finally {
      await f.dispose();
    }
  });

  it("changed structured tool output resets the budget; an identical repeat does not", async () => {
    const { f, ports, health } = fixture("gap-tool-output");
    const update = (rawOutput: unknown): void => f.mock.sendChildUpdate("s1", {
      sessionUpdate: "tool_call_update", toolCallId: "t1", status: "in_progress", rawOutput,
    } as SessionUpdate);
    try {
      await startRunning(f);
      f.mock.sendChildUpdate("s1", { sessionUpdate: "tool_call", toolCallId: "t1", title: "T", status: "in_progress" } as SessionUpdate);
      await flushFrames();
      update({ lines: 1 });
      await flushFrames();
      ports.advance(THRESHOLD_MS - 1_000);
      update({ lines: 2 });
      await flushFrames();
      ports.advance(THRESHOLD_MS - 1_000);
      assert.equal(stalled(health), 0, "new output is progress");
      update({ lines: 2 });
      await flushFrames();
      ports.advance(1_000);
      assert.equal(stalled(health), 1, "a repeat is not");
    } finally {
      await f.dispose();
    }
  });
});
