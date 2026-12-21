// 25-02 (FIX-02/FIX-05): an unknown session/update variant appends one warning
// notice per distinct variant per user turn, coalesced as (×n), and never touches
// turn state. Metadata updates close only the anonymous text run; structural
// updates keep the full boundary.

import assert from "node:assert/strict";
import { createTimelineReducer } from "../../src/timeline/reducer.js";
import type { NoticeItem, TimelineItem } from "../../src/timeline/types.js";
import { createRecordingLog, type RecordingLog } from "../support/recordingLog.js";

const FIXED_NOW = 1_760_000_000_000;
const text = (t: string) => ({ type: "text", text: t });
const chunk = (sessionUpdate: string, t: string, messageId?: string) =>
  ({ sessionUpdate, ...(messageId === undefined ? {} : { messageId }), content: text(t) });
const make = (recorded: RecordingLog = createRecordingLog()) =>
  createTimelineReducer("c", { now: () => FIXED_NOW, log: recorded.log });
const notices = (items: TimelineItem[]): NoticeItem[] =>
  items.filter((item): item is NoticeItem => item.type === "notice");

const META = [
  { sessionUpdate: "available_commands_update" },
  { sessionUpdate: "current_mode_update" },
  { sessionUpdate: "config_option_update" },
  { sessionUpdate: "session_info_update" },
  { sessionUpdate: "usage_update", used: 10, size: 100 },
];

describe("25-02 unsupported variant diagnostics (FIX-02)", () => {
  it("appends a warning notice with the host-built text and logs the occurrence", () => {
    const recorded = createRecordingLog();
    const r = make(recorded);
    const env = r.apply({ sessionUpdate: "future_variant" });
    assert.ok(env?.op.kind === "append");
    const item = env.op.item as NoticeItem;
    assert.equal(item.type, "notice");
    assert.equal(item.text, "Unsupported update: future_variant");
    assert.equal(item.tone, "warning");
    assert.match(item.id, /^unsupported-\d+$/);
    assert.equal(item.createdAt, FIXED_NOW);
    assert.equal(notices(r.snapshot()).length, 1);
    assert.ok(
      recorded.entries.some((entry) => entry.level === "warn" && entry.line.includes("future_variant")),
      "log line stays per occurrence at warn level",
    );
  });

  it("coalesces repeats into the same row with (×n) and logs every occurrence", () => {
    const recorded = createRecordingLog();
    const r = make(recorded);
    const first = r.apply({ sessionUpdate: "future_variant" });
    assert.ok(first?.op.kind === "append");
    const id = (first.op.item as NoticeItem).id;

    const second = r.apply({ sessionUpdate: "future_variant" });
    assert.ok(second?.op.kind === "patch");
    assert.equal(second.op.id, id);
    assert.equal((second.op.patch as NoticeItem).text, "Unsupported update: future_variant (×2)");

    const third = r.apply({ sessionUpdate: "future_variant" });
    assert.ok(third?.op.kind === "patch");
    assert.equal((third.op.patch as NoticeItem).text, "Unsupported update: future_variant (×3)");
    assert.equal(notices(r.snapshot()).length, 1, "one row per distinct variant");
    const occurrences = recorded.entries.filter((entry) => entry.line.includes("future_variant"));
    assert.equal(occurrences.length, 3);
    assert.ok(occurrences.every((entry) => entry.level === "warn"));
  });

  it("two distinct variants produce two rows and never collide with host notice ids", () => {
    const r = make();
    r.hostAppend({ type: "notice", id: "notice-1", text: "host row" });
    r.apply({ sessionUpdate: "future_a" });
    r.apply({ sessionUpdate: "future_b" });
    const rows = notices(r.snapshot());
    assert.deepEqual(rows.map((row) => row.text), [
      "host row",
      "Unsupported update: future_a",
      "Unsupported update: future_b",
    ]);
    const ids = rows.map((row) => row.id);
    assert.equal(new Set(ids).size, 3, "no id collision");
    assert.ok(ids.slice(1).every((id) => id.startsWith("unsupported-")));
  });

  it("closes the open anonymous text run before the diagnostic so order equals arrival", () => {
    const r = make();
    r.apply(chunk("agent_message_chunk", "before"));
    const diag = r.apply({ sessionUpdate: "future_variant" });
    const after = r.apply(chunk("agent_message_chunk", "after"));
    assert.ok(diag !== null && after !== null);
    assert.deepEqual(r.snapshot().map((item) => item.type), ["agent", "notice", "agent"]);
    const texts = r.snapshot().map((item) => ("text" in item ? item.text : ""));
    assert.deepEqual(texts, ["before", "Unsupported update: future_variant", "after"]);
    assert.ok(after!.rev > diag!.rev);
  });

  it("never touches turn state: an echo stays claimable and nothing settles", () => {
    const r = make();
    r.echoUser("prompt");
    r.apply({ sessionUpdate: "future_variant" });
    const claim = r.apply(chunk("user_message_chunk", "prompt", "u1"));
    assert.ok(claim?.op.kind === "patch", "the echo is still claimable after a diagnostic");
    const users = r.snapshot().filter((item) => item.type === "user") as Array<{ text: string }>;
    assert.deepEqual(users.map((user) => user.text), ["prompt"], "no duplicate user row");
  });

  it("resets counters on a new user turn (echoUser and a fresh replayed chunk)", () => {
    const r = make();
    r.apply({ sessionUpdate: "future_variant" });
    r.apply({ sessionUpdate: "future_variant" });
    assert.equal(notices(r.snapshot())[0]!.text, "Unsupported update: future_variant (×2)");

    r.echoUser("next");
    r.apply({ sessionUpdate: "future_variant" });
    let rows = notices(r.snapshot());
    assert.equal(rows.length, 2, "a new turn appends a fresh diagnostic row");
    assert.equal(rows[1]!.text, "Unsupported update: future_variant");

    r.apply(chunk("user_message_chunk", "replayed", "u2"));
    r.apply({ sessionUpdate: "future_variant" });
    rows = notices(r.snapshot());
    assert.equal(rows.length, 3);
    assert.equal(rows[2]!.text, "Unsupported update: future_variant", "count restarts at 1");
  });

  it("restore() clears the per-variant counters", () => {
    const r = make();
    r.apply({ sessionUpdate: "future_variant" });
    r.apply({ sessionUpdate: "future_variant" });
    const snap = r.snapshot();
    r.restore(snap);
    r.apply({ sessionUpdate: "future_variant" });
    const rows = notices(r.snapshot());
    assert.equal(rows.length, 2, "restore resets the map — a new row rather than patching the restored one");
    assert.equal(rows[1]!.text, "Unsupported update: future_variant");
  });

  it("carries no raw payload and no sub-line", () => {
    const r = make();
    const env = r.apply({ sessionUpdate: "future_variant", secret: "payload", messageId: "m" });
    assert.ok(env?.op.kind === "append");
    const item = env.op.item as NoticeItem & Record<string, unknown>;
    assert.equal(item.subLine, undefined);
    assert.ok(!JSON.stringify(item).includes("payload"), "raw payload never reaches the row");
  });
});

describe("25-02 boundary narrowing (FIX-05)", () => {
  for (const update of META) {
    it(`${String(update.sessionUpdate)} closes the anonymous run`, () => {
      const r = make();
      r.apply(chunk("agent_message_chunk", "before"));
      r.apply(update);
      r.apply(chunk("agent_message_chunk", "after"));
      const agents = r.snapshot().filter((item) => item.type === "agent") as Array<{ text: string }>;
      assert.deepEqual(agents.map((agent) => agent.text), ["before", "after"]);
    });
  }

  it("leaves an explicit-messageId run open across a metadata update", () => {
    const r = make();
    r.apply(chunk("agent_message_chunk", "before", "m1"));
    r.apply({ sessionUpdate: "usage_update", used: 1, size: 2 });
    r.apply(chunk("agent_message_chunk", "after", "m1"));
    const agents = r.snapshot().filter((item) => item.type === "agent") as Array<{ text: string }>;
    assert.equal(agents.length, 1, "explicit identity keeps its row");
    assert.equal(agents[0]!.text, "beforeafter");
  });

  it("keeps the full boundary on structural updates (tool_call closes an explicit run)", () => {
    const r = make();
    r.apply(chunk("agent_message_chunk", "before", "m1"));
    r.apply({ sessionUpdate: "tool_call", toolCallId: "t", title: "T", kind: "other", status: "pending" });
    r.apply(chunk("agent_message_chunk", "after", "m1"));
    const agents = r.snapshot().filter((item) => item.type === "agent") as Array<{ text: string }>;
    assert.deepEqual(agents.map((agent) => agent.text), ["before", "after"]);
  });
});
