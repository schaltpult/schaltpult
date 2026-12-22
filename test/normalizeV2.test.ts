// V3: the pure v2 → normalized adapter. Every v2 session/update variant maps
// onto the protocol-neutral model with v2's explicit three-state patch rules
// (omitted = keep, null = clear, value = replace) and required-ID guards.

import assert from "node:assert/strict";
import {
  CLEAR,
  KEEP,
  set,
  type NormalizedContentBlock,
  type NormalizedUpdate,
} from "../src/protocol/normalized.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";

const text = (value: string) => ({ type: "text", text: value });
const normalize = (update: unknown): NormalizedUpdate[] => normalizeV2Update(update);

function first(out: NormalizedUpdate[]): NormalizedUpdate {
  assert.equal(out.length, 1, "expected exactly one normalized update");
  return out[0]!;
}

function toolOf(out: NormalizedUpdate[]) {
  const update = first(out);
  assert.equal(update.kind, "tool");
  if (update.kind !== "tool") throw new Error("unreachable");
  return update;
}

describe("normalizeV2Update", () => {
  it("maps whole-message upserts with a three-state content patch", () => {
    for (const [variant, role] of [
      ["user_message", "user"],
      ["agent_message", "agent"],
      ["agent_thought", "thought"],
    ] as const) {
      assert.deepEqual(normalize({ sessionUpdate: variant, messageId: "m1", content: [text("hi")] }), [{
        kind: "message", role, messageId: "m1", content: set([text("hi")]),
      }]);
      assert.deepEqual(normalize({ sessionUpdate: variant, messageId: "m1" }), [{
        kind: "message", role, messageId: "m1", content: KEEP,
      }]);
      assert.deepEqual(normalize({ sessionUpdate: variant, messageId: "m1", content: null }), [{
        kind: "message", role, messageId: "m1", content: CLEAR,
      }]);
      assert.deepEqual(normalize({ sessionUpdate: variant, messageId: "m1", content: [] }), [{
        kind: "message", role, messageId: "m1", content: CLEAR,
      }]);
    }
  });

  it("filters malformed content blocks and treats an empty result as clear", () => {
    assert.deepEqual(
      normalize({
        sessionUpdate: "agent_message",
        messageId: "m1",
        content: [text("ok"), null, 42, { type: 3 }, { no: "type" }],
      }),
      [{ kind: "message", role: "agent", messageId: "m1", content: set([text("ok")]) }],
    );
    assert.deepEqual(
      normalize({ sessionUpdate: "agent_message", messageId: "m1", content: [{ no: "type" }] }),
      [{ kind: "message", role: "agent", messageId: "m1", content: CLEAR }],
    );
    // Optional field with a wrong wire type salvages as omitted (mirror DOE).
    assert.deepEqual(
      normalize({ sessionUpdate: "agent_message", messageId: "m1", content: "nope" }),
      [{ kind: "message", role: "agent", messageId: "m1", content: KEEP }],
    );
  });

  it("applies set → chunk → set in receive order ([A]+B=[A,B]; [C]=[C])", () => {
    const A = text("A");
    const B = text("B");
    const C = text("C");
    let content: readonly NormalizedContentBlock[] = [];
    const apply = (raw: unknown) => {
      for (const update of normalize(raw)) {
        if (update.kind === "message") {
          content = update.content.kind === "set"
            ? update.content.value
            : update.content.kind === "clear" ? [] : content;
        } else if (update.kind === "messageChunk") {
          content = [...content, update.append];
        }
      }
      return content;
    };
    assert.deepEqual(apply({ sessionUpdate: "agent_message", messageId: "m1", content: [A] }), [A]);
    assert.deepEqual(apply({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: B }), [A, B]);
    assert.deepEqual(apply({ sessionUpdate: "agent_message", messageId: "m1", content: [C] }), [C]);
    assert.deepEqual(apply({ sessionUpdate: "agent_message", messageId: "m1", content: null }), []);
  });

  it("maps the three chunk variants; messageId is required", () => {
    for (const [variant, role] of [
      ["user_message_chunk", "user"],
      ["agent_message_chunk", "agent"],
      ["agent_thought_chunk", "thought"],
    ] as const) {
      assert.deepEqual(
        normalize({ sessionUpdate: variant, messageId: "m1", content: text("hi") }),
        [{ kind: "messageChunk", role, messageId: "m1", append: text("hi") }],
      );
      const dropped = normalize({ sessionUpdate: variant, content: text("hi") });
      assert.deepEqual(dropped, []);
      assert.deepEqual(normalize({ sessionUpdate: variant, messageId: null, content: text("hi") }), []);
      assert.deepEqual(normalize({ sessionUpdate: variant, messageId: "m1", content: "text" }), []);
    }
  });

  it("drops a malformed known variant", () => {
    assert.deepEqual(normalize({ sessionUpdate: "agent_message" }), []);
    assert.deepEqual(normalize({ sessionUpdate: "state_update", state: 4 }), []);
    assert.deepEqual(normalize({ sessionUpdate: "tool_call_update", toolCallId: "" }), []);
    assert.deepEqual(normalize({ sessionUpdate: "terminal_output_chunk", terminalId: "t" }), []);
  });

  it("tool_call_update is a tri-state upsert whose first sighting creates", () => {
    const created = toolOf(normalize({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      title: "Run",
      name: "exec",
      kind: "execute",
      status: "pending",
      content: [{ type: "content", content: text("ok") }],
      locations: [{ path: "/p", line: 2 }],
      rawInput: { cmd: "ls" },
      rawOutput: "done",
    }));
    assert.equal(created.create, true);
    assert.equal(created.toolCallId, "t1");
    assert.deepEqual(created.fields, {
      title: set("Run"),
      name: set("exec"),
      kind: set("execute"),
      status: set("pending"),
      content: set([{ type: "content", content: text("ok") }]),
      locations: set([{ path: "/p", line: 2 }]),
      rawInput: set({ cmd: "ls" }),
      rawOutput: set("done"),
    });

    const omitted = toolOf(normalize({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" }));
    assert.deepEqual(omitted.fields, {
      title: KEEP, name: KEEP, kind: KEEP, status: set("completed"),
      content: KEEP, locations: KEEP, rawInput: KEEP, rawOutput: KEEP,
    });

    const cleared = toolOf(normalize({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      title: null, name: null, kind: null, status: null,
      content: null, locations: null, rawInput: null, rawOutput: null,
    }));
    assert.deepEqual(cleared.fields, {
      title: CLEAR, name: CLEAR, kind: CLEAR, status: CLEAR,
      content: CLEAR, locations: CLEAR, rawInput: CLEAR, rawOutput: CLEAR,
    });

    // Empty collections clear the collection.
    const empty = toolOf(normalize({ sessionUpdate: "tool_call_update", toolCallId: "t1", content: [], locations: [] }));
    assert.deepEqual(empty.fields.content, CLEAR);
    assert.deepEqual(empty.fields.locations, CLEAR);

    // Optional malformed fields salvage as keep.
    const malformed = toolOf(normalize({ sessionUpdate: "tool_call_update", toolCallId: "t1", title: 7, content: "x" }));
    assert.deepEqual(malformed.fields.title, KEEP);
    assert.deepEqual(malformed.fields.content, KEEP);
  });

  it("tool_call_content_chunk appends one content item", () => {
    assert.deepEqual(
      normalize({
        sessionUpdate: "tool_call_content_chunk",
        toolCallId: "t1",
        content: { type: "content", content: text("Checked syntax...") },
      }),
      [{
        kind: "toolContentChunk",
        toolCallId: "t1",
        append: { type: "content", content: text("Checked syntax...") },
      }],
    );
    assert.deepEqual(normalize({ sessionUpdate: "tool_call_content_chunk", content: { type: "content", content: text("x") } }), []);
    assert.deepEqual(normalize({ sessionUpdate: "tool_call_content_chunk", toolCallId: "t1", content: "x" }), []);
  });

  it("maps v2 diffs: structured changes plus optional git_patch text", () => {
    const patch = { format: "git_patch", text: "@@ -1 +1 @@\n-a\n+b\n" };
    const modify = toolOf(normalize({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      content: [{
        type: "diff",
        changes: [{ operation: "modify", path: "/home/user/project/a.txt", fileType: "text", mimeType: "text/plain" }],
        patch,
      }],
    }));
    assert.deepEqual(modify.fields.content, set([{
      type: "diff",
      changes: [{ operation: "modify", path: "/home/user/project/a.txt", fileType: "text", mimeType: "text/plain" }],
      patch,
      diff: {
        kind: "structured",
        changes: [{ operation: "modify", path: "/home/user/project/a.txt", fileType: "text", mimeType: "text/plain" }],
        patch,
      },
    }]));

    const move = toolOf(normalize({
      sessionUpdate: "tool_call_update",
      toolCallId: "t2",
      content: [{
        type: "diff",
        changes: [{ operation: "move", oldPath: "/home/user/project/old.ts", path: "/home/user/project/new.ts" }],
      }],
    }));
    const moveContent = move.fields.content;
    assert.equal(moveContent.kind, "set");
    if (moveContent.kind !== "set") throw new Error("unreachable");
    const moveDiff = moveContent.value[0]!.diff;
    assert.deepEqual(moveDiff, {
      kind: "structured",
      changes: [{ operation: "move", oldPath: "/home/user/project/old.ts", path: "/home/user/project/new.ts" }],
    });

    // A patch-less binary diff is valid; clients render the changes only.
    const binary = toolOf(normalize({
      sessionUpdate: "tool_call_update",
      toolCallId: "t3",
      content: [{
        type: "diff",
        changes: [{ operation: "modify", path: "/home/user/project/logo.png", fileType: "binary", mimeType: "image/png" }],
      }],
    }));
    const binaryContent = binary.fields.content;
    assert.equal(binaryContent.kind, "set");
    if (binaryContent.kind !== "set") throw new Error("unreachable");
    assert.deepEqual(binaryContent.value[0]!.diff, {
      kind: "structured",
      changes: [{ operation: "modify", path: "/home/user/project/logo.png", fileType: "binary", mimeType: "image/png" }],
    });

    // Malformed changes are skipped; a diff with no usable change is dropped.
    const partial = toolOf(normalize({
      sessionUpdate: "tool_call_update",
      toolCallId: "t4",
      content: [{
        type: "diff",
        changes: [{ operation: "modify" }, { operation: "add", path: "/a" }, { operation: "move", path: "/b" }],
      }],
    }));
    const partialContent = partial.fields.content;
    assert.equal(partialContent.kind, "set");
    if (partialContent.kind !== "set") throw new Error("unreachable");
    assert.deepEqual(partialContent.value[0]!.diff, {
      kind: "structured",
      changes: [{ operation: "add", path: "/a" }],
    });

    const unusable = toolOf(normalize({
      sessionUpdate: "tool_call_update",
      toolCallId: "t5",
      content: [{ type: "diff", changes: [{ operation: "modify" }] }],
    }));
    assert.deepEqual(unusable.fields.content, CLEAR);

    // A custom operation keeps its raw payload for generic display.
    const custom = toolOf(normalize({
      sessionUpdate: "tool_call_update",
      toolCallId: "t6",
      content: [{
        type: "diff",
        changes: [{ operation: "_com.example/link", path: "/a", extra: 1 }],
      }],
    }));
    const customContent = custom.fields.content;
    assert.equal(customContent.kind, "set");
    if (customContent.kind !== "set") throw new Error("unreachable");
    assert.deepEqual(customContent.value[0]!.diff, {
      kind: "structured",
      changes: [{ operation: "_com.example/link", path: "/a", raw: { operation: "_com.example/link", path: "/a", extra: 1 } }],
    });
  });

  it("plans are keyed by planId; items and markdown replace the whole plan", () => {
    const entries = [{ content: "step", priority: "high", status: "pending" }];
    const resolved = [{ content: "step", status: "pending", priority: "high", statusKnown: true, priorityKnown: true }];
    assert.deepEqual(normalize({ sessionUpdate: "plan_update", plan: { type: "items", planId: "plan-1", entries } }), [{
      kind: "plan",
      plan: { planId: "plan-1", type: "items", entries: set(resolved), markdown: CLEAR, agentOwned: true },
    }]);
    assert.deepEqual(normalize({
      sessionUpdate: "plan_update",
      plan: { type: "items", planId: "plan-1", entries: [] },
    }), [{
      kind: "plan",
      plan: { planId: "plan-1", type: "items", entries: set([]), markdown: CLEAR, agentOwned: true },
    }]);
    assert.deepEqual(normalize({
      sessionUpdate: "plan_update",
      plan: { type: "markdown", planId: "plan-2", content: "# Plan" },
    }), [{
      kind: "plan",
      plan: { planId: "plan-2", type: "markdown", entries: CLEAR, markdown: set("# Plan"), agentOwned: true },
    }]);

    const customPlan = { type: "_com.example/tree", planId: "plan-3", nodes: [1, 2] };
    assert.deepEqual(normalize({ sessionUpdate: "plan_update", plan: customPlan }), [{
      kind: "plan",
      plan: { planId: "plan-3", type: "_com.example/tree", entries: CLEAR, markdown: CLEAR, agentOwned: true, raw: customPlan },
    }]);

    assert.deepEqual(normalize({ sessionUpdate: "plan_removed", planId: "plan-1" }), [
      { kind: "planRemoved", planId: "plan-1" },
    ]);
    assert.deepEqual(normalize({ sessionUpdate: "plan_removed" }), []);
    assert.deepEqual(normalize({ sessionUpdate: "plan_update", plan: { type: "items", entries } }), []);
    assert.deepEqual(normalize({ sessionUpdate: "plan_update", plan: { type: "items", planId: "p" } }), []);
    assert.deepEqual(normalize({ sessionUpdate: "plan_update", plan: { type: "markdown", planId: "p" } }), []);
  });

  it("state_update is foreground state; stop reasons are read leniently", () => {
    assert.deepEqual(normalize({ sessionUpdate: "state_update", state: "running" }), [
      { kind: "foregroundState", state: "running" },
    ]);
    assert.deepEqual(normalize({ sessionUpdate: "state_update", state: "unknown" }), [
      { kind: "foregroundState", state: "unknown" },
    ]);
    // An unknown stop reason is kept; the state still applies.
    assert.deepEqual(normalize({ sessionUpdate: "state_update", state: "idle", stopReason: "future_reason" }), [
      { kind: "foregroundState", state: "idle", stopReason: "future_reason" },
    ]);
    // Missing / null / non-string stopReason = no stop reason.
    for (const stopReason of [undefined, null, 7, { kind: "x" }]) {
      assert.deepEqual(normalize({ sessionUpdate: "state_update", state: "idle", stopReason }), [
        { kind: "foregroundState", state: "idle" },
      ]);
    }
    assert.deepEqual(normalize({
      sessionUpdate: "state_update",
      state: "idle",
      error: { code: -32000, message: "boom" },
      background: [],
    }), [{
      kind: "foregroundState",
      state: "idle",
      error: { code: -32000, message: "boom" },
      background: [],
    }]);
    assert.deepEqual(normalize({ sessionUpdate: "state_update", state: "idle", background: "nope" }), [
      { kind: "foregroundState", state: "idle" },
    ]);
  });

  it("replay_complete becomes its own signal", () => {
    assert.deepEqual(normalize({ sessionUpdate: "replay_complete" }), [{ kind: "replayComplete" }]);
  });

  it("terminal updates patch; output stays raw base64 and chunks are not decoded", () => {
    const out = first(normalize({
      sessionUpdate: "terminal_update",
      terminalId: "term_001",
      command: "cargo test",
      cwd: "/workspace/project",
      size: { cols: 120, rows: 40 },
      output: { data: "cnVubmluZyAxMjMgdGVzdHMNCg==" },
      exitStatus: { exitCode: 0, signal: null },
    }));
    assert.equal(out.kind, "terminal");
    if (out.kind !== "terminal") throw new Error("unreachable");
    assert.equal(out.terminalId, "term_001");
    assert.deepEqual(out.fields, {
      command: set("cargo test"),
      cwd: set("/workspace/project"),
      size: set({ cols: 120, rows: 40 }),
      output: set("cnVubmluZyAxMjMgdGVzdHMNCg=="),
      exitStatus: set({ exitCode: 0, signal: null }),
    });

    const cleared = first(normalize({
      sessionUpdate: "terminal_update",
      terminalId: "term_001",
      command: null, cwd: null, size: null, output: null, exitStatus: null,
    }));
    if (cleared.kind !== "terminal") throw new Error("unreachable");
    assert.deepEqual(cleared.fields, {
      command: CLEAR, cwd: CLEAR, size: CLEAR, output: CLEAR, exitStatus: CLEAR,
    });

    const malformed = first(normalize({
      sessionUpdate: "terminal_update",
      terminalId: "term_001",
      command: 4,
      size: { cols: 0, rows: 40 },
      output: { data: 7 },
      exitStatus: { exitCode: "0" },
    }));
    if (malformed.kind !== "terminal") throw new Error("unreachable");
    assert.deepEqual(malformed.fields, {
      command: KEEP, cwd: KEEP, size: KEEP, output: KEEP, exitStatus: KEEP,
    });

    assert.deepEqual(normalize({ sessionUpdate: "terminal_output_chunk", terminalId: "term_001", data: "cGFzc2VkDQo=" }), [
      { kind: "terminalChunk", terminalId: "term_001", data: "cGFzc2VkDQo=" },
    ]);
    assert.deepEqual(normalize({ sessionUpdate: "terminal_output_chunk", terminalId: "term_001" }), []);
    assert.deepEqual(normalize({ sessionUpdate: "terminal_output_chunk", terminalId: "term_001", data: 7 }), []);
    assert.deepEqual(normalize({ sessionUpdate: "terminal_update", command: "x" }), []);
  });

  it("available_commands_update keeps every well-formed type and marks non-command ones", () => {
    const command = { type: "command", name: "web", description: "Search" };
    assert.deepEqual(normalize({ sessionUpdate: "available_commands_update", availableCommands: [command] }), [
      { kind: "commands", commands: set([command]) },
    ]);

    const skill = { type: "skill", name: "review", description: "Review code", path: "/skills/review" };
    const custom = { type: "_com.example/widget", name: "widget", description: "Custom" };
    const parsed = first(normalize({
      sessionUpdate: "available_commands_update",
      availableCommands: [command, skill, custom],
    }));
    assert.equal(parsed.kind, "commands");
    if (parsed.kind !== "commands") throw new Error("unreachable");
    assert.deepEqual(parsed.commands, set([command, skill, custom]));
    assert.deepEqual(parsed.otherTypes, ["skill", "_com.example/widget"]);

    // Malformed entries are skipped like the mirror's skip-invalid-items slot.
    const malformed = first(normalize({
      sessionUpdate: "available_commands_update",
      availableCommands: [
        command,
        { name: "no-type", description: "x" },
        42,
        { type: "command", description: "no name" },
        { type: "command", name: "hintless", description: "x", input: { type: "text" } },
      ],
    }));
    if (malformed.kind !== "commands") throw new Error("unreachable");
    assert.deepEqual(malformed.commands, set([command]));

    assert.deepEqual(normalize({ sessionUpdate: "available_commands_update", availableCommands: "nope" }), []);
  });

  it("config_option_update replaces the option list and never invents modes", () => {
    const configOptions = [{ configId: "mode", name: "Mode", type: "select", currentValue: "code", options: [{ value: "code", name: "Code" }] }];
    assert.deepEqual(normalize({ sessionUpdate: "config_option_update", configOptions }), [
      { kind: "options", configOptions: set(configOptions), currentModeId: KEEP },
    ]);
    assert.deepEqual(normalize({ sessionUpdate: "config_option_update", configOptions: null }), []);
  });

  it("usage fields are patches; used/size are non-negative integers when present", () => {
    const cost = { amount: 0.045, currency: "USD" };
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: 4, size: 10, cost }), [
      { kind: "usage", used: set(4), size: set(10), cost: set(cost) },
    ]);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: 4, size: 10 }), [
      { kind: "usage", used: set(4), size: set(10), cost: KEEP },
    ]);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: 4, size: 10, cost: null }), [
      { kind: "usage", used: set(4), size: set(10), cost: CLEAR },
    ]);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: 4, size: 10, cost: "x" }), [
      { kind: "usage", used: set(4), size: set(10), cost: KEEP },
    ]);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: "4", size: 10 }), []);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: 4, size: 10.5 }), []);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: -1, size: 10 }), []);
  });

  it("usage: an omitted used/size keeps, null clears, and a cost-only update passes through", () => {
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: 7 }), [
      { kind: "usage", used: set(7), size: KEEP, cost: KEEP },
    ]);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", size: 200 }), [
      { kind: "usage", used: KEEP, size: set(200), cost: KEEP },
    ]);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: null, size: null }), [
      { kind: "usage", used: CLEAR, size: CLEAR, cost: KEEP },
    ]);
    const cost = { amount: 0.3, currency: "USD" };
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", cost }), [
      { kind: "usage", used: KEEP, size: KEEP, cost: set(cost) },
    ]);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update" }), [
      { kind: "usage", used: KEEP, size: KEEP, cost: KEEP },
    ]);
  });

  it("usage: a malformed present used/size drops the whole update, even beside a valid cost", () => {
    const cost = { amount: 0.3, currency: "USD" };
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", cost, used: "4" }), []);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", cost, size: -1 }), []);
    assert.deepEqual(normalize({ sessionUpdate: "usage_update", used: 1, size: 1.5 }), []);
  });

  it("session info fields patch individually", () => {
    assert.deepEqual(normalize({ sessionUpdate: "session_info_update", title: "T", updatedAt: "2026-01-01T00:00:00Z" }), [{
      kind: "sessionInfo", title: set("T"), updatedAt: set("2026-01-01T00:00:00Z"),
    }]);
    assert.deepEqual(normalize({ sessionUpdate: "session_info_update", title: null }), [{
      kind: "sessionInfo", title: CLEAR, updatedAt: KEEP,
    }]);
    assert.deepEqual(normalize({ sessionUpdate: "session_info_update" }), [{
      kind: "sessionInfo", title: KEEP, updatedAt: KEEP,
    }]);
  });

  it("notice, compaction, subagent and session messages keep their raw payloads", () => {
    const notice = { sessionUpdate: "notice", severity: "warning", title: "Careful", description: "x" };
    assert.deepEqual(normalize(notice), [{ kind: "notice", notice }]);
    assert.deepEqual(normalize({ sessionUpdate: "notice", severity: "warning" }), []);
    assert.deepEqual(normalize({ sessionUpdate: "notice", title: "Careful" }), []);

    const compaction = { sessionUpdate: "compaction_update", compactionId: "cmp_001", status: "in_progress" };
    assert.deepEqual(normalize(compaction), [{ kind: "compaction", compaction }]);
    const summary = { sessionUpdate: "compaction_summary_chunk", compactionId: "cmp_001", content: text("x") };
    assert.deepEqual(normalize(summary), [{ kind: "compaction", compaction: summary }]);
    assert.deepEqual(normalize({ sessionUpdate: "compaction_update", status: "in_progress" }), []);
    assert.deepEqual(normalize({ sessionUpdate: "compaction_summary_chunk", compactionId: "cmp_001" }), []);

    const child = { sessionUpdate: "subagent_update", sessionId: "sess_child_1", title: "Explore" };
    assert.deepEqual(normalize(child), [{ kind: "subagent", update: child }]);
    assert.deepEqual(normalize({ sessionUpdate: "subagent_update", title: "Explore" }), []);

    const message = { sessionUpdate: "session_message", messageId: "msg_x1", content: [text("hi")] };
    assert.deepEqual(normalize(message), [{ kind: "sessionMessage", update: message }]);
    const messageChunk = { sessionUpdate: "session_message_chunk", messageId: "msg_x1", content: text("hi") };
    assert.deepEqual(normalize(messageChunk), [{ kind: "sessionMessage", update: messageChunk }]);
    assert.deepEqual(normalize({ sessionUpdate: "session_message_chunk", messageId: "msg_x1" }), []);
    assert.deepEqual(normalize({ sessionUpdate: "session_message", content: [] }), []);
  });

  it("session_rewound becomes a rewind to its cursor; one without an id is dropped", () => {
    assert.deepEqual(normalize({ sessionUpdate: "session_rewound", cursorId: "c1" }), [{ kind: "rewound", cursorId: "c1" }]);
    assert.deepEqual(normalize({ sessionUpdate: "session_rewound" }), []);
  });

  it("cursor_update becomes a cursor with the raw update; one without an id is dropped", () => {
    const update = { sessionUpdate: "cursor_update", cursorId: "c1", capabilities: { fork: {} } };
    assert.deepEqual(normalize(update), [{ kind: "cursor", update }]);
    assert.deepEqual(normalize({ sessionUpdate: "cursor_update" }), []);
  });

  it("unknown and custom variants become the unknown variant with the raw update", () => {
    for (const variant of ["mystery_variant", "_com.example/widget", "prompt_suggestions_update"]) {
      const update = { sessionUpdate: variant, extra: 1 };
      assert.deepEqual(normalize(update), [{ kind: "unknown", variant, update }]);
    }
    assert.deepEqual(normalize({ extra: 1 }), []);
    assert.deepEqual(normalize(null), []);
    assert.deepEqual(normalize("session/update"), []);
  });
});
