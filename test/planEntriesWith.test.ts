// S13-F7: the shared plan-entry normaliser with the closed (v1) and open (v2)
// vocabulary policies.

import assert from "node:assert/strict";
import {
  planEntriesWith,
  V1_PLAN_ENTRIES_POLICY,
  V2_PLAN_ENTRIES_POLICY,
} from "../src/protocol/sharedUpdates.js";

const entry = (content: string, status: string, priority: string) => ({ content, status, priority });

describe("planEntriesWith vocabulary policies (S13-F7)", () => {
  it("closed policy rejects unknown status/priority entries in place", () => {
    assert.deepEqual(
      planEntriesWith([
        entry("ok", "pending", "high"),
        entry("cancelled", "cancelled", "high"),
        entry("urgent", "completed", "urgent"),
        entry("ok2", "in_progress", "low"),
      ], V1_PLAN_ENTRIES_POLICY),
      [
        { content: "ok", status: "pending", priority: "high" },
        null,
        null,
        { content: "ok2", status: "in_progress", priority: "low" },
      ],
    );
  });

  it("open policy keeps unknown values and records the known flags", () => {
    assert.deepEqual(
      planEntriesWith([
        entry("known", "cancelled", "high"),
        entry("future", "blocked", "urgent"),
      ], V2_PLAN_ENTRIES_POLICY),
      [
        { content: "known", status: "cancelled", priority: "high", statusKnown: true, priorityKnown: true },
        { content: "future", status: "blocked", priority: "urgent", statusKnown: false, priorityKnown: false },
      ],
    );
  });

  it("both policies reject malformed and empty entries as null at their position", () => {
    const malformed: unknown[] = [null, 7, [], {}, entry("", "pending", "high"), entry("x", "", "high"), entry("y", "pending", "")];
    for (const policy of [V1_PLAN_ENTRIES_POLICY, V2_PLAN_ENTRIES_POLICY]) {
      assert.deepEqual(planEntriesWith(malformed, policy), malformed.map(() => null));
    }
  });
});
