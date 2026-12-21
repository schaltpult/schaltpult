// Lifecycle-loops regression (10-03 Task 2, §4.4 caps/truncation rows):
// the truncation/caps clauses of the CROSS-05 criterion have executed
// regression evidence. Three contracts:
//   1. Active-tool raw-detail truncation at the 100 KB boundary is NEVER
//      silent — the truncated content carries an explicit flag (and the
//      rendered body an explicit marker).
//   2. The optional timeline caps stay optional: with caps disabled (the
//      default), content beyond 100 KB and timelines beyond the 50/agent
//      history budget survive fully — no drop-oldest, no truncation marker.
//   3. Overlapping awaited writes under repeated retirement cycles keep
//      versioned-writer FIFO ordering (A04 durable-write seam).

import assert from "node:assert/strict";
import { createTimelineReducer } from "../src/timeline/reducer.js";
import type { TimelineItem, ToolItem } from "../src/timeline/types.js";
import { RAW_DETAIL_CAP } from "../src/timeline/markdown.js";
import { MAX_ENTRIES_PER_AGENT } from "../src/chat/historyStore.js";
import { createVersionedWriter } from "../src/storage/versionedWriter.js";
import { noopLog } from "../src/util/log.js";


const TRUNC_MARKER = "… truncated at 100 KB";

function toolItem(items: TimelineItem[], toolCallId?: string): ToolItem {
  const tool = items.find(
    (i): i is ToolItem => i.type === "tool" && (toolCallId === undefined || i.toolCallId === toolCallId),
  );
  assert.ok(tool !== undefined, "a tool item exists");
  return tool;
}

describe("lifecycle loops regression (truncation / caps / writer ordering)", () => {
  it("flags raw-detail truncation at the 100 KB boundary on tool_call create and update — never silently", () => {
    const r = createTimelineReducer("c");
    const over = "x".repeat(RAW_DETAIL_CAP + 1);
    // Create path: the flag rides the item alongside the truncated content.
    r.apply({ sessionUpdate: "tool_call", toolCallId: "t1", title: "T", kind: "execute", status: "pending" });
    let env = r.apply({ sessionUpdate: "tool_call_update", toolCallId: "t1", rawInput: over, rawOutput: over });
    assert.ok(env !== null);
    const item = toolItem(r.snapshot());
    assert.equal(item.rawInput, over.slice(0, RAW_DETAIL_CAP), "content truncated to the cap");
    assert.equal(item.rawInputTruncated, true, "rawInput truncation flag");
    assert.ok(item.rawInputHtml!.endsWith(TRUNC_MARKER), "rendered body carries the visible marker");
    assert.equal(item.rawOutputTruncated, true, "rawOutput truncation flag");
    assert.ok(item.rawOutputHtml!.endsWith(TRUNC_MARKER));

    // Update path replaces the flag truthfully: a smaller value clears it,
    // an over-cap value re-flags it (no stale or silent flag either way).
    env = r.apply({ sessionUpdate: "tool_call_update", toolCallId: "t1", rawInput: "small" });
    assert.ok(env !== null);
    assert.equal(toolItem(r.snapshot()).rawInput, "small");
    assert.equal(toolItem(r.snapshot()).rawInputTruncated, undefined, "flag cleared when not truncated");
    env = r.apply({ sessionUpdate: "tool_call_update", toolCallId: "t1", rawInput: over });
    assert.equal(toolItem(r.snapshot()).rawInputTruncated, true, "flag re-set on re-truncation");
  });

  it("flags diff-body truncation at the same boundary (oldText and newText independently)", () => {
    const r = createTimelineReducer("c");
    const over = "y".repeat(RAW_DETAIL_CAP + 1);
    r.apply({
      sessionUpdate: "tool_call",
      toolCallId: "d1",
      title: "D",
      kind: "edit",
      status: "pending",
      content: [{ type: "diff", path: "/w/a.txt", oldText: over, newText: over }],
    });
    const diff = toolItem(r.snapshot()).diffs![0]!;
    assert.equal(diff.newTruncated, true, "newText flagged");
    assert.equal(diff.oldTruncated, true, "oldText flagged");
    assert.equal(diff.newText.length, RAW_DETAIL_CAP, "newText truncated to the cap");
    assert.ok(diff.newHtml.includes(TRUNC_MARKER), "rendered diff body carries the marker");
    // Under the cap: full content, no flag — truncation is only ever exact.
    r.apply({
      sessionUpdate: "tool_call",
      toolCallId: "d2",
      title: "D",
      kind: "edit",
      status: "pending",
      content: [{ type: "diff", path: "/w/b.txt", oldText: null, newText: "full body" }],
    });
    const whole = toolItem(r.snapshot(), "d2").diffs!.at(-1)!;
    assert.equal(whole.newText, "full body");
    assert.equal(whole.newTruncated, false);
    assert.ok(!whole.newHtml.includes(TRUNC_MARKER));
  });

  it("optional caps stay optional: with caps disabled, content beyond 100 KB and timelines beyond the 50/agent budget survive fully", () => {
    const r = createTimelineReducer("c");
    // Beyond the 100 KB raw-truncation budget: live message text is NOT
    // truncated host-side (§4.4 timeline caps are a MAY, not wired here) —
    // the default keeps everything, unmarked.
    const big = "z".repeat(RAW_DETAIL_CAP + 5_000);
    r.apply({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: big.slice(0, 50_000) } });
    r.apply({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: big.slice(50_000) } });
    const agent = r.snapshot().find((i) => i.type === "agent") as { text: string; html: string };
    assert.equal(agent.text.length, big.length, "full >100 KB text survives");
    assert.ok(!agent.html.includes(TRUNC_MARKER), "no truncation marker on uncapped content");

    // Beyond the 50/agent history budget (MAX_ENTRIES_PER_AGENT): the LIVE
    // timeline keeps every row — the store-side cap never drops live items.
    for (let i = 0; i < MAX_ENTRIES_PER_AGENT + 10; i++) {
      // Distinct messageId per chunk: consecutive same-kind chunks would
      // otherwise merge into one item (protocol merging, not a cap).
      r.apply({
        sessionUpdate: "user_message_chunk",
        messageId: `m${i}`,
        content: { type: "text", text: `m${i}` },
      });
    }
    const items = r.snapshot();
    assert.equal(items.length, MAX_ENTRIES_PER_AGENT + 11, "no drop-oldest on the live timeline");
    assert.equal(items.filter((i) => i.type === "user").length, MAX_ENTRIES_PER_AGENT + 10);
  });

  it("overlapping awaited writes keep FIFO order across repeated retirement cycles", async () => {
    // Overlapping writes: each durable write stays pending briefly so the
    // next write genuinely chains behind an awaited thenable; each flush()
    // is one retirement-cycle boundary.
    const order2: string[] = [];
    let gate: Promise<void> = Promise.resolve();
    const writer2 = createVersionedWriter({
      update: (_key, value) => {
        const mine = gate;
        gate = new Promise<void>((resolve) => setTimeout(resolve, 1));
        return mine.then(() => {
          order2.push(String(value));
        });
      },
      log: noopLog,
    });
    for (let cycleN = 0; cycleN < 5; cycleN++) {
      writer2.write("k", `${cycleN}-0`);
      writer2.write("k", `${cycleN}-1`);
      writer2.write("k", `${cycleN}-2`); // overlapping: previous still pending
      await writer2.flush(); // the retirement cycle boundary
    }
    assert.deepEqual(
      order2,
      ["0-0", "0-1", "0-2", "1-0", "1-1", "1-2", "2-0", "2-1", "2-2", "3-0", "3-1", "3-2", "4-0", "4-1", "4-2"],
      "FIFO order preserved across cycles under overlapping awaited writes",
    );
  });

  it("a failed durable write never reorders or stalls later writes across retirement cycles", async () => {
    const order: string[] = [];
    let failNext = true;
    const writer = createVersionedWriter({
      update: (_key, value) => {
        if (failNext) {
          failNext = false;
          return Promise.reject(new Error("durable write failed"));
        }
        return new Promise<void>((resolve) => setTimeout(() => {
          order.push(String(value));
          resolve();
        }, 1));
      },
      log: noopLog,
    });
    for (let n = 0; n < 3; n++) {
      writer.write("k", `a${n}`); // a0 fails (recorded), later writes continue
      writer.write("k", `b${n}`);
      await writer.flush().then(
        () => undefined,
        (error) => {
          assert.match(String(error), /durable write failed/);
        },
      );
    }
    assert.deepEqual(order, ["b0", "a1", "b1", "a2", "b2"], "failures recorded once, later writes still FIFO");
  });
});
