// Extracted from ./timeline.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import assert from "node:assert/strict";
import { createTimelineReducer } from "../src/timeline/reducer";

interface Update {
  sessionUpdate: string;
  [key: string]: unknown;
}

const text = (t: string) => ({ type: "text", text: t });
/** 25-01 (FIX-04): accept-time identity is host clock — inject one for determinism. */
const FIXED_NOW = 1_760_000_000_000;

/** Recorded stream covering the main variant classes (golden-timeline fixture). */
const GOLDEN_STREAM: Update[] = [
  { sessionUpdate: "user_message_chunk", messageId: "u1", content: text("hello") },
  { sessionUpdate: "agent_message_chunk", messageId: "a1", content: text("```js\nfoo") },
  { sessionUpdate: "agent_message_chunk", messageId: "a1", content: text("bar\n``` done") },
  { sessionUpdate: "agent_thought_chunk", content: text("thinking...") },
  { sessionUpdate: "tool_call", toolCallId: "t1", title: "Run tests", kind: "execute", status: "pending" },
  { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "in_progress" },
  { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: text("ok") }] },
  { sessionUpdate: "plan", entries: [{ content: "step", priority: "high", status: "pending" }] },
  { sessionUpdate: "usage_update", used: 100, size: 200 },
];

function reduceLive(stream: Update[]): { ops: string[]; snapshot: unknown[] } {
  const r = createTimelineReducer("chat-1", { now: () => FIXED_NOW });
  const ops: string[] = [];
  for (const u of stream) {
    const env = r.apply(u);
    if (env) ops.push(JSON.stringify(env));
  }
  return { ops, snapshot: r.snapshot() };
}

describe("timeline reducer", () => {
  it("golden timeline: replaying the recorded stream yields a byte-identical op sequence", () => {
    const live = reduceLive(GOLDEN_STREAM);
    assert.ok(live.ops.length >= 5, `expected several ops, got ${live.ops.length}`);
    const replay = reduceLive(GOLDEN_STREAM);
    assert.deepEqual(replay.ops, live.ops);
    assert.deepEqual(JSON.stringify(replay.snapshot), JSON.stringify(live.snapshot));
  });

  it("unknown sessionUpdate variants are logged and surfaced, and never settle anything", () => {
    const logs: string[] = [];
    const r = createTimelineReducer("c", { log: (line) => logs.push(line) });
    r.apply({ sessionUpdate: "user_message_chunk", messageId: "u", content: text("hi") });
    const before = (r.snapshot() as unknown[]).length;
    const env = r.apply({ sessionUpdate: "mystery_variant" });
    assert.ok(env && env.op.kind === "append", "the diagnostic is a visible append");
    assert.equal(env.op.item.type, "notice");
    assert.equal((env.op.item as { text: string }).text, "Unsupported update: mystery_variant");
    assert.equal((r.snapshot() as unknown[]).length, before + 1, "one diagnostic row added");
    assert.ok(logs.some((l) => l.includes("mystery_variant")), "unknown variant is logged");
    // Never settles the turn: the next agent chunk still starts a fresh row.
    const next = r.apply({ sessionUpdate: "agent_message_chunk", messageId: "a", content: text("next") });
    assert.ok(next && next.op.kind === "append", "turn state is untouched by the diagnostic");
  });
});

// 14-01 (IMG-02/IMG-05): agent-sent image blocks cross the agent→host trust
// boundary — the declared mime is never trusted, caps run before decode, and
// every reject is a labeled row, never a silent drop.
describe("timeline reducer image ingress (14-01 IMG-02/IMG-05)", () => {
  const PNG_1X1_B64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const PNG_1X1_BYTES = Buffer.from(PNG_1X1_B64, "base64");

  /** A syntactically valid PNG (signature + IHDR with 1x1 dims) padded to n bytes. */
  const paddedPng = (n: number): Buffer => {
    const png = Buffer.alloc(n);
    PNG_1X1_BYTES.copy(png, 0);
    png.fill(0x41, PNG_1X1_BYTES.length);
    return png;
  };

  const applyImage = (r: ReturnType<typeof createTimelineReducer>, data: unknown, id = "i1") =>
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: id, content: { type: "image", data } });

  it("reject: URL-safe base64 chars are not canonical — invalid-base64 with the pinned label", () => {
    const r = createTimelineReducer("c");
    const env = applyImage(r, PNG_1X1_B64.replace(/A/g, "-"));
    const item = env?.op.kind === "append" ? (env.op.item as unknown as Record<string, unknown>) : undefined;
    assert.equal(item?.type, "placeholder");
    assert.equal(item?.reason, "invalid-base64");
    assert.equal(item?.label, "Image not shown — invalid base64 encoding");
  });

  it("reject variants: missing padding and embedded whitespace both reject invalid-base64", () => {
    for (const data of [PNG_1X1_B64.slice(0, -1), PNG_1X1_B64.slice(0, 20) + "\n" + PNG_1X1_B64.slice(20)]) {
      const r = createTimelineReducer("c");
      const env = applyImage(r, data);
      const item = env?.op.kind === "append" ? (env.op.item as unknown as Record<string, unknown>) : undefined;
      assert.equal(item?.type, "placeholder");
      assert.equal(item?.reason, "invalid-base64");
      assert.equal(item?.label, "Image not shown — invalid base64 encoding");
    }
  });

  it("empty edge: missing or empty data rejects with reason 'empty' folding to the invalid-base64 label", () => {
    for (const data of [undefined, ""]) {
      const r = createTimelineReducer("c");
      const env = applyImage(r, data);
      const item = env?.op.kind === "append" ? (env.op.item as unknown as Record<string, unknown>) : undefined;
      assert.equal(item?.type, "placeholder");
      assert.equal(item?.reason, "empty");
      assert.equal(item?.label, "Image not shown — invalid base64 encoding");
    }
  });

  it("oversize-bytes label formats the decimal size (3.4 MB pinned example)", () => {
    const r = createTimelineReducer("c");
    const env = applyImage(r, paddedPng(3_400_000).toString("base64"));
    const item = env?.op.kind === "append" ? (env.op.item as unknown as Record<string, unknown>) : undefined;
    assert.equal(item?.reason, "oversize-bytes");
    assert.equal(item?.label, "Image not shown — 3.4 MB exceeds the 2 MiB per-image limit");
  });

  it("byte boundary: exactly 2,097,152 decoded bytes passes; 2,097,153 rejects oversize-bytes", () => {
    const ok = createTimelineReducer("c");
    const okEnv = applyImage(ok, paddedPng(2_097_152).toString("base64"));
    const okItem = okEnv?.op.kind === "append" ? (okEnv.op.item as unknown as Record<string, unknown>) : undefined;
    assert.equal(okItem?.type, "image", "2 MiB exactly is accepted");
    assert.equal(okItem?.size, 2_097_152);

    const over = createTimelineReducer("c");
    const overEnv = applyImage(over, paddedPng(2_097_153).toString("base64"));
    const overItem = overEnv?.op.kind === "append" ? (overEnv.op.item as unknown as Record<string, unknown>) : undefined;
    assert.equal(overItem?.type, "placeholder");
    assert.equal(overItem?.reason, "oversize-bytes");
  });
});
