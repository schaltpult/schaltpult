// 19-06 (MSG-01..05): directed-message table tests — chunk-first creation,
// upsert patch semantics, host-computed labels, link resolution, participant
// diagnostics — plus the structural no-forwarding source scan.

import assert from "node:assert/strict";
import {
  adaptSessionMessage,
  adaptSessionMessageChunk,
  type SessionMessageWire,
} from "../../src/protocol/subagentWire.js";
import { createDirectedMessageStore, DIRECTED_LINK_TITLES, type DirectedMessageStore } from "../../src/subagents/directedMessages.js";
import { createTimelineReducer } from "../../src/timeline/reducer.js";
import type { DirectedMessageItem, Envelope } from "../../src/timeline/types.js";
import { noopLog } from "../../src/util/log.js";

const KNOWN = new Set(["root-s", "child-a", "child-b"]);

let storeSeq = 0;

function makeStore(enclosing: string, extraPorts?: { displayNameOf?(sessionId: string): string | undefined }) {
  const items: DirectedMessageItem[] = [];
  const diagnostics: string[] = [];
  // 31-04: the real reducer decides append-vs-patch; ops are recorded so the
  // store's call pattern is asserted against the production op shape.
  const reducer = createTimelineReducer(`dm-store-${++storeSeq}`, { log: noopLog });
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
  it("FIX-09 (A-19): chunk-first image block becomes a labeled, non-empty directed item — no payload leakage", () => {
    const s = makeStore("root-s");
    const returned = s.chunk("m1", "ignored", { type: "image", data: "AAAA" });
    assert.equal(returned, true);
    assert.equal(s.items[0]!.type, "sessionMessage");
    assert.equal(s.items[0]!.content, "[Unsupported content: image]");
    assert.equal(s.items[0]!.html, "<p>[Unsupported content: image]</p>");
    assert.ok(!s.items[0]!.content.includes("AAAA"), "raw payload never reaches content");
    assert.ok(!s.items[0]!.html.includes("AAAA"), "raw payload never reaches html");
    assert.equal(s.items[0]!.label, "Directed message");
    assert.equal(s.items[0]!.identity, "pending");
    assert.deepEqual(s.items[0]!.participants, {});
    assert.equal(s.items[0]!.references.state, "none");
  });

  it("FIX-09 (A-19): chunk append of a non-text block to an existing text item inserts no separator", () => {
    const s = makeStore("root-s");
    s.chunk("m1", "already here");
    s.chunk("m1", "ignored", { type: "image", data: "AAAA" });
    assert.equal(
      s.items[0]!.content,
      "already here[Unsupported content: image]",
      "append keeps existing.content + projection with no inserted separator",
    );
    assert.ok(!s.items[0]!.html.includes("AAAA"));
  });

  it("FIX-09 (A-19): mixed blocks project in wire order; every non-text block contributes exactly one label", () => {
    const s = makeStore("root-s");
    s.upsert({
      content: [
        { type: "text", text: "hi" },
        { type: "image", data: "AAAA" },
        { type: "resource_link", uri: "file:///tmp/x" },
        { type: "mystery", data: "PAYLOAD-XYZ" },
      ],
    });
    assert.equal(
      s.items[0]!.content,
      "hi\n[Unsupported content: image]\n[Unsupported content: resource_link]\n[Unsupported content: mystery]",
      "whole-message content is a deterministic projection in wire order",
    );
    assert.equal(s.items[0]!.html, "<p>hi\n[Unsupported content: image]\n[Unsupported content: resource_link]\n[Unsupported content: mystery]</p>");
    for (const payload of ["AAAA", "file:///tmp/x", "PAYLOAD-XYZ"]) {
      assert.ok(!s.items[0]!.content.includes(payload), `${payload} never reaches content`);
      assert.ok(!s.items[0]!.html.includes(payload), `${payload} never reaches html`);
    }
  });

  it("FIX-09: two text blocks join with a single \\n (UI-SPEC multi-block join applies to text+text too)", () => {
    const s = makeStore("root-s");
    s.upsert({ content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] });
    assert.equal(s.items[0]!.content, "a\nb", "single-\\n join replaces the previous empty-string concatenation");
    assert.equal(s.items[0]!.html, "<p>a\nb</p>");
  });
  it("continues from restored content rather than discarded staged chunks", () => {
    const s = makeStore("root-s");
    s.chunk("m1", "before");
    const saved = s.items.slice();
    s.chunk("m1", " discarded");
    s.restore(saved);
    s.chunk("m1", " after");
    assert.equal(s.items[0]!.content, "before after");
  });
  it("MSG-01/02 table: chunk-first pending identity; upsert patches; omitted/null/content:[]/replace/append semantics; chunks never touch identity", () => {
    const s = makeStore("root-s");
    s.chunk("m1", "hel");
    s.chunk("m1", "lo");
    let entry = s.items[0]!;
    assert.equal(entry.identity, "pending", "chunk-first creates a pending-identity entry");
    assert.equal(entry.content, "hello");
    assert.equal(entry.html, "<p>hello</p>", "content renders through the same render port (MSG-03)");
    assert.deepEqual(entry.participants, {});

    // metadata-late upsert patches participants/references without clearing content
    s.upsert({ senderSessionId: "root-s", recipientSessionId: "child-a", senderMessageId: "rm-1" });
    entry = s.items[0]!;
    assert.equal(entry.identity, "known");
    assert.deepEqual(entry.participants, { sender: "root-s", recipient: "child-a" });
    assert.equal(entry.content, "hello", "identity upsert preserves accumulated content");

    // concrete array replaces accumulated content
    s.upsert({ content: [{ type: "text", text: "REPLACED" }] });
    assert.equal(s.items[0]!.content, "REPLACED");

    // later chunks append after replacement
    s.chunk("m1", " +more");
    assert.equal(s.items[0]!.content, "REPLACED +more");

    // content: [] clears
    s.upsert({ content: [] });
    assert.equal(s.items[0]!.content, "");

    // null clears participants (whole-field)
    s.upsert({ senderSessionId: null });
    assert.deepEqual(s.items[0]!.participants, { recipient: "child-a" });

    // a chunk-only sequence after identity never re-touches identity fields
    const before = s.items[0]!.participants;
    s.chunk("m1", "tail");
    assert.deepEqual(s.items[0]!.participants, before);
    assert.equal(s.items.length, 1, "one entry per messageId");
  });

  it("MSG-03: To/From/generic labels are host-computed item fields; entries are neither human nor agent", () => {
    const root = makeStore("root-s");
    root.upsert({ senderSessionId: "root-s", recipientSessionId: "child-a" });
    assert.equal(root.items[0]!.label, "To child-a");

    const child = makeStore("child-a");
    child.upsert({ senderSessionId: "root-s", recipientSessionId: "child-a" });
    assert.equal(child.items[0]!.label, "From root-s");

    const other = makeStore("child-b");
    other.upsert({ senderSessionId: "root-s", recipientSessionId: "child-a" });
    assert.equal(other.items[0]!.label, "Inter-session message");

    assert.equal(root.items[0]!.type, "sessionMessage");
    assert.equal(root.items[0]!.html, "", "no content yet — nothing rendered");
  });

  it("35-02 (SC-1): a displayNameOf port resolving the sender yields `From research` after a chunk-first apply", () => {
    const s = makeStore("root-s", { displayNameOf: (sid) => (sid === "child-a" ? "research" : undefined) });
    s.chunk("m1", "report body");
    s.upsert({ senderSessionId: "child-a", recipientSessionId: "root-s" });
    assert.equal(s.items[0]!.label, "From research");
  });

  it("35-02 (SC-4): port defined but returning undefined for a known participant falls back to the RAW session id", () => {
    const s = makeStore("root-s", { displayNameOf: (sid) => (sid === "child-a" ? "research" : undefined) });
    s.upsert({ senderSessionId: "root-s", recipientSessionId: "child-b" });
    assert.equal(s.items[0]!.label, "To child-b", "no generic tier — the participant is known");
  });

  it("MSG-04: links resolve only against known participants; equal ids never link; unknown participants disable; equal refs unlinked", () => {
    const s = makeStore("root-s");
    s.upsert({ senderSessionId: "root-s", recipientSessionId: "child-a", senderMessageId: "rm-1", recipientMessageId: "ca-9" });
    assert.equal(s.items[0]!.references.state, "linked");

    // equal reference ids → explicitly unlinked, never a silent drop
    const eq = makeStore("root-s");
    eq.upsert({ senderSessionId: "root-s", recipientSessionId: "child-a", senderMessageId: "x", recipientMessageId: "x" });
    assert.equal(eq.items[0]!.references.state, "unlinked");

    // live message naming an unannounced participant → disabled link, content retained
    const ghost = makeStore("root-s");
    ghost.upsert({ senderSessionId: "root-s", recipientSessionId: "ghost-s" });
    assert.equal(ghost.items[0]!.references.state === undefined ? "none" : ghost.items[0]!.references.state, "none");
    ghost.upsert({ senderMessageId: "a", recipientMessageId: "b" });
    assert.equal(ghost.items[0]!.references.state, "disabled");
    assert.deepEqual(ghost.diagnostics.filter((d) => d.includes("unannounced")).length >= 1, true);
    assert.equal(ghost.items.length, 1, "content retained under the known enclosing transcript");

    // equal message ids across two transcripts stay separate entries (never linked)
    const a = makeStore("child-a");
    const b = makeStore("child-b");
    a.upsert({ senderSessionId: "child-a", recipientSessionId: "child-b" }, "shared-m");
    b.upsert({ senderSessionId: "child-b", recipientSessionId: "child-a" }, "shared-m");
    assert.deepEqual(a.items[0]!.participants, { sender: "child-a", recipient: "child-b" });
    assert.deepEqual(b.items[0]!.participants, { sender: "child-b", recipient: "child-a" });
  });

  it("35 WR-01: linkable is anchored on the enclosing session being a participant — child↔child on the root is inert", () => {
    // anchored root↔child exchange: live link
    const root = makeStore("root-s");
    root.upsert({ senderSessionId: "root-s", recipientSessionId: "child-a", senderMessageId: "rm-1", recipientMessageId: "ca-1" });
    assert.equal(root.items[0]!.references.state, "linked");
    assert.deepEqual(root.items[0]!.link, { linkable: true, linkTitle: "" });

    // child↔child exchange displayed on the root transcript: references are
    // still "linked", but the root is not a participant — the click handler
    // would no-op, so the affordance must be the muted inert label.
    const bystander = makeStore("root-s");
    bystander.upsert({ senderSessionId: "child-a", recipientSessionId: "child-b", senderMessageId: "ca-1", recipientMessageId: "cb-1" });
    assert.equal(bystander.items[0]!.references.state, "linked");
    assert.deepEqual(bystander.items[0]!.link, { linkable: false, linkTitle: DIRECTED_LINK_TITLES.unlinked });

    // the same exchange anchored in a child store keeps its live link
    const child = makeStore("child-a");
    child.upsert({ senderSessionId: "child-a", recipientSessionId: "child-b", senderMessageId: "ca-1", recipientMessageId: "cb-1" });
    assert.deepEqual(child.items[0]!.link, { linkable: true, linkTitle: "" });
  });

  it("MSG-05: sender==recipient and enclosing-mismatch produce consistency diagnostics without rerouting content", () => {
    const s = makeStore("root-s");
    s.upsert({ senderSessionId: "child-a", recipientSessionId: "child-a" });
    assert.deepEqual(s.diagnostics.filter((d) => d.includes("sender equals recipient")).length, 1);
    assert.equal(s.items.length, 1, "content retained, not rerouted");

    const bystander = makeStore("root-s");
    bystander.upsert({ senderSessionId: "child-a", recipientSessionId: "child-b" });
    assert.deepEqual(
      bystander.diagnostics.filter((d) => d.includes("matches neither known participant")).length,
      1,
      "enclosing session mismatch diagnosed",
    );
  });
});
