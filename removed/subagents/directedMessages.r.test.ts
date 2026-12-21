// Extracted from ./directedMessages.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 19-06 (MSG-01..05): directed-message table tests — chunk-first creation,
// upsert patch semantics, host-computed labels, link resolution, participant
// diagnostics — plus the structural no-forwarding source scan.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import {
  adaptSessionMessage,
  adaptSessionMessageChunk,
  type SessionMessageWire,
} from "../../src/protocol/subagentWire.js";
import { createDirectedMessageStore, type DirectedMessageStore, ROOT_CONVERSATION_LABEL } from "../../src/subagents/directedMessages.js";
import { createTimelineReducer, type DirectedMessageItem, type Envelope } from "../../src/timeline/reducer.js";

const KNOWN = new Set(["root-s", "child-a", "child-b"]);

let storeSeq = 0;

function makeStore(enclosing: string, extraPorts?: { displayNameOf?(sessionId: string): string | undefined }) {
  const items: DirectedMessageItem[] = [];
  const diagnostics: string[] = [];
  // 31-04: the real reducer decides append-vs-patch; ops are recorded so the
  // store's call pattern is asserted against the production op shape.
  const reducer = createTimelineReducer(`dm-store-${++storeSeq}`, { log: () => {} });
  const ops: Envelope["op"][] = [];
  let seq = 0;
  const store: DirectedMessageStore = createDirectedMessageStore({
    applyItem: (item) => {
      const index = items.findIndex((i) => i.messageId === item.messageId);
      if (index === -1) items.push(item);
      else items[index] = item;
      const envelope = reducer.applyDirectedMessage(item);
      if (envelope !== null) ops.push(envelope.op);
    },
    nextId: () => `dm-${++seq}`,
    render: (text) => `<p>${text}</p>`,
    diagnostic: (_kind, message) => diagnostics.push(message),
    isKnownParticipant: (sessionId) => KNOWN.has(sessionId),
    ...(extraPorts?.displayNameOf !== undefined ? { displayNameOf: extraPorts.displayNameOf } : {}),
  });
  return {
    items,
    diagnostics,
    ops,
    rows: () => reducer.snapshot(),
    restore: (items: readonly DirectedMessageItem[]) => store.restore(items),
    chunk: (messageId: string, text: string, content?: Record<string, unknown>) =>
      store.applyChunk(
        adaptSessionMessageChunk({
          sessionUpdate: "session_message_chunk",
          messageId,
          content: content ?? { type: "text", text },
        } as never),
        enclosing,
      ),
    upsert: (fields: Record<string, unknown>, messageId = "m1") =>
      store.applyUpsert(
        adaptSessionMessage({
          sessionUpdate: "session_message",
          messageId,
          ...fields,
        } as SessionMessageWire),
        enclosing,
      ),
  };
}

describe("subagents/directedMessages (19-06)", () => {

  it("FIX-09 (A-19): a text chunk still yields its exact text (regression)", () => {
    const s = makeStore("root-s");
    s.chunk("m1", "plain");
    assert.equal(s.items[0]!.content, "plain");
    assert.equal(s.items[0]!.html, "<p>plain</p>");
  });

  it("FIX-09: a later concrete array replaces accumulated content; subsequent chunks append after the replacement", () => {
    const s = makeStore("root-s");
    s.chunk("m1", "staged");
    s.upsert({ content: [{ type: "text", text: "REPLACED" }] });
    assert.equal(s.items[0]!.content, "REPLACED");
    s.chunk("m1", "tail");
    assert.equal(s.items[0]!.content, "REPLACEDtail");
  });

  it("31-04 (POST-01): chunk-first creation is one append, later chunks are patches with the same id — one row, never a duplicate", () => {
    const s = makeStore("child-a");
    s.chunk("m1", "hel");
    assert.equal(s.ops.length, 1, "the first chunk is exactly one op");
    assert.equal(s.ops[0]!.kind, "append", "a new message id appends once");
    const appendedId = s.ops[0]!.kind === "append" ? s.ops[0]!.item.id : undefined;

    s.chunk("m1", "lo");
    assert.equal(s.ops.length, 2, "the second chunk is exactly one op");
    assert.equal(s.ops[1]!.kind, "patch", "an existing message id patches, never appends");
    assert.equal(s.ops[1]!.kind === "patch" ? s.ops[1]!.id : undefined, appendedId, "the patch keeps the row id");
    assert.equal(s.rows().length, 1, "the timeline holds exactly one row for this messageId");

    // A whole-message upsert of an existing id is a patch too; a new id appends.
    s.upsert({ content: [{ type: "text", text: "replaced" }] });
    assert.equal(s.ops.length, 3);
    assert.equal(s.ops[2]!.kind, "patch");
    s.upsert({}, "m2");
    assert.equal(s.ops.length, 4);
    assert.equal(s.ops[3]!.kind, "append");
    assert.equal(s.rows().length, 2, "one row per messageId");
  });

  it("35-02: the port result is used verbatim — the store never composes or rewrites the roster display name", () => {
    const s = makeStore("root-s", { displayNameOf: () => "association → own → Subagent N" });
    s.upsert({ senderSessionId: "root-s", recipientSessionId: "child-a" });
    assert.equal(s.items[0]!.label, "To association → own → Subagent N");
  });

  it("35-02: no port at all → raw-sessionId and generic-tier labels are byte-identical to the pre-port contract", () => {
    const root = makeStore("root-s");
    root.upsert({ senderSessionId: "root-s", recipientSessionId: "child-a" });
    assert.equal(root.items[0]!.label, "To child-a");

    const none = makeStore("root-s");
    none.upsert({ senderSessionId: "root-s" });
    assert.equal(none.items[0]!.label, "Inter-session message");

    const bare = makeStore("root-s");
    bare.upsert({});
    assert.equal(bare.items[0]!.label, "Directed message");
  });

  it("35-02 (SC-1): the root session renders through the shared host constant in a child store's counterpart row", () => {
    const s = makeStore("child-a", { displayNameOf: (sid) => (sid === "root-s" ? ROOT_CONVERSATION_LABEL : undefined) });
    s.upsert({ senderSessionId: "root-s", recipientSessionId: "child-a" });
    assert.equal(s.items[0]!.label, `From ${ROOT_CONVERSATION_LABEL}`);
    assert.equal(s.items[0]!.label, "From Root conversation");
  });

  it("structural: directedMessages has no path to forwarding, prompting or queue insertion", () => {
    const source = fs.readFileSync("src/subagents/directedMessages.ts", "utf8");
    for (const forbidden of ["promptQueue", "enqueue", "composer", "session/prompt", "sessionMessage/send"]) {
      assert.equal(source.includes(forbidden), false, `directedMessages must not reference ${forbidden}`);
    }
  });
});
