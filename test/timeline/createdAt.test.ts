// 25-01 (FIX-04): one accept point stamps host epoch-ms + a deterministic
// label on every timeline item; snapshot/restore/replay preserve both
// byte-identically, and patches never recompute them.

import assert from "node:assert/strict";
import { createV1TimelineReducer } from "../support/v1Updates.js";
import type { TimelineItem } from "../../src/timeline/types.js";
import { formatCreatedAt } from "../../src/timeline/createdAt.js";

const FIXED_NOW = 1_760_000_000_000;
const FIXED_LABEL = formatCreatedAt(FIXED_NOW);

const PNG_1X1_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const text = (t: string) => ({ type: "text", text: t });
const make = (extra: Parameters<typeof createV1TimelineReducer>[1] = {}) =>
  createV1TimelineReducer("c", { now: () => FIXED_NOW, ...extra });

type Stamped = { createdAt?: number; createdAtLabel?: string; type: string };

function stampedOf(items: TimelineItem[]): Stamped[] {
  return items.map((item) => item as unknown as Stamped);
}

describe("formatCreatedAt (host-built, deterministic)", () => {
  it("formats local time as zero-padded YYYY-MM-DD HH:mm:ss without toLocaleString", () => {
    // Local constructor keeps the assertion timezone-independent.
    assert.equal(formatCreatedAt(new Date(2020, 0, 2, 3, 4, 5).getTime()), "2020-01-02 03:04:05");
    assert.equal(formatCreatedAt(new Date(2021, 11, 31, 23, 59, 9).getTime()), "2021-12-31 23:59:09");
  });
});

describe("25-01 createdAt: one accept point (FIX-04)", () => {

  it("every creation path stamps exactly once: message chunks, tool, image, placeholder, plan, host rows, echo, directed message", () => {
    const r = make();
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: "a1", content: text("agent") });
    r.apply({ sessionUpdate: "agent_thought_chunk", content: text("thought") });
    r.apply({ sessionUpdate: "user_message_chunk", messageId: "u1", content: text("user") });
    r.apply({ sessionUpdate: "tool_call", toolCallId: "t1", title: "T", kind: "other", status: "pending" });
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: "i1", content: { type: "image", data: PNG_1X1_B64 } });
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: "p1", content: { type: "audio" } });
    r.apply({ sessionUpdate: "plan", entries: [] });
    r.echoUser("echo");
    r.hostAppend({ type: "crash", id: "crash-1", text: "boom" });
    r.hostAppend({ type: "stderr", id: "stderr-1", text: "err" });
    r.hostAppend({ type: "notice", id: "notice-1", text: "note" });
    r.applyDirectedMessage({
      type: "sessionMessage", id: "dm-1", messageId: "m1", participants: {},
      references: { state: "none" }, content: "x", html: "<p>x</p>",
      label: "Directed message", identity: "pending",
    });

    // 25-02 (FIX-01): `plan` is now its own item kind (no placeholder).
    const kinds = new Set(["user", "agent", "thought", "tool", "image", "placeholder", "plan", "crash", "stderr", "notice", "sessionMessage"]);
    const seen = new Set<string>();
    for (const item of stampedOf(r.snapshot())) {
      assert.equal(item.createdAt, FIXED_NOW, `${item.type} carries the injected epoch`);
      assert.equal(item.createdAtLabel, FIXED_LABEL, `${item.type} carries the derived label`);
      seen.add(item.type);
    }
    assert.deepEqual(seen, kinds, "every item kind was exercised");
  });

  it("a later patch keeps the original createdAt and label, and carries them", () => {
    const r = make();
    const first = r.apply({ sessionUpdate: "agent_message_chunk", messageId: "a1", content: text("one") });
    assert.ok(first?.op.kind === "append");
    const created = (first.op.item as Stamped).createdAt;

    const patch = r.apply({ sessionUpdate: "agent_message_chunk", messageId: "a1", content: text(" two") });
    assert.ok(patch?.op.kind === "patch");
    const patched = patch.op.patch as Stamped;
    assert.equal(patched.createdAt, created, "patch never re-stamps");
    assert.equal(patched.createdAtLabel, FIXED_LABEL);
    assert.equal((r.snapshot()[0] as Stamped).createdAt, created);
  });

  it("snapshot() then restore() into a fresh reducer preserves both fields byte-identically", () => {
    const r = make();
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: "a1", content: text("hello") });
    r.apply({ sessionUpdate: "tool_call", toolCallId: "t1", title: "T", kind: "other", status: "completed" });
    const snap = r.snapshot();

    const fresh = createV1TimelineReducer("c", { now: () => FIXED_NOW + 60_000 });
    fresh.restore(snap);
    assert.deepEqual(fresh.snapshot(), snap, "restore copies the stored identity unchanged");
    assert.equal(JSON.stringify(fresh.snapshot()), JSON.stringify(snap), "byte-identical");
  });

  it("restore() never stamps legacy items that lack the fields", () => {
    const r = make();
    r.restore([{ type: "stderr", id: "stderr-1", text: "old" }]);
    const item = r.snapshot()[0] as Stamped;
    assert.equal(item.createdAt, undefined);
    assert.equal(item.createdAtLabel, undefined);
  });

  it("a directed-message replacement without a stamp keeps the accepted stamp", () => {
    const r = make();
    const base = {
      type: "sessionMessage" as const,
      id: "dm-1",
      messageId: "m1",
      participants: {},
      references: { state: "none" as const },
      content: "first",
      html: "<p>first</p>",
      label: "Directed message",
      identity: "pending" as const,
    };
    r.applyDirectedMessage({ ...base });
    const patch = r.applyDirectedMessage({ ...base, content: "updated", html: "<p>updated</p>" });
    assert.ok(patch?.op.kind === "patch");
    const patched = patch.op.patch as Stamped;
    assert.equal(patched.createdAt, FIXED_NOW, "the patch carries the original stamp");
    assert.equal(patched.createdAtLabel, FIXED_LABEL);
    const stored = r.snapshot().find((item) => item.type === "sessionMessage") as Stamped;
    assert.equal(stored.createdAt, FIXED_NOW, "the stored item keeps it too");
    assert.equal(stored.createdAtLabel, FIXED_LABEL);
  });
});
