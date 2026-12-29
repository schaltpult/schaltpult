// 32 gap audit: behavioural coverage for the contract items that the
// execution suites left only structurally pinned — one shared timer (C-7),
// every accepted announcement field counting as changed state (C-2).
import assert from "node:assert/strict";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { waitFor } from "./support/sessionTreeHarness.js";
import {
  announceChild,
  chunk,
  flushFrames,
  makeSubagentWatchdogFixture,
  stalledCount as stalled,
  startRunning,
  THRESHOLD_MS,
} from "./support/watchdogFixture.js";

describe("watchdog contract gaps (32 gap audit)", () => {
  it("C-7: child activity keeps exactly one shared timer", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture({ chatId: "gap-single-timer" });
    try {
      await startRunning(f);
      await announceChild(f, "child-1", {}, 1);
      await announceChild(f, "child-2", {}, 2);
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

  for (const [field, first, second] of [
    ["description", "first role", "second role"],
  ] as const) {
    it(`C-2: a changed announcement ${field} resets the budget`, async () => {
      const { f, ports, health } = makeSubagentWatchdogFixture({ chatId: `gap-ann-${field}` });
      try {
        await startRunning(f);
        await announceChild(f, "child-1", { [field]: first }, 1);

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

  it("changed structured tool output resets the budget; an identical repeat does not", async () => {
    const { f, ports, health } = makeSubagentWatchdogFixture({ chatId: "gap-tool-output" });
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
