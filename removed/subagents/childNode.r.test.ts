// Extracted from ./childNode.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 19-01 (CHILD-01): child reducer parity — the per-child timeline reducer
// reduces agent/user chunks, tool calls, usage and session info IDENTICALLY
// to a root-style reducer given the same update sequence (same reducer
// constructor, same ports), and rev streams are independent per child.

import assert from "node:assert/strict";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { type TimelineOp } from "../../src/timeline/reducer.js";
import { createChildNode } from "../../src/subagents/childNode.js";

const log = () => {};

type EmittedOp = { childId: string; rev: number; op: TimelineOp };

function child(childId: string, childSessionId: string, lifetime = 1, emitted: EmittedOp[] = []) {
  return createChildNode({
    rootChatId: "chat-1",
    childId,
    childSessionId,
    lifetime,
    ports: { log, onOp: (e) => emitted.push(e) },
  });
}

const agentChunk = (id: string, text: string): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId: id, content: { type: "text", text } });
const userChunk = (id: string, text: string): SessionUpdate =>
  ({ sessionUpdate: "user_message_chunk", messageId: id, content: { type: "text", text } });
const thoughtChunk = (id: string, text: string): SessionUpdate =>
  ({ sessionUpdate: "agent_thought_chunk", messageId: id, content: { type: "text", text } });
const toolCall: SessionUpdate = {
  sessionUpdate: "tool_call",
  toolCallId: "t-1",
  title: "Run tests",
  kind: "execute",
  status: "in_progress",
  content: [{ type: "content", content: { type: "text", text: "starting" } }],
};
const toolUpdate: SessionUpdate = {
  sessionUpdate: "tool_call_update",
  toolCallId: "t-1",
  status: "completed",
  content: [{ type: "content", content: { type: "text", text: "done" } }],
};
const usage: SessionUpdate = { sessionUpdate: "usage_update", used: 42, size: 200, cost: { amount: 0.3, currency: "USD" } };
const info: SessionUpdate = { sessionUpdate: "session_info_update", title: "child own title" };

const SEQUENCE: SessionUpdate[] = [
  agentChunk("m1", "hello "),
  agentChunk("m1", "world"),
  userChunk("m2", "do the thing"),
  thoughtChunk("m3", "thinking"),
  toolCall,
  toolUpdate,
  usage,
  info,
];

describe("subagents/childNode (19-01, CHILD-01)", () => {

  it("view state slots live on the node and survive recreation reads (CHILD-02 seed)", () => {
    const node = child("c1", "child-s1");
    node.setViewState({ scrollAnchor: "agent-1", unreadMarker: "tool-1", pinnedScroll: true });
    assert.deepEqual(node.viewState(), { scrollAnchor: "agent-1", unreadMarker: "tool-1", pinnedScroll: true });
  });
});

// --- 19-04 additions -----------------------------------------------------------

import { adaptSubagentUpdate } from "../../src/protocol/subagentWire.js";
