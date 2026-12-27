// V2: the pure v1 → normalized adapter. Each v1 variant maps onto the
// protocol-neutral model with v1's nullable-optional semantics preserved
// (null/omitted = keep; v1 never emits clear except where it means "no
// value", as with an absent usage cost).

import assert from "node:assert/strict";
import { normalizeV1Update } from "../src/protocol/v1/normalize.js";
import { CLEAR, KEEP, set, type NormalizedUpdate } from "../src/protocol/normalized.js";

const text = (value: string) => ({ type: "text", text: value });
const normalize = (update: unknown): NormalizedUpdate[] => normalizeV1Update(update);

describe("normalizeV1Update", () => {
  it("maps the three message chunk variants to typed message chunks", () => {
    for (const [variant, role] of [
      ["user_message_chunk", "user"],
      ["agent_message_chunk", "agent"],
      ["agent_thought_chunk", "thought"],
    ] as const) {
      const out = normalize({ sessionUpdate: variant, messageId: "m1", content: text("hi") });
      assert.deepEqual(out, [{ kind: "messageChunk", role, messageId: "m1", append: text("hi") }]);
    }
    // v1 messageId is optional; null means anonymous.
    assert.deepEqual(
      normalize({ sessionUpdate: "agent_message_chunk", content: text("anon") }),
      [{ kind: "messageChunk", role: "agent", append: text("anon") }],
    );
    assert.deepEqual(
      normalize({ sessionUpdate: "agent_message_chunk", messageId: null, content: text("anon") }),
      [{ kind: "messageChunk", role: "agent", append: text("anon") }],
    );
  });

  it("drops malformed message chunks and non-update payloads", () => {
    assert.deepEqual(normalize({ sessionUpdate: "agent_message_chunk", messageId: 4, content: text("x") }), []);
    assert.deepEqual(normalize({ sessionUpdate: "agent_message_chunk", messageId: "m", content: "text" }), []);
    assert.deepEqual(normalize({ sessionUpdate: "agent_message_chunk", content: [{ type: "text", text: "x" }] }), []);
    assert.deepEqual(normalize({ content: text("x") }), []);
    assert.deepEqual(normalize(null), []);
    assert.deepEqual(normalize("session/update"), []);
  });

  it("tool_call creates; tool_call_update never does", () => {
    const created = normalize({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Run", kind: "execute", status: "pending" });
    assert.equal(created.length, 1);
    const tool = created[0]!;
    assert.equal(tool.kind, "tool");
    if (tool.kind !== "tool") return;
    assert.equal(tool.create, true);
    assert.equal(tool.toolCallId, "t1");
    assert.deepEqual(tool.fields.title, set("Run"));
    assert.deepEqual(tool.fields.kind, set("execute"));
    assert.deepEqual(tool.fields.status, set("pending"));
    // omitted content / raw detail / locations stay untouched
    assert.deepEqual(tool.fields.content, KEEP);
    assert.deepEqual(tool.fields.rawInput, KEEP);
    assert.deepEqual(tool.fields.locations, KEEP);

    const patched = normalize({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
    assert.equal(patched.length, 1);
    const patch = patched[0]!;
    assert.equal(patch.kind, "tool");
    if (patch.kind !== "tool") return;
    assert.equal(patch.create, false);
    assert.deepEqual(patch.fields.status, set("completed"));
    assert.deepEqual(patch.fields.title, KEEP);
  });

  it("tool fields keep v1 semantics: null means unchanged, concrete replaces", () => {
    const patch = normalize({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      title: null,
      kind: null,
      status: null,
      content: null,
      locations: null,
      rawInput: null,
      rawOutput: null,
    });
    const tool = patch[0]!;
    if (tool.kind !== "tool") throw new Error("expected a tool upsert");
    assert.deepEqual(tool.fields, {
      title: KEEP,
      kind: KEEP,
      status: KEEP,
      content: KEEP,
      locations: KEEP,
      rawInput: KEEP,
      rawOutput: KEEP,
    });

    const concrete = normalize({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      content: [{ type: "content", content: text("ok") }],
      locations: [{ path: "/p", line: 2 }],
      rawInput: { cmd: "ls" },
      rawOutput: "done",
    });
    const updated = concrete[0]!;
    if (updated.kind !== "tool") throw new Error("expected a tool upsert");
    assert.deepEqual(updated.fields.content, set([{ type: "content", content: text("ok") }]));
    assert.deepEqual(updated.fields.locations, set([{ path: "/p", line: 2 }]));
    assert.deepEqual(updated.fields.rawInput, set({ cmd: "ls" }));
    assert.deepEqual(updated.fields.rawOutput, set("done"));

    // Creation quirk: `locations: null` on tool_call became `locations: []`.
    const created = normalize({ sessionUpdate: "tool_call", toolCallId: "t2", locations: null });
    const tool2 = created[0]!;
    if (tool2.kind !== "tool") throw new Error("expected a tool upsert");
    assert.deepEqual(tool2.fields.locations, set(null));
  });

  it("plan maps to a plan upsert keyed by the caller's per-turn id", () => {
    const entries = [{ content: "step", priority: "high", status: "pending" }];
    assert.deepEqual(normalize({ sessionUpdate: "plan", entries }), [{
      kind: "plan",
      plan: { type: "items", entries: set(entries), markdown: KEEP },
    }]);
    // Malformed entries stay a keep: the reducer returns null without a boundary.
    assert.deepEqual(normalize({ sessionUpdate: "plan", entries: "nope" }), [{
      kind: "plan",
      plan: { type: "items", entries: KEEP, markdown: KEEP },
    }]);
  });

  it("modes and config options both map to the options variant", () => {
    assert.deepEqual(normalize({ sessionUpdate: "current_mode_update", currentModeId: "code" }), [{
      kind: "options", configOptions: KEEP, currentModeId: set("code"),
    }]);
    assert.deepEqual(normalize({ sessionUpdate: "current_mode_update", currentModeId: null }), [{
      kind: "options", configOptions: KEEP, currentModeId: KEEP,
    }]);
    const raw = [{ type: "select", id: "mode", name: "Mode", currentValue: "ask", options: [{ value: "ask", name: "Ask" }] }];
    assert.deepEqual(normalize({ sessionUpdate: "config_option_update", configOptions: raw }), [{
      kind: "options", configOptions: set([{ id: "mode", name: "Mode", currentValue: "ask", values: [{ value: "ask", label: "Ask" }] }]), currentModeId: KEEP,
    }]);
  });

  it("usage: used/size pass through as sets; an absent cost is an explicit clear", () => {
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: 4, size: 10, cost: { amount: 1, currency: "USD" } }), [{
      kind: "usage", used: set(4), size: set(10), cost: set({ amount: 1, currency: "USD" }),
    }]);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: 4, size: 10 }), [{
      kind: "usage", used: set(4), size: set(10), cost: CLEAR,
    }]);
    // v1 never keeps: a null cost still means "no cost".
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: 4, size: 10, cost: null }), [{
      kind: "usage", used: set(4), size: set(10), cost: CLEAR,
    }]);
    // A malformed cost is "no cost" too — never a keep of the previous one.
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: 4, size: 10, cost: "x" }), [{
      kind: "usage", used: set(4), size: set(10), cost: CLEAR,
    }]);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: 4, size: 10, cost: { amount: 1 } }), [{
      kind: "usage", used: set(4), size: set(10), cost: CLEAR,
    }]);
  });

  it("session info patches only concrete values", () => {
    assert.deepEqual(normalize({ sessionUpdate: "session_info_update", title: "T", updatedAt: "2026-01-01T00:00:00Z" }), [{
      kind: "sessionInfo", title: set("T"), updatedAt: set("2026-01-01T00:00:00Z"),
    }]);
    assert.deepEqual(normalize({ sessionUpdate: "session_info_update" }), [{
      kind: "sessionInfo", title: KEEP, updatedAt: KEEP,
    }]);
  });

  it("commands are a full-list set", () => {
    const commands = [{ name: "/x", description: "X" }];
    assert.deepEqual(normalize({ sessionUpdate: "available_commands_update", availableCommands: commands }), [{
      kind: "commands", commands: set(commands),
    }]);
  });

  it("the draft subagent members carry their ops; a malformed one is dropped", () => {
    const [child] = normalize({ sessionUpdate: "subagent_update", sessionId: "kid", title: "Kid" });
    assert.ok(child?.kind === "subagent" && child.ops.childSessionId === "kid");
    const [message] = normalize({ sessionUpdate: "session_message", messageId: "m1" });
    assert.ok(message?.kind === "sessionMessage" && message.ops.messageId === "m1");
    const [chunk] = normalize({ sessionUpdate: "session_message_chunk", messageId: "m1", content: text("hi") });
    assert.ok(chunk?.kind === "sessionMessageChunk" && chunk.ops.contentBlock.type === "text");
    for (const sessionUpdate of ["subagent_update", "session_message", "session_message_chunk"]) {
      assert.deepEqual(normalize({ sessionUpdate, extra: 1 }), []);
    }
  });

  it("unknown tags become the unknown variant with their tag", () => {
    const variants = [
      "mystery_variant",
      "prompt_suggestions_update",
    ];
    for (const variant of variants) {
      const update = { sessionUpdate: variant, extra: 1 };
      const out = normalize(update);
      assert.equal(out.length, 1);
      const first = out[0]!;
      assert.equal(first.kind, "unknown");
      if (first.kind !== "unknown") continue;
      assert.equal(first.variant, variant);
      assert.equal(first.update, update, "the raw update is preserved for diagnostics");
    }
  });

  it("token_usage is dropped", () => {
    assert.deepEqual(normalize({ sessionUpdate: "token_usage", usage: { totalTokens: 3 } }), []);
  });

  it("cursor_update becomes a cursor; one without an id is dropped", () => {
    const update = { sessionUpdate: "cursor_update", cursorId: "c1", capabilities: { fork: {} } };
    assert.deepEqual(normalize(update), [{ kind: "cursor", cursor: { cursorId: "c1", capabilities: { fork: {} } } }]);
    assert.deepEqual(normalize({ sessionUpdate: "cursor_update" }), []);
  });
});
