// 19-01 (CHILD-01): child reducer parity — the per-child timeline reducer
// reduces agent/user chunks, tool calls, usage and session info IDENTICALLY
// to a root-style reducer given the same update sequence (same reducer
// constructor, same ports), and rev streams are independent per child.

import assert from "node:assert/strict";
import { createV1TimelineReducer, createV1ChildNode, messageOps, messageChunkOps } from "../support/v1Updates.js";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { TimelineItem, TimelineOp } from "../../src/timeline/types.js";
import { normalizeV2Update } from "../../src/protocol/v2/normalize.js";
import { childWorkStateView } from "../../src/subagents/childNode.js";
import { noopLog, type Log } from "../../src/util/log.js";
import { createRecordingLog } from "../support/recordingLog.js";

const log = noopLog;

type EmittedOp = { childId: string; rev: number; op: TimelineOp };

function child(childId: string, childSessionId: string, lifetime = 1, emitted: EmittedOp[] = [], logPort: Log = log) {
  return createV1ChildNode({
    rootChatId: "chat-1",
    childId,
    childSessionId,
    lifetime,
    ports: { log: logPort, onOp: (e) => emitted.push(e) },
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
  it("parity table: the same update sequence yields identical item shapes in a child node and a root-style reducer", () => {
    const root = createV1TimelineReducer("chat-1", { log });
    for (const u of SEQUENCE) root.apply(u);
    const rootItems: TimelineItem[] = root.snapshot();

    const node = child("c1", "child-s1");
    for (const u of SEQUENCE) node.apply(u);
    const childItems = node.snapshot().items;

    // 25-01 (FIX-04): each reducer reads the host clock independently;
    // parity is over item shape/content, not the stamp value.
    const withoutStamp = (items: readonly TimelineItem[]) =>
      items.map((item) => {
        const { createdAt: _createdAt, createdAtLabel: _createdAtLabel, ...rest } = item;
        return "endedAt" in rest
          ? { ...rest, endedAt: rest.endedAt === undefined ? undefined : "host-clock" }
          : rest;
      });
    assert.deepEqual(
      withoutStamp(childItems),
      withoutStamp(rootItems),
      "child items must match root reducer items shape-for-shape",
    );
  });

  it("a time-only session_info_update keeps the child's title", () => {
    const node = child("c1", "child-s1");
    node.apply(info);
    node.apply({ sessionUpdate: "session_info_update", updatedAt: "2026-01-01T12:00:00Z" });
    assert.equal(node.ownTitle(), "child own title");
  });

  it("rev streams are independent per child", () => {
    const a = child("c1", "child-a");
    const b = child("c2", "child-b");
    a.apply(agentChunk("m1", "x"));
    a.apply(agentChunk("m2", "y"));
    b.apply(agentChunk("m1", "z"));
    assert.equal(a.snapshot().rev > 0, true);
    assert.equal(b.snapshot().rev, a.snapshot().rev - 1);
  });
});

// --- 19-04 additions -----------------------------------------------------------


const SET = <T,>(value: T) => ({ kind: "set" as const, value });
const CLEAR = { kind: "clear" as const };

describe("subagents/childNode directories & titles (19-04)", () => {
  const parent = { cwd: "/parent/root", additionalDirectories: ["/parent/extra"] };

  it("CHILD-04 table: inheritance, own value, return-to-inheritance, explicit none, invalid diagnosed", () => {
    const node = child("c1", "child-s1");
    const invalid: string[] = [];
    // unreported → parent's effective values
    node.applyDirectories({ cwd: { kind: "keep" }, additionalDirectories: { kind: "keep" } }, () => parent, (f) => invalid.push(f));
    assert.deepEqual(node.effectiveDirs(), { cwd: "/parent/root", additionalDirectories: ["/parent/extra"] });
    // concrete cwd → own value; additionalDirectories still inherited (independent)
    node.applyDirectories({ cwd: SET("/child/own"), additionalDirectories: { kind: "keep" } }, () => parent, (f) => invalid.push(f));
    assert.deepEqual(node.effectiveDirs(), { cwd: "/child/own", additionalDirectories: ["/parent/extra"] });
    // null cwd → back to inheritance
    node.applyDirectories({ cwd: CLEAR, additionalDirectories: { kind: "keep" } }, () => parent, (f) => invalid.push(f));
    assert.equal(node.effectiveDirs().cwd, "/parent/root");
    // empty array → explicit none (not inheritance)
    node.applyDirectories({ cwd: { kind: "keep" }, additionalDirectories: SET([]) }, () => parent, (f) => invalid.push(f));
    assert.deepEqual(node.effectiveDirs().additionalDirectories, []);
    // null → back to inheritance again
    node.applyDirectories({ cwd: { kind: "keep" }, additionalDirectories: CLEAR }, () => parent, (f) => invalid.push(f));
    assert.deepEqual(node.effectiveDirs().additionalDirectories, ["/parent/extra"]);
    // invalid (non-absolute, defensively re-validated) → diagnostic, effective unchanged
    node.applyDirectories({ cwd: SET("relative/path"), additionalDirectories: { kind: "keep" } }, () => parent, (f) => invalid.push(f));
    assert.deepEqual(invalid, ["cwd"]);
    assert.equal(node.effectiveDirs().cwd, "/parent/root");
  });

  it("a later parent directory change reaches an inheriting child, never an own value", () => {
    const node = child("c1", "child-s1");
    let live: { cwd: string; additionalDirectories: string[] } = { cwd: "/old", additionalDirectories: ["/x"] };
    node.applyDirectories({ cwd: { kind: "keep" }, additionalDirectories: SET(["/own"]) }, () => live, () => {});
    const before = node.snapshot();
    live = { cwd: "/new", additionalDirectories: [] };
    assert.deepEqual(node.effectiveDirs(), { cwd: "/new", additionalDirectories: ["/own"] });
    node.restoreSnapshot(before);
    assert.deepEqual(node.effectiveDirs(), { cwd: "/new", additionalDirectories: ["/own"] }, "a rollback keeps inheritance");
  });

  it("CHILD-05: tool receipt contexts snapshot the effective cwd and are retarget-proof", () => {
    const node = child("c1", "child-s1");
    node.applyDirectories({ cwd: SET("/e1"), additionalDirectories: { kind: "keep" } }, () => parent, () => {});
    node.apply({ sessionUpdate: "tool_call", toolCallId: "t-1", title: "T", kind: "execute", status: "in_progress", content: [] });
    node.applyDirectories({ cwd: SET("/e2"), additionalDirectories: { kind: "keep" } }, () => parent, () => {});
    node.apply({ sessionUpdate: "tool_call", toolCallId: "t-2", title: "T2", kind: "execute", status: "in_progress", content: [] });
    assert.deepEqual(node.receiptContext("t-1"), { cwd: "/e1", additionalDirectories: ["/parent/extra"] });
    assert.deepEqual(node.receiptContext("t-2"), { cwd: "/e2", additionalDirectories: ["/parent/extra"] });
    assert.equal(node.effectiveDirs().cwd, "/e2", "effective moved on; earlier snapshot frozen");
  });

  it("CHILD-03: display-title precedence across all patch orders; lifetime fallback stable", () => {
    const node = child("c1", "child-s1", 7);
    assert.equal(node.displayTitle(), "Subagent 7");
    node.apply(info); // child's own title
    assert.equal(node.displayTitle(), "child own title");
    node.setAssociationTitle("Assoc Label"); // association title wins when non-empty
    assert.equal(node.displayTitle(), "Assoc Label");
    node.apply({ sessionUpdate: "session_info_update", title: "child own title 2" });
    assert.equal(node.displayTitle(), "Assoc Label", "child title never overwrites a non-empty association label");
    node.setAssociationTitle(""); // cleared/empty falls through to child title
    assert.equal(node.displayTitle(), "child own title 2");
  });

  it("CHILD-06: missing usage stays unreported even when a root has values; commands stay node-local records", () => {
    const a = child("c1", "child-a");
    assert.deepEqual(a.usageRecord(), { reported: false });
    a.apply({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "/child-only", description: "child command" }] });
    assert.deepEqual(a.commandsRecord(), [{ name: "/child-only", description: "child command" }]);
    const b = child("c2", "child-b");
    assert.equal(b.commandsRecord(), undefined, "sibling never inherits commands");
    a.markHistorical();
    assert.deepEqual(a.usageRecord(), { reported: false }, "unreported stays unreported under history marking");
  });
});

// --- review-fix regression tests (19-REVIEW CR-01, WR-03) -----------------------

describe("subagents/childNode usage patches (v2)", () => {
  const record = (node: ReturnType<typeof child>): unknown => {
    const current = node.usageRecord();
    assert.equal(current.reported, true, "an update arrived");
    if (!current.reported) throw new Error("unreachable");
    assert.equal(current.historical, false);
    return current.usage;
  };
  const send = (node: ReturnType<typeof child>, raw: Record<string, unknown>): void => {
    const ops = normalizeV2Update({ sessionUpdate: "usage_update", ...raw });
    assert.equal(ops.length, 1);
    assert.equal(node.apply(ops[0]), true);
  };

  it("a child node resolves partial updates against its own record: keep, clear, cost-only", () => {
    const node = child("c1", "child-s1");
    send(node, { used: 10, size: 100, cost: { amount: 0.3, currency: "USD" } });
    assert.deepEqual(record(node), { used: 10, size: 100, cost: { amount: 0.3, currency: "USD" } });
    send(node, { used: 20 });
    assert.deepEqual(record(node), { used: 20, size: 100, cost: { amount: 0.3, currency: "USD" } }, "omitted fields keep");
    send(node, { cost: { amount: 0.9, currency: "EUR" } });
    assert.deepEqual(record(node), { used: 20, size: 100, cost: { amount: 0.9, currency: "EUR" } }, "cost-only changes only the cost");
    send(node, { size: null, cost: null });
    assert.deepEqual(record(node), { used: 20 }, "null clears");
    assert.equal(node.apply(normalizeV2Update({ sessionUpdate: "usage_update" })[0]), false, "all-keep applies nothing");
    send(node, { used: null });
    assert.deepEqual(record(node), {}, "reported, holding no values");
  });
});

describe("subagents/childNode options and commands (v2)", () => {
  it("reads the v2 option list, and keeps skills out of the slash commands", () => {
    const node = child("c1", "child-s1");
    for (const update of [
      {
        sessionUpdate: "config_option_update",
        configOptions: [{ configId: "model", name: "Model", type: "select", currentValue: "a", options: [{ value: "a", name: "A" }] }],
      },
      {
        sessionUpdate: "available_commands_update",
        availableCommands: [{ type: "command", name: "web", description: "Search" }, { type: "skill", name: "review", description: "Review" }],
      },
    ]) for (const item of normalizeV2Update(update)) node.apply(item);
    assert.deepEqual(node.optionsRecord(), {
      source: "configOptions",
      options: [{ id: "model", name: "Model", currentValue: "a", values: [{ value: "a", label: "A" }] }],
    });
    assert.deepEqual(node.commandsRecord(), [{ name: "web", description: "Search" }]);
  });
});

describe("subagents/childNode review-fix regressions", () => {
  const parentDirs = { cwd: "/parent/root", additionalDirectories: ["/parent/extra"] };

  it("CR-01: markHistorical labels the reported usage record and snapshot historical; markCurrent restores", () => {
    const node = child("c1", "child-s1");
    node.apply(usage);
    assert.equal(node.snapshot().historical, false);
    node.markHistorical();
    const record = node.usageRecord();
    if (!record.reported) throw new Error("expected reported usage");
    assert.deepEqual(record.usage, { used: 42, size: 200, cost: { amount: 0.3, currency: "USD" } });
    assert.equal(record.historical, true);
    assert.equal(node.snapshot().historical, true);
    node.markCurrent();
    const restored = node.usageRecord();
    if (!restored.reported) throw new Error("expected reported usage");
    assert.equal(restored.historical, false);
    assert.equal(node.snapshot().historical, false);
  });

  it("WR-03: a reducer-rejected tool-call frame leaves no receipt entry; the later accepted frame snapshots its own context", () => {
    const node = child("c1", "child-s1");
    node.applyDirectories({ cwd: SET("/at-reject"), additionalDirectories: { kind: "keep" } }, () => parentDirs, () => {});
    // tool_call_update for an unknown id: the reducer drops the frame (null
    // envelope) — no receipt may be created for t-1.
    node.apply({ sessionUpdate: "tool_call_update", toolCallId: "t-1", status: "completed", content: [] });
    assert.equal(node.receiptContext("t-1"), undefined, "rejected frame must not freeze a receipt context");
    // A later ACCEPTED frame with the same id snapshots the context at its own receipt time.
    node.applyDirectories({ cwd: SET("/at-accept"), additionalDirectories: { kind: "keep" } }, () => parentDirs, () => {});
    node.apply({
      sessionUpdate: "tool_call", toolCallId: "t-1", title: "T", kind: "execute",
      status: "in_progress", content: [],
    });
    assert.deepEqual(node.receiptContext("t-1"), { cwd: "/at-accept", additionalDirectories: ["/parent/extra"] });
  });

  it("WR-05: snapshots stay pure agent state — the work-state overlay comes only from childWorkStateView", () => {
    const node = child("c1", "child-s1");
    assert.equal("workState" in node.snapshot(), false, "ChildSnapshot declares no workState overlay");
    node.setCancelPending(true);
    // The single documented seam: overlay = workState view + pending flag.
    assert.deepEqual(
      childWorkStateView({ kind: "running" }, node),
      { kind: "running", cancelPending: true },
    );
    node.setCancelPending(false);
    assert.deepEqual(childWorkStateView({ kind: "running" }, node), { kind: "running" }, "no overlay when not pending");
  });
});

describe("subagents/childNode thought finalization (W-02)", () => {
  const thoughtOf = (node: ReturnType<typeof child>) => {
    const item = node.snapshot().items.find((entry) => entry.type === "thought");
    assert.ok(item, "thought row present");
    return item;
  };

  it("markHistorical and dispose finalize a still-open child thought run", () => {
    const historical = child("c2", "child-s2");
    historical.apply(thoughtChunk("m1", "thinking"));
    historical.markHistorical();
    assert.equal(typeof (thoughtOf(historical) as { endedAt?: number }).endedAt, "number");

    const disposed = child("c3", "child-s3");
    disposed.apply(thoughtChunk("m1", "thinking"));
    disposed.dispose();
    assert.equal(typeof (thoughtOf(disposed) as { endedAt?: number }).endedAt, "number");
  });

  it("a stopped child ends its open compaction, any other idle leaves it", () => {
    const node = child("c5", "child-s5");
    const status = () => node.snapshot().items.flatMap((entry) => entry.type === "compaction" ? [entry.status] : []);
    node.apply({ sessionUpdate: "compaction_update", compactionId: "k", status: "in_progress" });
    node.setWorkState({ kind: "idle", stopReason: "end_turn", outcome: "normal" });
    assert.deepEqual(status(), ["in_progress"]);
    node.setWorkState({ kind: "idle", stopReason: "cancelled", outcome: "normal" });
    assert.deepEqual(status(), ["cancelled"]);
  });

  it("a child idle does not rewrite a running tool row (N-01)", () => {
    const node = child("c4", "child-s4");
    node.apply(toolCall);
    node.setWorkState({ kind: "idle", stopReason: "end_turn", outcome: "normal" });
    const tool = node.snapshot().items.find((entry) => entry.type === "tool");
    assert.ok(tool?.type === "tool");
    assert.equal(tool.status, "running", "no terminal update ever arrived — the row stays truthful");
  });
});

// --- 31-04 (POST-01): every child producer feeds the ONE op path ---------------


const dmUpsert = (fields: Record<string, unknown>, messageId = "m1") =>
  messageOps({ sessionUpdate: "session_message", messageId, ...fields });
const dmChunk = (messageId: string, text: string) =>
  messageChunkOps({
    sessionUpdate: "session_message_chunk",
    messageId,
    content: { type: "text", text },
  } as never);

describe("subagents/childNode op emission (31-04, POST-01)", () => {
  it("a directed upsert emits one append; a chunk of that message emits exactly one patch with the same id and no duplicate row", () => {
    const ops: EmittedOp[] = [];
    const node = child("c1", "child-s1", 1, ops);

    node.applySessionMessage(dmUpsert({ senderSessionId: "root-s", recipientSessionId: "child-s1" }));
    assert.equal(ops.length, 1, "one upsert is one op");
    const appended = ops[0]!;
    assert.equal(appended.childId, "c1", "the op names the child");
    assert.equal(appended.op.kind, "append");
    const appendedItem = appended.op.kind === "append" ? appended.op.item : undefined;
    assert.equal(appendedItem?.type, "sessionMessage");
    assert.equal(appendedItem?.type === "sessionMessage" ? appendedItem.messageId : undefined, "m1");

    node.applySessionMessageChunk(dmChunk("m1", "more text"));
    assert.equal(ops.length, 2, "one chunk is exactly one op");
    const patched = ops[1]!;
    assert.equal(patched.op.kind, "patch", "a chunk of an existing message is a patch, never an append");
    assert.equal(patched.op.id, appendedItem?.id, "the patch reuses the appended row id");
    assert.equal(node.snapshot().items.length, 1, "one row per directed messageId");
  });

  it("thought finalization at an idle boundary emits one patch and the snapshot rev equals the last emitted op rev", () => {
    const ops: EmittedOp[] = [];
    const node = child("c1", "child-s1", 1, ops);
    node.apply(thoughtChunk("m3", "thinking"));
    assert.equal(ops.length, 1, "the thought chunk appended one row");
    assert.equal(ops[0]!.op.kind, "append");

    node.setWorkState({ kind: "idle", stopReason: "end_turn", outcome: "normal" });
    const finalizations = ops.filter((e) => e.op.kind === "patch");
    assert.equal(finalizations.length, 1, "finalizing the open thought emitted exactly one patch");
    const thought = node.snapshot().items.find((i) => i.type === "thought");
    assert.ok(thought?.type === "thought");
    assert.equal(finalizations[0]!.op.kind === "patch" ? finalizations[0]!.op.id : undefined, thought.id);
    assert.equal(node.snapshot().items.length, 1, "finalization never duplicates the row");
    assert.equal(node.snapshot().rev, ops[ops.length - 1]!.rev, "the snapshot rev is the last emitted rev");
  });

  it("meta envelopes advance rev but emit no op; a following chunk still delivers", () => {
    const ops: EmittedOp[] = [];
    const node = child("c1", "child-s1", 1, ops);
    node.apply(usage);
    node.apply(info);
    node.apply({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "/x", description: "x" }] });
    node.apply({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
    node.apply({ sessionUpdate: "config_option_update", configOptions: [] });
    assert.equal(ops.length, 0, "usage/meta/commands/options are node-local records, never rows");
    assert.ok(node.snapshot().rev > 0, "every accepted envelope advanced the child rev");

    const revBefore = node.snapshot().rev;
    node.apply(agentChunk("m9", "after meta"));
    assert.equal(ops.length, 1, "a following chunk still delivers");
    assert.ok(ops[0]!.rev > revBefore, "its rev is greater than any recorded snapshot rev");
  });

  it("directed-message integrity diagnostics are logged at warn level", () => {
    const recorded = createRecordingLog();
    const node = child("c-warn", "child-warn", 1, [], recorded.log);
    node.applySessionMessage(dmUpsert({ senderSessionId: "child-warn", recipientSessionId: "child-warn" }));
    assert.ok(
      recorded.entries.some((entry) => entry.level === "warn" && entry.line.includes("inconsistent-participants")),
      "the inconsistent-participants diagnostic logs at warn",
    );
    assert.ok(
      recorded.entries.every((entry) => entry.level === "warn"),
      "directed-message integrity diagnostics never log below warn",
    );
    recorded.clear();
    node.applySessionMessage(dmUpsert({ senderSessionId: "ghost-a", recipientSessionId: "ghost-b" }, "m-unknown"));
    assert.ok(
      recorded.entries.some((entry) => entry.level === "warn" && entry.line.includes("unknown-participant")),
      "unknown-participant logs at warn",
    );
  });

  it("every emitted op carries a rev strictly greater than the previous emitted rev", () => {
    const ops: EmittedOp[] = [];
    const node = child("c1", "child-s1", 1, ops);
    node.apply(agentChunk("m1", "a"));
    node.apply(usage);
    node.apply(thoughtChunk("m2", "b"));
    node.apply(info);
    node.applySessionMessageChunk(dmChunk("dm-m1", "c"));
    node.applySessionMessageChunk(dmChunk("dm-m1", "d"));
    node.setWorkState({ kind: "idle", stopReason: "end_turn", outcome: "normal" });
    assert.ok(ops.length >= 5, "the sequence emitted several ops");
    for (let i = 1; i < ops.length; i++) {
      assert.ok(ops[i]!.rev > ops[i - 1]!.rev, `op ${i} rev ${ops[i]!.rev} must exceed ${ops[i - 1]!.rev}`);
    }
  });

  it("renders a message once for all chunks that arrived together, and a snapshot is never behind", () => {
    const emitted: EmittedOp[] = [];
    let run: (() => void) | undefined;
    const node = createV1ChildNode({
      rootChatId: "chat-1", childId: "c1", childSessionId: "child-s1", lifetime: 1,
      ports: {
        log, onOp: (e) => emitted.push(e),
        presentationPorts: { schedule: next => { run = next; }, cancel: () => { run = undefined; } },
      },
    });
    for (let i = 0; i < 50; i++) assert.equal(node.apply(agentChunk("m1", `${i} `)), true);
    assert.deepEqual(emitted.map(e => e.op.kind), ["append"]);
    run!();
    assert.deepEqual(emitted.map(e => e.op.kind), ["append", "patch"]);
    node.apply(agentChunk("m1", "end"));
    const shown = node.snapshot();
    assert.equal(shown.rev, emitted.at(-1)!.rev, "the copy names the revision it holds");
    assert.match((shown.items[0] as { html: string }).html, /49 end/);
  });
});
