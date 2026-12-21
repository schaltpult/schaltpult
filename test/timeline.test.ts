import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createTimelineReducer } from "../src/timeline/reducer";
import type { Envelope } from "../src/timeline/types";
import { MAX_IMAGE_BASE64_CHARS } from "../src/timeline/imageIngress.js";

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

describe("timeline reducer", () => {

  it("every op carries the {chatId, rev} envelope with a monotonic rev", () => {
    const r = createTimelineReducer("chat-9");
    const envs = GOLDEN_STREAM.map((u) => r.apply(u)).filter((e): e is Envelope => e !== null);
    let prev = 0;
    for (const env of envs) {
      assert.equal(env.chatId, "chat-9");
      assert.ok(env.rev > prev, `rev ${env.rev} must exceed ${prev}`);
      prev = env.rev;
    }
  });

  it("merges every chunk in arrival order, including repeated equal text", () => {
    const r = createTimelineReducer("c");
    const chunk = { sessionUpdate: "agent_message_chunk", messageId: "m1", content: text("A") };
    const e1 = r.apply(chunk);
    assert.ok(e1 && e1.op.kind === "append", "first chunk appends");
    const e2 = r.apply({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: text("B") });
    assert.ok(e2 && e2.op.kind === "patch", "second chunk patches the same item");
    const e3 = r.apply(chunk);
    assert.ok(e3 && e3.op.kind === "patch", "third delta patches in arrival order");
    assert.deepEqual([e1.rev, e2.rev, e3.rev], [1, 2, 3]);
    const items = r.snapshot() as Array<{ type: string; text?: string }>;
    const msgs = items.filter((i) => i.type === "agent");
    assert.equal(msgs.length, 1, "no duplicate row for a seen messageId");
    assert.equal(msgs[0]?.text, "ABA");
    // a different messageId starts a new row, never fuses adjacent messages
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: "m2", content: text("C") });
    assert.equal((r.snapshot() as Array<{ type: string }>).filter((i) => i.type === "agent").length, 2);
  });

  it("fence-closing: an unclosed code fence renders closed and continues correctly next chunk", () => {
    // identity renderer so the op's html field is exactly the fence-closed text
    const r = createTimelineReducer("c", { render: (t) => t });
    const e1 = r.apply({ sessionUpdate: "agent_message_chunk", messageId: "f1", content: text("```js\nfoo") });
    const item1 = e1?.op.kind === "append" ? (e1.op.item as { html: string }) : undefined;
    assert.ok(item1, "append op");
    assert.equal(item1?.html, "```js\nfoo\n```", "in-flight fence is closed for rendering");
    const e2 = r.apply({ sessionUpdate: "agent_message_chunk", messageId: "f1", content: text("\nbar\n``` tail") });
    const patch2 = e2?.op.kind === "patch" ? (e2.op.patch as { html: string }) : undefined;
    assert.equal(patch2?.html, "```js\nfoo\nbar\n``` tail", "fence re-opens on the next chunk");
  });

  it("non-image non-text content blocks become labeled placeholder rows; nothing is silently dropped", () => {
    const r = createTimelineReducer("c");
    // image blocks flow through validateImageBlock (14-01); this covers the
    // untouched kinds.
    const labels = ["audio", "resource_link", "resource"] as const;
    for (const [i, type] of labels.entries()) {
      const content = type === "resource" || type === "resource_link" ? { type } : { type };
      r.apply({ sessionUpdate: "agent_message_chunk", messageId: `p${i}`, content });
    }
    const items = r.snapshot() as Array<{ type: string; label?: string }>;
    const rows = items.filter((i) => i.type === "placeholder");
    assert.deepEqual(rows.map((i) => i.label), labels.map((t) => `[${t}]`));
  });

  it("tool_call_update maps statuses and replaces capped text content (D-08, ACP v1 replacement)", () => {
    const r = createTimelineReducer("c");
    r.apply({ sessionUpdate: "tool_call", toolCallId: "t", title: "T", kind: "other", status: "pending" });
    const running = r.apply({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "in_progress" });
    const runItem = running?.op.kind === "patch" ? (running.op.patch as { status: string }) : undefined;
    assert.equal(runItem?.status, "running");
    // replacement, not append: A then AB shows AB
    r.apply({ sessionUpdate: "tool_call_update", toolCallId: "t", content: [{ type: "content", content: text("A") }] });
    const rep = r.apply({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed", content: [{ type: "content", content: text("AB") }] });
    const repItem = rep?.op.kind === "patch" ? (rep.op.patch as { content: string }) : undefined;
    assert.equal(repItem?.content, "AB");
    const done = r.apply({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed", content: [{ type: "content", content: text("x".repeat(50_000)) }] });
    const doneItem = done?.op.kind === "patch" ? (done.op.patch as { status: string; content: string }) : undefined;
    assert.equal(doneItem?.status, "done");
    assert.ok(doneItem && doneItem.content.length <= 20_000, `tool text capped, got ${doneItem?.content.length}`);
    // a shorter snapshot replaces a saturated one (cap re-applied from the new snapshot)
    const shorter = r.apply({ sessionUpdate: "tool_call_update", toolCallId: "t", content: [{ type: "content", content: text("short") }] });
    const shortItem = shorter?.op.kind === "patch" ? (shorter.op.patch as { content: string }) : undefined;
    assert.equal(shortItem?.content, "short");
  });

  it("tool_call_update accepts a single (non-array) content block (CR-01)", () => {
    const r = createTimelineReducer("c");
    r.apply({ sessionUpdate: "tool_call", toolCallId: "t", title: "T", kind: "other", status: "pending" });
    const env = r.apply({ sessionUpdate: "tool_call_update", toolCallId: "t", content: { type: "content", content: text("solo") } });
    const item = env?.op.kind === "patch" ? (env.op.patch as { content: string }) : undefined;
    assert.equal(item?.content, "solo");
  });

  // --- Nyquist audit 2026-10-05 (VALIDATION gaps G-V1..G-V3) ---
  it("G-V3: tool_call with non-string title/kind coerces to \"\"/\"other\" instead of throwing (AO-04 / 4534539)", () => {
    const r = createTimelineReducer("c");
    const env = r.apply({ sessionUpdate: "tool_call", toolCallId: "t", title: 42, kind: null } as unknown as Update);
    assert.ok(env && env.op.kind === "append", "malformed title/kind must not throw and still appends");
    const tool = (r.snapshot() as Array<{ type: string; title?: string; kind?: string }>).find((i) => i.type === "tool");
    assert.ok(tool, "tool row present");
    assert.equal(tool!.title, "");
    assert.equal(tool!.kind, "other");
  });

  it("06.3-11/WR-01: settleEcho closes the claim window — a later user chunk appends, not claims", () => {
    const r = createTimelineReducer("c");
    r.echoUser("sent prompt");
    r.settleEcho(); // prompt-response turn boundary
    const e = r.apply({ sessionUpdate: "user_message_chunk", content: text("later") });
    assert.ok(e && e.op.kind === "append", "post-settle user chunk appends a new row");
    const users = r.snapshot().filter((i) => i.type === "user") as { text: string }[];
    assert.deepEqual(users.map((u) => u.text), ["sent prompt", "later"]);
  });

  it("06.3-11: a matching live echo claims once; continuation chunks merge into the claimed row", () => {
    const r = createTimelineReducer("c");
    r.echoUser("show ");
    const claim = r.apply({ sessionUpdate: "user_message_chunk", messageId: "u1", content: text("show me") });
    assert.ok(claim && claim.op.kind === "patch", "the echo is claimed by a patch, not a duplicate append");
    const cont = r.apply({ sessionUpdate: "user_message_chunk", messageId: "u1", content: text(" the plan") });
    assert.ok(cont && cont.op.kind === "patch", "continuation patches the claimed row");
    const users = r.snapshot().filter((i) => i.type === "user") as { text: string }[];
    assert.deepEqual(users.map((u) => u.text), ["show me the plan"], "one row, merged, no duplication");
  });

  it("06.3-11: dropEcho withdraws only the owning echo and is inert after a claim or settlement", () => {
    const r = createTimelineReducer("c");
    r.apply({ sessionUpdate: "user_message_chunk", messageId: "prior", content: text("prior turn") });
    r.echoUser("doomed");
    const drop = r.dropEcho();
    assert.ok(drop && drop.kind === "remove", "the unclaimed echo is withdrawn");
    const users = r.snapshot().filter((i) => i.type === "user") as { text: string }[];
    assert.deepEqual(users.map((u) => u.text), ["prior turn"], "the prior accepted prompt survives the withdrawal");
    assert.equal(r.dropEcho(), null, "no second echo to withdraw");
    r.echoUser("claimed");
    r.apply({ sessionUpdate: "user_message_chunk", messageId: "u2", content: text("claimed") });
    r.settleEcho();
    assert.equal(r.dropEcho(), null, "a claimed/settled echo is never withdrawn");
  });

  it("WR-01: consecutive turns — each turn's echo claims only its own row", () => {
    const r = createTimelineReducer("c");
    r.echoUser("one");
    r.settleEcho();
    r.echoUser("two");
    r.apply({ sessionUpdate: "user_message_chunk", messageId: "u2", content: text("two") });
    r.settleEcho();
    const users = r.snapshot().filter((i) => i.type === "user") as { text: string }[];
    assert.deepEqual(users.map((u) => u.text), ["one", "two"], "the second turn never claims the first prompt");
  });

  it("thought chunks: append and continuation carry markdown-rendered html", () => {
    const r = createTimelineReducer("c");
    const e1 = r.apply({ sessionUpdate: "agent_thought_chunk", content: text("*italic* thought") });
    const item1 = e1?.op.kind === "append" ? (e1.op.item as { type: string; html: string }) : undefined;
    assert.ok(item1 && item1.type === "thought", "thought append");
    assert.ok(item1.html.includes("<em>"), `html renders markdown, got: ${item1.html}`);
    const e2 = r.apply({ sessionUpdate: "agent_thought_chunk", content: text(" more") });
    const patch = e2?.op.kind === "patch" ? (e2.op.patch as { type: string; text: string; html: string }) : undefined;
    assert.equal(patch?.text, "*italic* thought more", "continuation concatenates text");
    assert.ok(patch?.html.includes("<em>"), "continuation re-renders html from the full text");
    assert.ok(patch?.html.includes("more"), "html covers the appended chunk");
  });

  it("thought chunks: an unclosed code fence is closed before rendering", () => {
    const r = createTimelineReducer("c", { render: (t) => t });
    const e1 = r.apply({ sessionUpdate: "agent_thought_chunk", content: text("```js\nfoo") });
    const item1 = e1?.op.kind === "append" ? (e1.op.item as { html: string }) : undefined;
    assert.equal(item1?.html, "```js\nfoo\n```", "in-flight thought fence is closed for rendering");
    const e2 = r.apply({ sessionUpdate: "agent_thought_chunk", content: text("\nbar\n``` tail") });
    const patch = e2?.op.kind === "patch" ? (e2.op.patch as { html: string }) : undefined;
    assert.equal(patch?.html, "```js\nfoo\nbar\n``` tail", "thought fence re-opens on the next chunk");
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

  it("accept: a valid canonical-base64 PNG becomes an image item with host-built data: URI (sniffed mime)", () => {
    const r = createTimelineReducer("c");
    const env = applyImage(r, PNG_1X1_B64);
    const item = env?.op.kind === "append" ? (env.op.item as unknown as Record<string, unknown>) : undefined;
    assert.ok(item, "append op");
    assert.equal(item?.type, "image");
    assert.ok(typeof item?.src === "string" && item.src.startsWith("data:image/png;base64,"), "host-built data: URI from sniffed mime");
    assert.equal(item?.src, `data:image/png;base64,${PNG_1X1_B64}`);
    assert.equal(item?.width, 1);
    assert.equal(item?.height, 1);
    assert.equal(item?.size, PNG_1X1_BYTES.length);
    assert.match(String(item?.hash), /^[0-9a-f]{64}$/, "sha256 hex of decoded bytes");
    assert.equal(item?.hash, createHash("sha256").update(PNG_1X1_BYTES).digest("hex"));
  });

  it("char-cap-before-decode: an over-cap non-canonical string rejects oversize-bytes, not invalid-base64", () => {
    const r = createTimelineReducer("c");
    // over the char cap AND contains a URL-safe char — gate order must pick oversize-bytes
    const env = applyImage(r, "A".repeat(MAX_IMAGE_BASE64_CHARS + 5) + "-");
    const item = env?.op.kind === "append" ? (env.op.item as unknown as Record<string, unknown>) : undefined;
    assert.equal(item?.reason, "oversize-bytes");
    assert.match(String(item?.label), /^Image not shown — .+ exceeds the 2 MiB per-image limit$/);
  });

  it("each rejected block is its own placeholder row in arrival order (IMG-05)", () => {
    const r = createTimelineReducer("c");
    applyImage(r, PNG_1X1_B64.replace(/A/g, "_"), "r1");
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: "t1", content: text("between") });
    applyImage(r, "", "r2");
    const phs = (r.snapshot() as unknown as Array<Record<string, unknown>>).filter((i) => i.type === "placeholder");
    assert.equal(phs.length, 2);
    assert.deepEqual(phs.map((p) => p.reason), ["invalid-base64", "empty"]);
    const kinds = (r.snapshot() as Array<{ type: string }>).map((i) => i.type);
    assert.deepEqual(kinds, ["placeholder", "agent", "placeholder"]);
  });

  it("regression: tool-path image blocks keep the placeholderLabelFor generic label", () => {
    const r = createTimelineReducer("c");
    r.apply({ sessionUpdate: "tool_call", toolCallId: "t", title: "T", kind: "other", status: "pending" });
    r.apply({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed", content: [{ type: "content", content: { type: "image" } }] });
    const tool = (r.snapshot() as Array<{ type: string; blocks?: { kind: string; label?: string }[] }>).find((i) => i.type === "tool");
    assert.deepEqual(tool?.blocks, [{ kind: "label", label: "Image content" }]);
  });
});

// 14-03 (IMG-04): the cumulative 64 MiB per-chat budget counts ACCEPTED
// decoded bytes only, lives as reducer-internal state, and is recomputed by
// restore() — so rollback and snapshot replay recount identically by
// construction (A4). Rejected blocks consume nothing; accepted items are
// never retro-degraded.
describe("timeline reducer chat image budget (14-03 IMG-04)", () => {
  const PNG_1X1_B64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const PNG_1X1_BYTES = Buffer.from(PNG_1X1_B64, "base64");

  const paddedPng = (n: number): Buffer => {
    const png = Buffer.alloc(n);
    PNG_1X1_BYTES.copy(png, 0);
    png.fill(0x41, PNG_1X1_BYTES.length);
    return png;
  };
  const MAX_CHAT = 67_108_864; // MAX_CHAT_IMAGE_BYTES
  const MAX_IMG = 2_097_152; // MAX_IMAGE_BYTES

  type Row = Record<string, unknown>;
  const appended = (env: Envelope | null): Row | undefined =>
    env?.op.kind === "append" ? (env.op.item as unknown as Row) : undefined;
  const applyImage = (r: ReturnType<typeof createTimelineReducer>, data: unknown, id = "i") =>
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: id, content: { type: "image", data } });

  it("cumulative budget: accepts increment by payload size; a block pushing past 67,108,864 rejects chat-budget and consumes nothing", () => {
    const r = createTimelineReducer("c");
    // 31 full 2 MiB images + one leaving exactly 100 bytes of headroom
    const last = paddedPng(MAX_IMG - 100).toString("base64");
    for (let i = 0; i < 31; i++) applyImage(r, paddedPng(MAX_IMG).toString("base64"), `f${i}`);
    assert.equal(appended(applyImage(r, last, "f31"))?.type, "image", "headroom image accepts");

    const trip = appended(applyImage(r, paddedPng(101).toString("base64"), "trip"));
    assert.equal(trip?.type, "placeholder");
    assert.equal(trip?.reason, "chat-budget");
    assert.equal(trip?.label, "Chat image budget (64 MB) reached — image not shown; earlier images are unchanged");

    // rejected block consumed nothing: a 50-byte image still fits the 100-byte headroom
    assert.equal(appended(applyImage(r, paddedPng(50).toString("base64"), "after"))?.type, "image");
  });

  it("boundary: cumulative exactly 67,108,864 accepted (<=); the next accepted-size block rejects chat-budget", () => {
    const r = createTimelineReducer("c");
    for (let i = 0; i < 32; i++) applyImage(r, paddedPng(MAX_IMG).toString("base64"), `b${i}`);
    const imgs = (r.snapshot() as unknown as Row[]).filter((i) => i.type === "image");
    assert.equal(imgs.length, 32, "32×2 MiB = exactly the 64 MiB budget, all accepted");
    assert.equal(appended(applyImage(r, PNG_1X1_B64, "over"))?.reason, "chat-budget",
      "the next block pushing past the budget rejects");
  });

  it("restore() recounts the budget from restored image items — rollback to a pre-fill snapshot allows acceptance again", () => {
    const r = createTimelineReducer("c");
    applyImage(r, PNG_1X1_B64, "pre");
    const preFill = r.snapshot();
    // the pre-image (69 B) leaves headroom for 31 full 2 MiB images, not 32
    for (let i = 0; i < 31; i++) applyImage(r, paddedPng(MAX_IMG).toString("base64"), `f${i}`);
    assert.equal(appended(applyImage(r, paddedPng(MAX_IMG).toString("base64"), "full"))?.reason, "chat-budget",
      "budget is full (remaining headroom is under 2 MiB minus the pre-image)");

    r.restore(preFill); // rollback to the pre-fill point
    assert.equal(appended(applyImage(r, paddedPng(1000).toString("base64"), "again"))?.type, "image",
      "recount dropped the rolled-back fill — acceptance works again");
  });

  it("no retro-degradation: after the budget trips, earlier accepted image items are byte-identical", () => {
    const r = createTimelineReducer("c");
    const before: Row[] = [];
    for (let i = 0; i < 32; i++) {
      applyImage(r, paddedPng(MAX_IMG).toString("base64"), `n${i}`);
      const snap = (r.snapshot() as unknown as Row[]).filter((i2) => i2.type === "image");
      before.push({ src: snap[i]!.src, size: snap[i]!.size, hash: snap[i]!.hash });
    }
    applyImage(r, PNG_1X1_B64, "trip");
    const after = (r.snapshot() as unknown as Row[]).filter((i2) => i2.type === "image");
    assert.equal(after.length, before.length, "the tripping block appended no image row");
    for (let i = 0; i < before.length; i++) {
      assert.deepEqual({ src: after[i]!.src, size: after[i]!.size, hash: after[i]!.hash }, before[i]);
    }
  });

  it("determinism: two fresh reducers fed the identical mixed accept/reject sequence produce deep-equal snapshots", () => {
    const seq = (r: ReturnType<typeof createTimelineReducer>): void => {
      applyImage(r, PNG_1X1_B64, "a");
      applyImage(r, paddedPng(300).toString("base64"), "b");
      applyImage(r, "!!!not-base64!!!", "c"); // reject: invalid-base64
      r.apply({ sessionUpdate: "agent_message_chunk", messageId: "t", content: text("between") });
      applyImage(r, PNG_1X1_B64.replace(/A/g, "-"), "d"); // reject
    };
    const a = createTimelineReducer("c", { now: () => FIXED_NOW });
    const b = createTimelineReducer("c", { now: () => FIXED_NOW });
    seq(a); seq(b);
    assert.deepEqual(a.snapshot(), b.snapshot());
  });

  it("replay: restoring a mid-history snapshot into a fresh reducer reproduces identical verdicts after the restore point", () => {
    const r = createTimelineReducer("c");
    for (let i = 0; i < 32; i++) applyImage(r, paddedPng(MAX_IMG).toString("base64"), `p${i}`);
    const mid = r.snapshot();
    const verdictOf = (item: Row | undefined) =>
      item === undefined ? "no-op" : item.type === "image" ? "accept" : `reject:${String(item.reason)}`;
    const first = verdictOf(appended(applyImage(r, PNG_1X1_B64, "tail")));

    const fresh = createTimelineReducer("c");
    fresh.restore(mid); // recount must bring the fresh reducer to a full budget
    const second = verdictOf(appended(applyImage(fresh, PNG_1X1_B64, "tail")));
    assert.deepEqual(second, first, "blocks after the restore point reject again identically");
  });
});

// 14-03 Layer 2 (IMG-02/IMG-04): both message-chunk ingress points route
// image blocks through the validator; Option-A payloads are complete; the
// tool path keeps its generic label (IMG-F01 is v2, pinned above); text and
// image rows respect boundaries. Payload-field, tool-path, and budget cases
// live in the 14-01/14-03 blocks above — no duplication here.
describe("timeline reducer image ingress Layer-2 (14-03 IMG-02/IMG-04)", () => {
  const PNG_1X1_B64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

  type Row = Record<string, unknown>;
  const itemOf = (env: Envelope | null): Row | undefined =>
    env?.op.kind === "append" ? (env.op.item as unknown as Row) : undefined;

  it("both ingress points: user_message_chunk and agent_message_chunk each validate image blocks", () => {
    for (const kind of ["user", "agent"] as const) {
      const ok = createTimelineReducer("c");
      const okItem = itemOf(ok.apply({ sessionUpdate: `${kind}_message_chunk`, messageId: "m", content: { type: "image", data: PNG_1X1_B64 } }));
      assert.equal(okItem?.type, "image", `${kind} path accepts a valid image`);
      assert.equal(okItem?.size, Buffer.from(PNG_1X1_B64, "base64").byteLength);

      const bad = createTimelineReducer("c");
      const badItem = itemOf(bad.apply({ sessionUpdate: `${kind}_message_chunk`, messageId: "m", content: { type: "image", data: "-bad-" } }));
      assert.equal(badItem?.type, "placeholder", `${kind} path routes rejects through the validator`);
      assert.equal(badItem?.reason, "invalid-base64");
    }
  });

  it("user-path accepted item carries the full Option-A payload (src data: URI, width, height, size, hash)", () => {
    const r = createTimelineReducer("c");
    const env = r.apply({ sessionUpdate: "user_message_chunk", messageId: "u", content: { type: "image", data: PNG_1X1_B64 } });
    const item = itemOf(env);
    assert.equal(item?.type, "image");
    assert.equal(item?.src, `data:image/png;base64,${PNG_1X1_B64}`);
    assert.equal(item?.width, 1);
    assert.equal(item?.height, 1);
    assert.equal(item?.size, Buffer.from(PNG_1X1_B64, "base64").byteLength);
    assert.match(String(item?.hash), /^[0-9a-f]{64}$/);
  });

  it("adjacency: an image block closes the open text row; later same-id text starts a fresh row", () => {
    const r = createTimelineReducer("c");
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: "t", content: text("before") });
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: "t", content: { type: "image", data: PNG_1X1_B64 } });
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: "t", content: text("after") });
    const rows = (r.snapshot() as Array<{ type: string; text?: string }>).map((i) =>
      i.type === "agent" ? { type: "agent", text: i.text } : { type: i.type });
    assert.deepEqual(rows, [
      { type: "agent", text: "before" },
      { type: "image" },
      { type: "agent", text: "after" },
    ]);
  });
});
