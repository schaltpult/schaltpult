// 01-12 (CR-01): tool_call_update content is a REPLACEMENT collection, not an
// append delta. Covers the reducer contract and the full SDK → ChatAggregate →
// actual-renderer path, mirroring streamAggregation.e2e's capture pattern.

import assert from "node:assert/strict";
import { deliverV1, createV1TimelineReducer } from "./support/v1Updates.js";
import type { ChildProcess } from "node:child_process";
import { client, methods, type SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import { renderMarkdown } from "../src/timeline/markdown";
import { createMockAgent } from "./mocks/agent";
import { TOOL_TEXT_CAP } from "../src/timeline/toolContent";
import { assertSafeHtml } from "./mocks/safeHtml";
import { renderer, type Element } from "./support/fakeDom.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { settle } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";


/** ToolCallContent text wrapper: {type:"content",content:{type:"text",...}}. */
const toolContent = (t: string) => ({ type: "content", content: { type: "text", text: t } });
const toolCall = (toolCallId: string, content?: unknown[]): SessionUpdate => ({
  sessionUpdate: "tool_call", toolCallId, title: "T", kind: "execute", status: "pending",
  ...{ content },
} as SessionUpdate);
const toolUpdate = (toolCallId: string, content?: unknown[], status?: string): SessionUpdate => ({
  sessionUpdate: "tool_call_update", toolCallId,
  ...(content === undefined ? {} : { content }),
  ...(status === undefined ? {} : { status }),
} as SessionUpdate);

function fixture(turns: SessionUpdate[][]) {
  const dom = renderer();
  const envelopes: OutEnvelope[] = [];
  let turn = 0;
  const mock = createMockAgent({
    prompt: async () => {
      for (const update of turns[turn++] ?? []) mock.emitSessionUpdate("s1", update);
      await settle();
      return { stopReason: "end_turn" };
    },
  });
  const chat = createChatAggregate({ agentDefinition: { command: "mock" }, cwd: "/ws", chatId: "c", deps: {
    spawnAgent: () => ({ child: {} as ChildProcess, mechanism: "posix" as const, exited: new Promise(() => {}),
      onStderrLine() {}, onCrash() {}, async kill() {}, forceKill() {} }),
    createConnection: (_: unknown, hooks: { onUpdate(p: unknown): void }) => {
      const conn = client({ name: "tool-replacement-test" }).onNotification(methods.client.session.update, ctx => {
        deliverV1(hooks, ctx.params);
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
  } });
  return { chat, dom, envelopes };
}

async function run(turns: SessionUpdate[][]) {
  const f = fixture(turns);
  try {
    await f.chat.start();
    for (const _ of turns) await f.chat.prompt("hello");
    return f;
  } finally { await f.chat.dispose(); }
}

/** The tool row's content element: children[0] is the head, children[1] the body holding .content. */
function contentEl(row: Element): Element {
  assert.equal(row.children.length, 2, "tool row = head + body");
  const content = row.children[1].querySelector(".content");
  assert.ok(content, "tool row content sink");
  return content;
}

describe("tool replacement", () => {
  it("reducer: A then AB is a replacement (AB, never AAB); [] clears content and html", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall("t1"));
    r.apply(toolUpdate("t1", [toolContent("A")]));
    r.apply(toolUpdate("t1", [toolContent("AB")]));
    const tool = () => r.snapshot().find(i => i.type === "tool") as unknown as { content: string; html: string };
    assert.equal(tool().content, "AB");
    assert.equal(tool().html, renderMarkdown("AB"));
    r.apply(toolUpdate("t1", []));
    assert.equal(tool().content, "");
    assert.equal(tool().html, "");
  });

  it("SDK→aggregate→actual renderer: A then AB→[] keeps one row with AB then empty content and empty host HTML", async () => {
    const f = await run([[
      toolCall("t1"),
      toolUpdate("t1", [toolContent("A")]),
      toolUpdate("t1", [toolContent("AB")]),
      toolUpdate("t1", [], "completed"),
    ]]);
    const rows = f.dom.rows();
    // 06.3-11: rows include the client-owned prompt echo before the tool row.
    assert.equal(rows.length, 2);
    assert.ok(rows[0].className === "row user");
    const toolRow = rows.find(r => r.dataset.id.startsWith("tool-"))!;
    assert.ok(toolRow, "a single tool row across all replacements");
    const sink = contentEl(toolRow);
    // An intermediate full patch carries AB (replacement, never AAB) with host html.
    const abPatch = f.envelopes.find(e => e.op.kind === "patch" && (e.op as { patch: { content?: string } }).patch.content === "AB");
    assert.ok(abPatch, "an emitted patch carries the AB replacement snapshot");
    assert.equal((abPatch!.op as { patch: { html?: string } }).patch.html, renderMarkdown("AB"));
    // The last patch ([]) is what the renderer displays: cleared content and html.
    const last = f.envelopes[f.envelopes.length - 1];
    assert.ok(last.op.kind === "patch" && last.op.patch.type === "tool");
    const patchTool = last.op.patch as { content: string; html: string; status: string };
    assert.equal(patchTool.content, "");
    assert.equal(patchTool.html, "");
    assert.equal(patchTool.status, "done");
    assert.equal(sink.innerHTML, "", "content sink displays the cleared snapshot");
  });

  it("06.2-16 B15: the actual renderer keeps the SAME row and sink elements across the replacement sequence", async () => {
    const f = await run([[
      toolCall("t1"),
      toolUpdate("t1", [toolContent("A")]),
      toolUpdate("t1", [toolContent("AB")]),
      toolUpdate("t1", [], "completed"),
    ]]);
    const rows = f.dom.rows();
    assert.equal(rows.length, 2);
    const row = rows.find(r => r.dataset.id.startsWith("tool-"))!;
    const sink = contentEl(row);
    // replay the recorded patches once more directly — the handle must update in place
    for (const envelope of f.envelopes) {
      if (envelope.op.kind === "patch") {
        f.dom.receive({ t: "op", chatId: "c", rev: 100 + envelope.rev, op: envelope.op });
      }
    }
    const afterRows = f.dom.rows();
    assert.equal(afterRows.length, 2);
    const afterRow = afterRows.find(r => r.dataset.id.startsWith("tool-"))!;
    assert.ok(afterRow === row, "row element identity preserved across keyed updates");
    assert.ok(contentEl(afterRow) === sink, "content sink identity preserved");
    assert.equal(sink.innerHTML, "", "cleared snapshot still displays");
  });

  it("keeps null and omitted updates distinct from []: null/omitted retain, [] clears, nonempty restores", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall("t1"));
    r.apply(toolUpdate("t1", [toolContent("AB")]));
    const tool = () => r.snapshot().find(i => i.type === "tool") as unknown as
      { content: string; html: string; title: string; kind: string; status: string };
    // omitted content: status-only update must not touch content
    r.apply(toolUpdate("t1", undefined, "in_progress"));
    assert.equal(tool().content, "AB");
    // explicit null content (SDK nullable field) also retains
    r.apply({ ...toolUpdate("t1", [toolContent("ignored")]), content: null } as unknown as SessionUpdate);
    assert.equal(tool().content, "AB");
    // null title/kind/status cannot corrupt the string/status vocabulary
    r.apply({ ...toolUpdate("t1"), title: null, kind: null, status: null } as unknown as SessionUpdate);
    assert.equal(tool().title, "T"); assert.equal(tool().kind, "execute");
    assert.equal(tool().status, "running");
    // [] clears
    r.apply(toolUpdate("t1", []));
    assert.equal(tool().content, ""); assert.equal(tool().html, "");
    // a later nonempty array restores
    r.apply(toolUpdate("t1", [toolContent("back")]));
    assert.equal(tool().content, "back"); assert.equal(tool().html, renderMarkdown("back"));
  });

  it("cap semantics: cap-1 stays, cap truncates, cap+1 truncates, and a short snapshot after saturation replaces cleanly", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall("t1"));
    r.apply(toolUpdate("t1", [toolContent("x".repeat(TOOL_TEXT_CAP - 1))]));
    const tool = () => r.snapshot().find(i => i.type === "tool") as unknown as { content: string };
    assert.equal(tool().content.length, TOOL_TEXT_CAP - 1);
    r.apply(toolUpdate("t1", [toolContent("y".repeat(TOOL_TEXT_CAP))]));
    assert.equal(tool().content, "y".repeat(TOOL_TEXT_CAP));
    r.apply(toolUpdate("t1", [toolContent("z".repeat(TOOL_TEXT_CAP + 1))]));
    assert.equal(tool().content, "z".repeat(TOOL_TEXT_CAP));
    r.apply(toolUpdate("t1", [toolContent("short")]));
    assert.equal(tool().content, "short");
  });

  it("identical repeated snapshots are semantically idempotent; empty text block and multiple text blocks flatten to one snapshot", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall("t1"));
    const tool = () => r.snapshot().find(i => i.type === "tool") as unknown as { content: string; html: string };
    r.apply(toolUpdate("t1", [toolContent("AB")]));
    r.apply(toolUpdate("t1", [toolContent("AB")]));
    r.apply(toolUpdate("t1", [toolContent("AB")]));
    assert.equal(tool().content, "AB");
    // multiple text blocks inside one snapshot concatenate within that snapshot
    r.apply(toolUpdate("t1", [toolContent("a"), toolContent("b")]));
    assert.equal(tool().content, "ab");
    assert.equal(tool().html, renderMarkdown("ab"));
    // an empty text block is a concrete clear
    r.apply(toolUpdate("t1", [toolContent("")]));
    assert.equal(tool().content, ""); assert.equal(tool().html, "");
  });

  it("unknown tool IDs never create rows; emitted patches replay to an independent expected row", () => {
    const r = createV1TimelineReducer("c");
    assert.equal(r.apply(toolUpdate("ghost", [toolContent("x")])), null);
    assert.equal(r.snapshot().length, 0);
    r.apply(toolCall("t1"));
    const patches: Array<Record<string, unknown>> = [];
    for (const content of ["A", "AB", "", "AB"]) {
      const env = r.apply(toolUpdate("t1", content === "" ? [] : [toolContent(content)]));
      assert.ok(env && env.op.kind === "patch");
      patches.push(structuredClone((env.op as { patch: unknown }).patch) as Record<string, unknown>);
    }
    // Replay the recorded full patches into an independent expected row.
    const expected = patches[patches.length - 1];
    for (const p of patches) {
      assert.equal(p.id, "tool-1"); assert.equal(p.type, "tool");
    }
    assert.equal(expected.content, "AB");
    assert.equal(expected.html, renderMarkdown("AB"));
    const tool = r.snapshot().find(i => i.type === "tool") as unknown as { content: string; html: string };
    assert.deepEqual({ content: tool.content, html: tool.html }, { content: "AB", html: renderMarkdown("AB") });
  });

  it("actual sink renders adversarial tool markdown only through the host html field", async () => {
    const payload = "<script>alert(1)</script> [x](javascript:alert(1)) **ok** ![i](javascript:foo)";
    const f = await run([[
      toolCall("t1"),
      toolUpdate("t1", [toolContent(payload.slice(0, 20))]),
      toolUpdate("t1", [toolContent(payload)]),
    ]]);
    const rows = f.dom.rows();
    assert.equal(rows.length, 2); // prompt echo + tool row
    const sink = contentEl(rows.find(r => r.dataset.id.startsWith("tool-"))!);
    assert.equal(sink.innerHTML, renderMarkdown(payload));
    assertSafeHtml(sink.innerHTML, "tool content sink");
    // every emitted tool patch carries safe host html
    for (const envelope of f.envelopes) {
      if (envelope.op.kind === "patch" && envelope.op.patch.type === "tool") {
        assertSafeHtml(String((envelope.op.patch as { html?: string }).html ?? ""), `patch rev ${envelope.rev}`);
      }
    }
  });
});
