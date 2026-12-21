// V7 P: the v2 draft subagent members normalized into the internal child ops.
// Pure table-driven checks: every patch is explicit keep/clear/set, every known
// field is shape-guarded, and an unknown child state keeps its discriminator.

import assert from "node:assert/strict";
import {
  adaptV2SessionMessage,
  adaptV2SessionMessageChunk,
  adaptV2SubagentUpdate,
  statePatchOfForeground,
} from "../src/protocol/v2/subagentWire.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";

const update = (fields: Record<string, unknown>) =>
  ({ sessionUpdate: "subagent_update", ...fields });

describe("v2 subagent wire (V7)", () => {
  it("maps every subagent_update field into an explicit patch", () => {
    const ops = adaptV2SubagentUpdate(update({
      sessionId: "child-1",
      title: "Researcher",
      description: null,
      capabilities: { cancel: {} },
      state: { state: "running" },
      cwd: "/w/child",
      additionalDirectories: ["/w/extra"],
    }));
    assert.ok(ops !== undefined);
    assert.equal(ops.childSessionId, "child-1");
    assert.deepEqual(ops.title, { kind: "set", value: "Researcher" });
    assert.deepEqual(ops.description, { kind: "clear" });
    assert.deepEqual(ops.capabilities, { kind: "set", value: { cancel: {} } });
    assert.deepEqual(ops.state, { kind: "set", value: { kind: "running" } });
    assert.deepEqual(ops.dirs.cwd, { kind: "set", value: "/w/child" });
    assert.deepEqual(ops.dirs.additionalDirectories, { kind: "set", value: ["/w/extra"] });
  });

  it("keeps omitted fields as unchanged and null as clear", () => {
    const ops = adaptV2SubagentUpdate(update({
      sessionId: "child-2",
      title: null,
      capabilities: null,
      state: null,
      cwd: null,
      additionalDirectories: null,
    }));
    assert.ok(ops !== undefined);
    assert.deepEqual(ops.title, { kind: "clear" });
    assert.deepEqual(ops.description, { kind: "unchanged" });
    assert.deepEqual(ops.capabilities, { kind: "clear" });
    assert.deepEqual(ops.state, { kind: "clear" });
    assert.deepEqual(ops.dirs.cwd, { kind: "clear" });
    assert.deepEqual(ops.dirs.additionalDirectories, { kind: "clear" });
  });

  it("keeps the idle stop reason and usage, and preserves an unknown state", () => {
    const idle = adaptV2SubagentUpdate(update({
      sessionId: "c",
      state: { state: "idle", stopReason: "cancelled", usage: { totalTokens: 3 } },
    }));
    assert.deepEqual(idle?.state, {
      kind: "set",
      value: { kind: "idle", stopReason: "cancelled", usage: { totalTokens: 3 } },
    });
    const noReason = adaptV2SubagentUpdate(update({ sessionId: "c", state: { state: "idle" } }));
    assert.deepEqual(noReason?.state, { kind: "set", value: { kind: "idle", stopReason: undefined, usage: undefined } });
    const custom = adaptV2SubagentUpdate(update({
      sessionId: "c",
      state: { state: "_com.example/paused", progress: 2 },
    }));
    assert.deepEqual(custom?.state, {
      kind: "set",
      value: { kind: "unknown-discriminator", tag: "_com.example/paused", payload: { progress: 2 } },
    });
    const unknown = adaptV2SubagentUpdate(update({ sessionId: "c", state: { state: "unknown" } }));
    assert.deepEqual(unknown?.state, { kind: "set", value: { kind: "unknown" } });
  });

  it("drops a malformed known subagent_update instead of attaching it", () => {
    assert.equal(adaptV2SubagentUpdate({ sessionUpdate: "subagent_update" }), undefined);
    assert.equal(adaptV2SubagentUpdate(update({ sessionId: "", title: "x" })), undefined);
    assert.equal(adaptV2SubagentUpdate(update({ sessionId: "c", title: 4 })), undefined);
    assert.equal(adaptV2SubagentUpdate(update({ sessionId: "c", capabilities: "yes" })), undefined);
    assert.equal(adaptV2SubagentUpdate(update({ sessionId: "c", state: { progress: 1 } })), undefined);
    assert.equal(adaptV2SubagentUpdate({ sessionUpdate: "session_message", sessionId: "c" }), undefined);
  });

  it("maps a child state_update onto the existing work-state views", () => {
    assert.deepEqual(statePatchOfForeground({ kind: "foregroundState", state: "running" }), {
      kind: "set", value: { kind: "running" },
    });
    assert.deepEqual(statePatchOfForeground({ kind: "foregroundState", state: "requires_action" }), {
      kind: "set", value: { kind: "requires_action" },
    });
    assert.deepEqual(statePatchOfForeground({ kind: "foregroundState", state: "idle", stopReason: "error" }), {
      kind: "set", value: { kind: "idle", stopReason: "error" },
    });
    assert.deepEqual(statePatchOfForeground({ kind: "foregroundState", state: "idle" }), {
      kind: "set", value: { kind: "idle", stopReason: null },
    });
    assert.deepEqual(statePatchOfForeground({ kind: "foregroundState", state: "unknown" }), {
      kind: "set", value: { kind: "unknown" },
    });
    assert.deepEqual(statePatchOfForeground({ kind: "foregroundState", state: "_custom" }), {
      kind: "set", value: { kind: "unknown-discriminator", tag: "_custom", payload: {} },
    });
    // The normalizer keeps a custom discriminator's payload; the child view
    // preserves it verbatim instead of inventing an outcome.
    const custom = normalizeV2Update({
      sessionUpdate: "state_update",
      state: "_com.example/paused",
      progress: 2,
    });
    assert.deepEqual(custom, [{
      kind: "foregroundState",
      state: "_com.example/paused",
      statePayload: { progress: 2 },
    }]);
    const foreground = custom[0];
    assert.ok(foreground !== undefined && foreground.kind === "foregroundState");
    assert.deepEqual(statePatchOfForeground(foreground), {
      kind: "set",
      value: { kind: "unknown-discriminator", tag: "_com.example/paused", payload: { progress: 2 } },
    });
  });

  it("maps session_message identity patches and content replacement", () => {
    const ops = adaptV2SessionMessage({
      sessionUpdate: "session_message",
      messageId: "m1",
      senderSessionId: "root",
      recipientSessionId: null,
      content: [{ type: "text", text: "hi" }],
    });
    assert.ok(ops !== undefined);
    assert.deepEqual(ops.senderSessionId, { kind: "set", value: "root" });
    assert.deepEqual(ops.recipientSessionId, { kind: "clear" });
    assert.deepEqual(ops.senderMessageId, { kind: "unchanged" });
    assert.deepEqual(ops.content, { kind: "set", value: [{ type: "text", text: "hi" }] });

    const cleared = adaptV2SessionMessage({
      sessionUpdate: "session_message",
      messageId: "m1",
      content: [],
    });
    assert.deepEqual(cleared?.content, { kind: "clear" });
    const nulled = adaptV2SessionMessage({
      sessionUpdate: "session_message",
      messageId: "m1",
      content: null,
    });
    assert.deepEqual(nulled?.content, { kind: "clear" });
    const metadataOnly = adaptV2SessionMessage({
      sessionUpdate: "session_message",
      messageId: "m1",
      recipientMessageId: "m2",
    });
    assert.deepEqual(metadataOnly?.content, { kind: "unchanged" });
    assert.deepEqual(metadataOnly?.recipientMessageId, { kind: "set", value: "m2" });
  });

  it("drops malformed known session_message shapes", () => {
    assert.equal(adaptV2SessionMessage({ sessionUpdate: "session_message", messageId: "" }), undefined);
    assert.equal(adaptV2SessionMessage({
      sessionUpdate: "session_message",
      messageId: "m1",
      content: "text",
    }), undefined);
    assert.equal(adaptV2SessionMessage({
      sessionUpdate: "session_message",
      messageId: "m1",
      senderSessionId: 7,
    }), undefined);
    assert.equal(adaptV2SessionMessageChunk({ sessionUpdate: "session_message_chunk", messageId: "m1" }), undefined);
    assert.equal(adaptV2SessionMessageChunk({
      sessionUpdate: "session_message_chunk",
      messageId: "m1",
      content: { text: "no type" },
    }), undefined);
    const chunk = adaptV2SessionMessageChunk({
      sessionUpdate: "session_message_chunk",
      messageId: "m1",
      content: { type: "text", text: "hello " },
    });
    assert.deepEqual(chunk?.contentBlock, { type: "text", text: "hello " });
  });
});
