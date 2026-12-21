import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { client, methods, type SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import type { CrashInfo } from "../src/connection/spawnTypes.js";
import { renderMarkdown } from "../src/timeline/markdown";
import type { PresentationPorts } from "../src/timeline/presentationScheduler";
import { createMockAgent, type MockAgentOverrides } from "./mocks/agent";
import { assertSafeHtml } from "./mocks/safeHtml";
import { renderer } from "./support/fakeDom.js";
import { manualPresentationPorts } from "./support/manualPresentationPorts.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { settle } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";

const chunk = (kind: "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk", text: string, id?: string): SessionUpdate =>
  ({ sessionUpdate: kind, ...(id === undefined ? {} : { messageId: id }), content: { type: "text", text } });

function fixture(turns: SessionUpdate[][], overrides: MockAgentOverrides = {}, presentationPorts?: PresentationPorts) {
  const dom = renderer();
  const envelopes: OutEnvelope[] = [];
  const seen: SessionUpdate[] = [];
  let stderr!: (line: string) => void;
  let crash!: (info: CrashInfo) => void;
  let deliver!: (params: unknown) => void;
  let turn = 0;
  const mock = createMockAgent({
    prompt: async () => {
      for (const update of turns[turn++] ?? []) mock.emitSessionUpdate("s1", update);
      await settle();
      return { stopReason: "end_turn" };
    },
    ...overrides,
  });
  const chat = createChatAggregate({ agentDefinition: { command: "mock" }, cwd: "/ws", chatId: "c", deps: {
    spawnAgent: () => ({ child: {} as ChildProcess, mechanism: "posix" as const, exited: new Promise(() => {}),
      onStderrLine(cb) { stderr = cb; }, onCrash(cb) { crash = cb; }, async kill() {}, forceKill() {} }),
    createConnection: (_, hooks) => {
      deliver = hooks.onUpdate;
      const conn = client({ name: "aggregation-test" }).onNotification(methods.client.session.update, ctx => {
        seen.push(structuredClone(ctx.params.update)); hooks.onUpdate(ctx.params);
      }).connect(mock.app);
      return testV1Connection(conn);
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: () => false,
    isAuthRequired: () => false, log: noopLog, onStateChange() {},
    emit: envelope => {
      const copy = structuredClone(envelope);
      envelopes.push(copy); dom.receive({ t: "op", ...copy });
    },
    // Absent = the production event-loop port.
    ...(presentationPorts === undefined ? {} : { presentationPorts }),
  } });
  return { chat, mock, dom, envelopes, seen, stderr: (line: string) => stderr(line),
    crash: (info: CrashInfo) => crash(info), deliver: (params: unknown) => deliver(params) };
}

async function run(turns: SessionUpdate[][], overrides: MockAgentOverrides = {}, presentationPorts?: PresentationPorts) {
  const f = fixture(turns, overrides, presentationPorts);
  try {
    await f.chat.start();
    for (const _ of turns) await f.chat.prompt("hello");
    assert.deepEqual(f.seen, turns.flat(), "SDK preserves notification payloads");
    assert.deepEqual(f.envelopes.map(e => e.rev), f.envelopes.map((_, i) => i + 1));
    assert.ok(f.envelopes.every(e => e.chatId === "c"));
    return f;
  } finally { await f.chat.dispose(); }
}

function assertRows(f: ReturnType<typeof fixture>, expected: Array<{ type: string; text: string }>) {
  const rows = f.dom.rows();
  assert.equal(rows.length, expected.length);
  assert.equal(new Set(rows.map(row => row.dataset.id)).size, rows.length);
  expected.forEach((item, i) => {
    assert.ok(rows[i].dataset.id.startsWith(item.type + "-"));
    if (item.type === "agent") assert.equal(rows[i].innerHTML, renderMarkdown(item.text));
    // 25-03: thought markdown lives in the keyed body, behind the disclosure head.
    else if (item.type === "thought") assert.equal(rows[i].querySelector(".thought-body")!.innerHTML, renderMarkdown(item.text));
    else assert.equal(rows[i].textContent, item.text);
  });
}

describe("stream aggregation e2e", () => {
  it("A05: one streamed message batches presentation before rendering; exact final output at reduced payload volume", async () => {
    const MESSAGES = 50, CHUNKS = 40;
    const burst: SessionUpdate[] = [];
    const texts: string[] = [];
    for (let m = 0; m < MESSAGES; m++) {
      let text = "";
      for (let k = 0; k < CHUNKS; k++) {
        const piece = k === 0 ? `msg ${m}: ` : "x";
        text += piece;
        burst.push(chunk("agent_message_chunk", piece, `m${m}`));
      }
      texts.push(text);
    }
    // Presentation flushes only at the reducer's own boundaries (new run,
    // turn end): the patch count is the reducer's coalescing contract, not a
    // function of where the event loop interleaves the SDK's frame dispatch.
    const f = await run([burst], {}, manualPresentationPorts());
    const appends = f.envelopes.filter(e => e.op.kind === "append");
    const patches = f.envelopes.filter(e => e.op.kind === "patch");
    assert.equal(appends.length, MESSAGES + 1, "prompt echo + one append per message");
    assert.equal(patches.length, MESSAGES, `one coalesced patch per message (got ${patches.length} for ${MESSAGES * CHUNKS - MESSAGES} continuation chunks)`);
    assert.ok(patches.length < MESSAGES * CHUNKS - MESSAGES, "emitted payload volume strictly below the unbatched per-chunk reference");
    // Every emitted html passes the independent safe-output oracle.
    for (const envelope of f.envelopes) {
      if (envelope.op.kind === "append" && envelope.op.item.type === "agent") assertSafeHtml(envelope.op.item.html, `append rev ${envelope.rev}`);
      else if (envelope.op.kind === "patch" && "html" in envelope.op.patch && envelope.op.patch.html !== undefined) assertSafeHtml(String(envelope.op.patch.html), `patch rev ${envelope.rev}`);
    }
    // The actual mounted renderer ends with the exact existing Markdown output.
    const rows = f.dom.rows();
    assert.equal(rows.length, MESSAGES + 1);
    assert.equal(rows[0]!.className, "row user"); // 06.3-11: the client-owned echo
    rows.slice(1).forEach((row, i) => assert.equal(row.innerHTML, renderMarkdown(texts[i]), `row ${i} final markdown`));
  });

  it("keeps adversarial split streams safe at every emitted step and complete at settlement", async () => {
    const source = [
      `![<img src=x onerror=alert(1)>](javascript:foo) mid `,
      `[ok](https://example.com/ok) tail`,
    ].join("");
    const f = await run([[
      chunk("agent_message_chunk", source.slice(0, 20), "m1"),
      chunk("agent_message_chunk", source.slice(20, 44), "m1"),
      chunk("agent_message_chunk", source.slice(44), "m1"),
    ]]);
    // Every emitted envelope (append + patches, across turns) is safe.
    for (const envelope of f.envelopes) {
      if (envelope.op.kind === "append" && envelope.op.item.type === "agent") {
        assertSafeHtml(envelope.op.item.html, `append rev ${envelope.rev}`);
      } else if (envelope.op.kind === "patch" && "html" in envelope.op.patch && envelope.op.patch.html !== undefined) {
        assertSafeHtml(String(envelope.op.patch.html), `patch rev ${envelope.rev}`);
      }
    }
    // Settled row matches expected markdown formatting for the full source.
    const rows = f.dom.rows();
    assert.equal(rows.length, 2);
    assert.equal(rows[0].textContent, "hello"); // 06.3-11: the prompt echo
    assert.equal(rows[1].innerHTML, renderMarkdown(source));
    assertSafeHtml(rows[1].innerHTML, "settled row");
    assert.ok(rows[1].innerHTML!.includes('href="https://example.com/ok"'), `safe link missing: ${rows[1].innerHTML}`);
    // Replay of recorded envelopes reproduces the settled row exactly.
    const replay = renderer();
    for (const envelope of f.envelopes) {
      replay.receive({ t: "op", chatId: "c", rev: envelope.rev, op: envelope.op as never });
    }
    assert.equal(replay.rows()[1].innerHTML, rows[1].innerHTML);
  });

  it("keeps rejected image markup safe through the real SDK path at append, patch and replay", async () => {
    const payload = `![<img src=x onerror=alert(1)>](javascript:foo) and ![ok](https://example.com/ok.png)`;
    const f = await run([[
      chunk("agent_message_chunk", payload.slice(0, 12), "m"),
      chunk("agent_message_chunk", payload.slice(12), "m"),
    ]]);
    // Every emitted envelope (append and patches) carries only safe host HTML.
    for (const envelope of f.envelopes) {
      if (envelope.op.kind === "append" && envelope.op.item.type === "agent") {
        assertSafeHtml(envelope.op.item.html, `append rev ${envelope.rev}`);
      } else if (envelope.op.kind === "patch" && "html" in envelope.op.patch && envelope.op.patch.html !== undefined) {
        assertSafeHtml(String(envelope.op.patch.html), `patch rev ${envelope.rev}`);
      }
    }
    // The actual webview renderer's agent row is safe.
    const rows = f.dom.rows();
    assert.equal(rows.length, 2);
    assertSafeHtml(rows[1].innerHTML, "actual renderer row");
    // Recorded replay into a fresh renderer stays safe at every emitted step.
    const replay = renderer();
    for (const envelope of f.envelopes) {
      replay.receive({ t: "op", chatId: "c", rev: envelope.rev, op: envelope.op as never });
    }
    const replayRows = replay.rows();
    assert.equal(replayRows.length, 2);
    assertSafeHtml(replayRows[1].innerHTML, "replayed row");
    assert.equal(replayRows[1].innerHTML, rows[1].innerHTML);
  });

  it("recovers after rejected settlement and does not join post-settlement updates or the next prompt", async () => {
    let turn = 0;
    const f = fixture([], { prompt: async () => {
      f.mock.emitSessionUpdate("s1", chunk("agent_message_chunk", turn === 0 ? "failed" : "recovered", "same"));
      await settle();
      if (turn++ === 0) throw new Error("fixture rejection");
      return { stopReason: "end_turn" };
    } });
    try {
      await f.chat.start();
      await assert.rejects(f.chat.prompt("first"), /Internal error/);
      assert.equal(f.chat.state().turn.phase, "idle");
      f.mock.emitSessionUpdate("s1", chunk("agent_message_chunk", "between", "same")); await settle();
      await f.chat.prompt("second");
      // CR-05/D-14: the first prompt failed with an agent internal error
      // (-32603), which may have executed — its echo stays as the record. The
      // second's echo stays too.
      assertRows(f, [{ type: "user", text: "first" }, { type: "agent", text: "failed" }, { type: "agent", text: "between" }, { type: "user", text: "second" }, { type: "agent", text: "recovered" }]);
    } finally { await f.chat.dispose(); }
  });

  it("drains matching early updates, isolates wrong sessions and discards delivery after disposal", async () => {
    const early = [chunk("agent_message_chunk", "ear"), chunk("agent_message_chunk", "ly")];
    const f = fixture([[chunk("agent_message_chunk", "response")]], { newSession: async () => {
      f.mock.emitSessionUpdate("other", chunk("agent_thought_chunk", "wrong"));
      for (const update of early) f.mock.emitSessionUpdate("s1", update);
      await settle(); return { sessionId: "s1" };
    } });
    try {
      await f.chat.start(); await f.chat.prompt("hello");
      assertRows(f, [{ type: "agent", text: "early" }, { type: "user", text: "hello" }, { type: "agent", text: "response" }]);
      f.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "new") });
      f.deliver({ sessionId: "other", update: chunk("user_message_chunk", "bad") });
      f.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", " block") });
      await settle(); // A05: coalesced presentation flushes on the event loop
      assertRows(f, [{ type: "agent", text: "early" }, { type: "user", text: "hello" }, { type: "agent", text: "response" }, { type: "agent", text: "new block" }]);
      await f.chat.dispose(); const count = f.envelopes.length;
      f.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "late") });
      assert.equal(f.envelopes.length, count);
      assert.deepEqual(f.seen, [chunk("agent_thought_chunk", "wrong"), ...early, chunk("agent_message_chunk", "response")]);
    } finally { await f.chat.dispose(); }
  });

  it("stderr closes continuation without settling; crash closes it permanently and rejects dead-child updates", async () => {
    const f = fixture([], { prompt: async () => {
      f.mock.emitSessionUpdate("s1", chunk("agent_message_chunk", "before", "same")); await settle();
      f.stderr("warning");
      f.mock.emitSessionUpdate("s1", chunk("agent_message_chunk", "after", "same")); await settle();
      assert.equal(f.chat.state().turn.phase, "running");
      return { stopReason: "end_turn" };
    } });
    try {
      await f.chat.start(); await f.chat.prompt("hello");
      assert.equal(f.dom.rows().length, 4);
      assert.deepEqual(f.dom.rows().map(row => row.className), ["row user", "row md", "row stderr", "row md"]);
      assert.equal(f.dom.rows()[1].innerHTML, renderMarkdown("before"));
      assert.equal(f.dom.rows()[3].innerHTML, renderMarkdown("after"));
      f.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "pre-crash") });
      f.crash({ code: 1, signal: null, stderr: "crash detail" });
      f.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "post-crash") });
      assert.equal(f.dom.rows().length, 6);
      assert.equal(f.dom.rows()[5].className, "row crash");
      assert.equal(f.chat.state().lifecycle.phase, "crashed");
      assert.equal(f.chat.state().turn.phase, "idle");
      assert.deepEqual(f.envelopes.map(e => e.rev), f.envelopes.map((_, i) => i + 1));
    } finally { await f.chat.dispose(); }
  });

  it("actual renderer keeps user markup as text and sanitizes split thought/agent markup", async () => {
    const plain = "<img src=x onerror=alert(1)> *not HTML*";
    const source = "<script>alert(1)</script> [link](javascript:alert(1)) **safe**";
    const f = await run([[chunk("agent_thought_chunk", plain.slice(0, 10)), chunk("agent_thought_chunk", plain.slice(10)),
      chunk("user_message_chunk", plain.slice(0, 10)), chunk("user_message_chunk", plain.slice(10)),
      chunk("agent_message_chunk", source.slice(0, 4)), chunk("agent_message_chunk", source.slice(4))]]);
    // 06.3-11: the streamed user_message_chunk claims the prompt-echo row
    // (first chunk replaces "hello", continuations merge) — one user row.
    assertRows(f, [{ type: "user", text: plain }, { type: "thought", text: plain }, { type: "agent", text: source }]);
    assert.equal(f.dom.rows()[0].innerHTML, ""); // the user row stays plain text
    assert.equal(f.dom.rows()[1].querySelector(".thought-body")!.innerHTML, renderMarkdown(plain), "thought row carries sanitized markdown");
    assert.ok(!f.dom.rows()[2].innerHTML!.includes("<script"));
    assert.ok(!f.dom.rows()[2].innerHTML!.includes('href="javascript:'));
  });

  it("renders four anonymous thoughts and eight assistant deltas as two continuous rows", async () => {
    const thoughts = ["The", " user", " said", " hello"];
    const tokens = ["Hello", " again", "!", " Is", " there", " something", " you", "'d"];
    const f = await run([[...thoughts.map(t => chunk("agent_thought_chunk", t)), ...tokens.map(t => chunk("agent_message_chunk", t))]]);
    assertRows(f, [{ type: "user", text: "hello" }, { type: "thought", text: thoughts.join("") }, { type: "agent", text: tokens.join("") }]);
    assert.equal(f.envelopes.filter(e => e.op.kind === "append").length, 3);
    // A05: continuation patches coalesce — one per dirty item per flush.
    // 25-01 (FIX-03): the thought run also emits one finalization patch before
    // the agent run starts (after its last text patch).
    assert.equal(f.envelopes.filter(e => e.op.kind === "patch").length, 3);
    assert.deepEqual(f.envelopes.map(e => e.op.kind), ["append", "append", "patch", "patch", "append", "patch"]);
    assert.equal(f.envelopes[1].op.kind === "append" && f.envelopes[1].op.item.type === "thought" && f.envelopes[1].op.item.text, "The");
    const finalization = f.envelopes.filter(e => e.op.kind === "patch" && e.op.patch.type === "thought" && e.op.patch.endedAt !== undefined);
    assert.equal(finalization.length, 1, "the thought run settles once");
  });

  it("patches stable-ID thought/user and preserves repeated equal assistant deltas", async () => {
    const f = await run([[chunk("agent_thought_chunk", "think", "t"), chunk("agent_thought_chunk", "ing", "t"),
      chunk("user_message_chunk", "hel", "u"), chunk("user_message_chunk", "lo", "u"),
      ...["ha", "ha", "!"].map(t => chunk("agent_message_chunk", t, "a"))]]);
    // the stable-ID user chunks claim and re-stream into the echo row
    assertRows(f, [{ type: "user", text: "hello" }, { type: "thought", text: "thinking" }, { type: "agent", text: "haha!" }]);
    // claim + thought text + thought finalization + user coalesce + agent coalesce
    assert.equal(f.envelopes.filter(e => e.op.kind === "patch").length, 5);
  });

  for (const id of [undefined, "reused"]) {
    it(`keeps consecutive prompts separate with ${id === undefined ? "anonymous" : "reused explicit"} IDs`, async () => {
      const f = await run([[chunk("agent_message_chunk", "one", id)], [chunk("agent_message_chunk", "two", id)]]);
      assertRows(f, [{ type: "user", text: "hello" }, { type: "agent", text: "one" }, { type: "user", text: "hello" }, { type: "agent", text: "two" }]);
      assert.deepEqual(f.envelopes.map(e => e.op.kind), ["append", "append", "append", "append"]);
    });
  }
});
