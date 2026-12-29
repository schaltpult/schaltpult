// 01-12 (CR-01): tool_call_update content is a REPLACEMENT collection, not an
// append delta. Covers the reducer contract and the full SDK → ChatAggregate →
// actual-renderer path, mirroring streamAggregation.e2e's capture pattern.

import assert from "node:assert/strict";
import { deliverV1, createV1TimelineReducer } from "./support/v1Updates.js";
import { client, methods, type SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import type { ToolItem } from "../src/timeline/types.js";
import { renderMarkdown } from "../src/timeline/markdown";
import { createMockAgent } from "./mocks/agent";
import { TOOL_TEXT_CAP } from "../src/timeline/toolContent";
import { assertSafeHtml } from "./mocks/safeHtml";
import { renderer, type Element } from "./support/fakeDom.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { settle } from "./support/ticks.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { noopLog } from "../src/util/log.js";
import {
  toolCall as rawToolCall,
  toolCallUpdate as rawToolCallUpdate,
  toolTextContent,
} from "./support/toolFixtures.js";


/** ToolCallContent text wrapper: {type:"content",content:{type:"text",...}}. */
const toolContent = toolTextContent;
const toolCall = (toolCallId: string, content?: unknown[]): SessionUpdate =>
  rawToolCall({ toolCallId, kind: "execute", status: "pending", content });
const toolUpdate = (toolCallId: string, content?: unknown[], status?: string): SessionUpdate =>
  rawToolCallUpdate({
    toolCallId,
    ...(content === undefined ? {} : { content }),
    ...(status === undefined ? {} : { status }),
  });

/** The single tool row in a reducer snapshot. */
function toolRow(r: ReturnType<typeof createV1TimelineReducer>): ToolItem {
  const item = r.snapshot().find((i): i is ToolItem => i.type === "tool");
  if (item === undefined) throw new Error("expected a tool row");
  return item;
}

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
    spawnAgent: () => fakeSpawned(),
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
    assert.equal(toolRow(r).content, "AB");
    assert.equal(toolRow(r).html, renderMarkdown("AB"));
    r.apply(toolUpdate("t1", []));
    assert.equal(toolRow(r).content, "");
    assert.equal(toolRow(r).html, "");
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
    // omitted content: status-only update must not touch content
    r.apply(toolUpdate("t1", undefined, "in_progress"));
    assert.equal(toolRow(r).content, "AB");
    // explicit null content (SDK nullable field) also retains
    r.apply({ ...toolUpdate("t1", [toolContent("ignored")]), content: null });
    assert.equal(toolRow(r).content, "AB");
    // null title/kind/status cannot corrupt the string/status vocabulary
    r.apply({ ...toolUpdate("t1"), title: null, kind: null, status: null });
    assert.equal(toolRow(r).title, "T"); assert.equal(toolRow(r).kind, "execute");
    assert.equal(toolRow(r).status, "running");
    // [] clears
    r.apply(toolUpdate("t1", []));
    assert.equal(toolRow(r).content, ""); assert.equal(toolRow(r).html, "");
    // a later nonempty array restores
    r.apply(toolUpdate("t1", [toolContent("back")]));
    assert.equal(toolRow(r).content, "back"); assert.equal(toolRow(r).html, renderMarkdown("back"));
  });

  it("cap semantics: cap-1 stays, cap truncates, cap+1 truncates, and a short snapshot after saturation replaces cleanly", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall("t1"));
    r.apply(toolUpdate("t1", [toolContent("x".repeat(TOOL_TEXT_CAP - 1))]));
    assert.equal(toolRow(r).content.length, TOOL_TEXT_CAP - 1);
    r.apply(toolUpdate("t1", [toolContent("y".repeat(TOOL_TEXT_CAP))]));
    assert.equal(toolRow(r).content, "y".repeat(TOOL_TEXT_CAP));
    r.apply(toolUpdate("t1", [toolContent("z".repeat(TOOL_TEXT_CAP + 1))]));
    assert.equal(toolRow(r).content, "z".repeat(TOOL_TEXT_CAP));
    r.apply(toolUpdate("t1", [toolContent("short")]));
    assert.equal(toolRow(r).content, "short");
  });

  it("identical repeated snapshots are semantically idempotent; empty text block and multiple text blocks flatten to one snapshot", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall("t1"));
    r.apply(toolUpdate("t1", [toolContent("AB")]));
    r.apply(toolUpdate("t1", [toolContent("AB")]));
    r.apply(toolUpdate("t1", [toolContent("AB")]));
    assert.equal(toolRow(r).content, "AB");
    // multiple text blocks inside one snapshot concatenate within that snapshot
    r.apply(toolUpdate("t1", [toolContent("a"), toolContent("b")]));
    assert.equal(toolRow(r).content, "ab");
    assert.equal(toolRow(r).html, renderMarkdown("ab"));
    // an empty text block is a concrete clear
    r.apply(toolUpdate("t1", [toolContent("")]));
    assert.equal(toolRow(r).content, ""); assert.equal(toolRow(r).html, "");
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
    const tool = toolRow(r);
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
