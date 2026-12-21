// Extracted from ./createdAt.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 25-01 (FIX-04): one accept point stamps host epoch-ms + a deterministic
// label on every timeline item; snapshot/restore/replay preserve both
// byte-identically, and patches never recompute them.

import assert from "node:assert/strict";
import { createTimelineReducer } from "../../src/timeline/reducer.js";
import { formatCreatedAt } from "../../src/timeline/createdAt.js";

const FIXED_NOW = 1_760_000_000_000;
const FIXED_LABEL = formatCreatedAt(FIXED_NOW);

const text = (t: string) => ({ type: "text", text: t });
const make = (extra: Parameters<typeof createTimelineReducer>[1] = {}) =>
  createTimelineReducer("c", { now: () => FIXED_NOW, ...extra });

type Stamped = { createdAt?: number; createdAtLabel?: string; type: string };

describe("25-01 createdAt: one accept point (FIX-04)", () => {
  it("an agent chunk's append item carries the injected epoch and its label", () => {
    const r = make();
    const env = r.apply({ sessionUpdate: "agent_message_chunk", messageId: "a1", content: text("hi") });
    assert.ok(env?.op.kind === "append");
    const item = env.op.item as Stamped;
    assert.equal(item.createdAt, FIXED_NOW);
    assert.equal(item.createdAtLabel, FIXED_LABEL);
    assert.equal((r.snapshot()[0] as Stamped).createdAt, FIXED_NOW);
  });

  it("two reducers fed the same stream with the same injected clock produce identical ops and snapshots", () => {
    const stream = [
      { sessionUpdate: "user_message_chunk", messageId: "u1", content: text("hi") },
      { sessionUpdate: "agent_thought_chunk", content: text("hmm") },
      { sessionUpdate: "agent_message_chunk", messageId: "a1", content: text("hello") },
      { sessionUpdate: "tool_call", toolCallId: "t1", title: "T", kind: "other", status: "pending" },
      { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" },
    ];
    const run = () => {
      const r = make();
      const ops = stream.map((u) => r.apply(u));
      return { ops, snapshot: r.snapshot() };
    };
    assert.deepEqual(run(), run());
  });

  it("now defaults to Date.now when omitted", () => {
    const before = Date.now();
    const r = createTimelineReducer("c");
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: "a1", content: text("hi") });
    const after = Date.now();
    const item = r.snapshot()[0] as Stamped;
    assert.ok(typeof item.createdAt === "number");
    assert.ok(item.createdAt! >= before && item.createdAt! <= after);
    assert.equal(item.createdAtLabel, formatCreatedAt(item.createdAt!));
  });
});
