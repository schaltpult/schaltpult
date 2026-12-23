import assert from "node:assert/strict";
import { createTimelineReducer } from "../src/timeline/reducer";
import { TOOL_TEXT_CAP } from "../src/timeline/toolContent";
import type { Envelope, TimelineItem } from "../src/timeline/types";
import { renderMarkdown } from "../src/timeline/markdown";
import { type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

const variants = { agent: "agent_message_chunk", thought: "agent_thought_chunk", user: "user_message_chunk" } as const;
const chunk = (kind: keyof typeof variants, text: string, messageId?: string | null) =>
  ({ sessionUpdate: variants[kind], ...(messageId === undefined ? {} : { messageId }), content: { type: "text", text } });
const copy = <T>(value: T): T => structuredClone(value);
const texts = (items: TimelineItem[]) => items.map(item => "text" in item ? item.text : "label" in item ? item.label : ("title" in item ? item.title : ""));
const blocks = [
  { type: "image", data: "", mimeType: "image/png" },
  { type: "audio", data: "", mimeType: "audio/wav" },
  { type: "resource_link", uri: "file:///ws/a", name: "a" },
  { type: "resource", resource: { uri: "file:///ws/a", text: "a" } },
];

describe("stream aggregation", () => {
  for (const kind of Object.keys(variants) as Array<keyof typeof variants>) {
    for (const id of [undefined, null, "", "stable"]) {
      for (const deltas of [[], [""], ["single"], ["", "ha", "ha", " ", "!", " you", "'d", "\n", "next"]]) {
        it(`${kind} preserves exact deltas ${JSON.stringify(deltas)} with ID ${String(id)}`, () => {
          const r = createTimelineReducer("c");
          const ops = deltas.map(delta => copy(r.apply(chunk(kind, delta, id))!));
          assert.equal(r.snapshot().length, deltas.length === 0 ? 0 : 1);
          assert.deepEqual(texts(r.snapshot()), deltas.length === 0 ? [] : [deltas.join("")]);
          ops.forEach((env, i) => {
            assert.equal(env.rev, i + 1);
            const item = r.snapshot()[0]!;
            // 25-01 (FIX-04): the accept-time stamp rides the item; derive it
            // from the snapshot rather than pinning a wall-clock literal.
            const expected = {
              type: kind, id: item.id, text: deltas.slice(0, i + 1).join(""),
              createdAt: item.createdAt, createdAtLabel: item.createdAtLabel,
              ...(typeof id === "string" ? { messageId: id } : {}),
            };
            const full = kind === "user" ? expected : { ...expected, html: renderMarkdown(expected.text) };
            if (i === 0) assert.deepEqual(env.op, { kind: "append", item: full });
            else assert.deepEqual(env.op, { kind: "patch", id: item.id, patch: full });
          });
        });
      }
    }
  }

  it("does not reopen A after B, or infer equivalence across identity presence changes", () => {
    const r = createTimelineReducer("c");
    const ids = ["a", "b", "a", undefined, "", null, undefined];
    ids.forEach((id, i) => r.apply(chunk("agent", String(i), id)));
    assert.deepEqual(texts(r.snapshot()), ["0", "1", "2", "3", "4", "56"]);
    assert.equal(new Set(r.snapshot().map(item => item.id)).size, 6);
  });

  it("same ID reused across kinds preserves ordered segments", () => {
    const r = createTimelineReducer("c");
    for (const kind of ["thought", "agent", "user", "agent", "thought"] as const) r.apply(chunk(kind, kind, "a"));
    assert.deepEqual(r.snapshot().map(item => item.type), ["thought", "agent", "user", "agent", "thought"]);
    assert.deepEqual(texts(r.snapshot()), ["thought", "agent", "user", "agent", "thought"]);
  });

  for (const id of [undefined, "same"]) {
    for (const block of blocks) {
      it(`keeps repeated ${block.type} in place between text with ${String(id)} ID`, () => {
        const r = createTimelineReducer("c");
        r.apply(chunk("agent", "before", id));
        r.apply({ sessionUpdate: "agent_message_chunk", messageId: id, content: block });
        r.apply({ sessionUpdate: "agent_message_chunk", messageId: id, content: block });
        r.apply(chunk("agent", "after", id));
        // 14-01: empty image data is a labeled reject (never `[image]`); the
        // other block kinds keep the generic label.
        const imageLabel = block.type === "image" ? "Image not shown — invalid base64 encoding" : `[${block.type}]`;
        assert.deepEqual(texts(r.snapshot()), ["before", imageLabel, imageLabel, "after"]);
        assert.deepEqual(r.snapshot().map(item => item.type), ["agent", "placeholder", "placeholder", "agent"]);
      });
    }
  }

  for (const boundary of [
    { sessionUpdate: "tool_call", toolCallId: "t", title: "T", kind: "execute", status: "pending" },
    { sessionUpdate: "tool_call_update", toolCallId: "missing", status: "completed" },
    { sessionUpdate: "plan", entries: [] },
  ]) {
    it(`${boundary.sessionUpdate} closes continuation even without output`, () => {
      const r = createTimelineReducer("c");
      r.apply(chunk("agent", "before", "a")); r.apply(boundary); r.apply(chunk("agent", "after", "a"));
      assert.deepEqual(texts(r.snapshot().filter(item => item.type === "agent")), ["before", "after"]);
    });
  }

  it("tool identity/status/caps survive text boundaries", () => {
    const r = createTimelineReducer("c");
    r.apply(chunk("agent", "before"));
    r.apply({ sessionUpdate: "tool_call", toolCallId: "t", title: "T", kind: "execute", status: "pending" });
    for (const [status, expected] of [["in_progress", "running"], ["failed", "failed"], ["cancelled", "cancel-requested"], ["completed", "done"]]) {
      const env = r.apply({ sessionUpdate: "tool_call_update", toolCallId: "t", status,
        content: [{ type: "content", content: { type: "text", text: "x".repeat(TOOL_TEXT_CAP + 1) } }] });
      assert.ok(env?.op.kind === "patch");
      assert.equal(env.op.patch.type, "tool");
      assert.ok("status" in env.op.patch && env.op.patch.status === expected);
      assert.ok("content" in env.op.patch && env.op.patch.content === "x".repeat(TOOL_TEXT_CAP));
    }
    r.apply(chunk("agent", "after"));
    assert.deepEqual(r.snapshot().map(item => item.type), ["agent", "tool", "agent"]);
    const tool = r.snapshot()[1]; assert.ok(tool.type === "tool"); assert.equal(tool.toolCallId, "t");
  });

  it("metadata closes the anonymous run and unknown variants are visible diagnostics", () => {
    const logs: string[] = [];
    const r = createTimelineReducer("c", { log: collectLog(line => logs.push(line)) });
    try {
      r.apply(chunk("agent", "before"));
      for (const sessionUpdate of ["available_commands_update", "current_mode_update", "config_option_update", "session_info_update", "usage_update"]) {
        assert.equal(r.apply({ sessionUpdate }), null);
      }
      // 25-02 (FIX-05): the five metadata variants split the anonymous run.
      const diagnostic = r.apply({ sessionUpdate: "future_variant" });
      assert.ok(diagnostic?.op.kind === "append");
      assert.equal(diagnostic.op.item.type, "notice");
      assert.equal((diagnostic.op.item as { text: string }).text, "Unsupported update: future_variant");
      assert.deepEqual((diagnostic.op.item as { tone?: string }).tone, "warning");
      const env = r.apply(chunk("agent", "after"));
      // Meta envelopes consume revs even when they emit no op — never pin a literal.
      assert.ok(env !== null && env.op.kind === "append" && env.rev > diagnostic.rev);
      assert.deepEqual(texts(r.snapshot()), ["before", "Unsupported update: future_variant", "after"]);
      assert.deepEqual(r.snapshot().map((item) => item.type), ["agent", "notice", "agent"]);
      assert.ok(logs.some(line => line.includes("future_variant")));
    } finally { /* nothing to restore — log is injected */ }
  });

  it("malformed chunks neither mutate text nor infer boundaries", () => {
    const r = createTimelineReducer("c"); r.apply(chunk("agent", "before", "a"));
    for (const invalid of [null, [], {}, { sessionUpdate: 1 },
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: 42 } },
      { ...chunk("agent", "bad"), messageId: 42 },
      { sessionUpdate: "agent_message_chunk" },
      { sessionUpdate: "agent_message_chunk", content: { type: "future_content" } },
      { sessionUpdate: "agent_message_chunk", content: [] },
    ]) {
      assert.doesNotThrow(() => assert.equal(r.apply(invalid), null), "malformed input must be ignored without a renderer crash");
    }
    assert.equal(r.apply(chunk("agent", "after", "a"))?.rev, 2);
    assert.deepEqual(texts(r.snapshot()), ["beforeafter"]);
  });

  for (const deltas of [["*em", "phasis*"], ["[link](https://", "example.com)"], ["```js\n", "const x = 1;", "\n```"], ["one\n", "\ntwo"], ["<scr", "ipt>alert(1)</script>", " [x](java", "script:alert(1))"]]) {
    it(`renders split Markdown from accumulated source ${JSON.stringify(deltas)}`, () => {
      const r = createTimelineReducer("c");
      deltas.forEach(delta => r.apply(chunk("agent", delta)));
      const item = r.snapshot()[0]; assert.ok(item.type === "agent");
      assert.equal(item.text, deltas.join("")); assert.equal(item.html, renderMarkdown(deltas.join("")));
      assert.ok(!item.html.includes("<script")); assert.ok(!item.html.includes('href="javascript:'));
    });
  }

  it("boundary emits nothing, retains tools/sequence/revisions, and replayed ops reconstruct the semantic oracle", () => {
    const events = [chunk("agent", "ha", null), chunk("agent", "ha"), "boundary", chunk("agent", "after"),
      { sessionUpdate: "tool_call", toolCallId: "t", title: "T", kind: "other", status: "pending" },
      "boundary", { sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed" }, chunk("thought", "think"), chunk("thought", "ing")];
    function replay() {
      // 25-01 (FIX-04): two runs must share one clock to be comparable.
      const r = createTimelineReducer("c", { now: () => 1_760_000_000_000 }); const ops: Envelope[] = [];
      for (const event of events) {
        if (event === "boundary") { const before = r.snapshot(); assert.equal(r.boundary(), undefined); assert.deepEqual(r.snapshot(), before); }
        else { const env = r.apply(event); if (env) ops.push(copy(env)); }
      }
      return { ops, snapshot: r.snapshot() };
    }
    const live = replay(); assert.deepEqual(replay(), live);
    assert.deepEqual(texts(live.snapshot), ["haha", "after", "T", "thinking"]);
    assert.deepEqual(live.ops.map(env => env.rev), [1, 2, 3, 4, 5, 6, 7]);
    const restored: TimelineItem[] = [];
    for (const { op } of live.ops) {
      if (op.kind === "append") restored.push(copy(op.item));
      else if (op.kind !== "patch") continue; // usage/meta carry no row (04-05)
      else { const item = restored.find(item => item.id === op.id); assert.ok(item); Object.assign(item, op.patch); }
    }
    assert.deepEqual(restored, live.snapshot);
  });
});
