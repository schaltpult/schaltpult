// V6 P: display terminals in the timeline reducer. Terminal entities are held
// per `terminalId`; a tool row renders one only through a content reference,
// and the entity state survives a reference that arrives later so replay and
// a streamed reference both render the output that already arrived.

import assert from "node:assert/strict";
import { createTimelineReducer } from "../src/timeline/reducer.js";
import type { Envelope, ToolItem } from "../src/timeline/types.js";
import { createPresentationScheduler } from "../src/timeline/presentationScheduler.js";
import { CLEAR, KEEP, set, type NormalizedTerminalFields, type NormalizedUpdate } from "../src/protocol/normalized.js";

const FIXED_NOW = 1_760_000_000_000;
const make = () => createTimelineReducer("v2-terminals", { now: () => FIXED_NOW });
const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");

function terminalFields(overrides: Partial<NormalizedTerminalFields> = {}): NormalizedTerminalFields {
  return {
    command: KEEP,
    cwd: KEEP,
    size: KEEP,
    output: KEEP,
    exitStatus: KEEP,
    ...overrides,
  };
}

const terminalUpdate = (terminalId: string, overrides: Partial<NormalizedTerminalFields> = {}): NormalizedUpdate => ({
  kind: "terminal",
  terminalId,
  fields: terminalFields(overrides),
});

const terminalChunk = (terminalId: string, text: string): NormalizedUpdate => ({
  kind: "terminalChunk",
  terminalId,
  data: b64(text),
});

const toolWithTerminal = (toolCallId: string, terminalId: string): NormalizedUpdate => ({
  kind: "tool",
  toolCallId,
  create: true,
  upsert: true,
  fields: {
    title: set("Run"),
    kind: set("execute"),
    status: set("in_progress"),
    content: set([{ type: "terminal", terminalId }]),
    locations: KEEP,
    rawInput: KEEP,
    rawOutput: KEEP,
  },
});

const tools = (r: ReturnType<typeof make>): ToolItem[] =>
  r.snapshot().filter((item): item is ToolItem => item.type === "tool");

describe("v2 terminal entities (V6)", () => {
  it("holds a terminal that arrives before any tool references it, then renders it", () => {
    const r = make();
    const early = r.apply(terminalUpdate("t1", {
      command: set("cargo test"),
      cwd: set("/ws"),
      output: set(b64("hello\n")),
    }));
    assert.equal(early, null, "a terminal is not a timeline row");
    assert.equal(r.snapshot().length, 0);

    const created = r.apply(toolWithTerminal("call-1", "t1"));
    assert.ok(created !== null && created.op.kind === "append");
    const item = tools(r)[0]!;
    assert.equal(item.terminals?.length, 1);
    assert.deepEqual(
      { command: item.terminals![0]!.command, cwd: item.terminals![0]!.cwd, text: item.terminals![0]!.text },
      { command: "cargo test", cwd: "/ws", text: "hello\n" },
    );
    assert.equal(item.terminals![0]!.status, "running");
  });

  it("patches the referencing row when the terminal updates later", () => {
    const r = make();
    r.apply(toolWithTerminal("call-1", "t1"));
    const item = tools(r)[0]!;
    assert.equal(item.terminals, undefined, "no state yet — no invented block");

    const patched = r.apply(terminalChunk("t1", "line one\n"));
    assert.ok(patched !== null && patched.op.kind === "patch");
    assert.equal((patched.op as { id: string }).id, item.id);
    assert.equal(tools(r)[0]!.terminals![0]!.text, "line one\n");
  });

  it("appends chunks, replaces on a snapshot and clears on null", () => {
    const r = make();
    r.apply(toolWithTerminal("call-1", "t1"));
    r.apply(terminalChunk("t1", "one "));
    r.apply(terminalChunk("t1", "two"));
    assert.equal(tools(r)[0]!.terminals![0]!.text, "one two");

    r.apply(terminalUpdate("t1", { output: set(b64("replacement")) }));
    assert.equal(tools(r)[0]!.terminals![0]!.text, "replacement");

    r.apply(terminalUpdate("t1", { output: CLEAR }));
    assert.equal(tools(r)[0]!.terminals![0]!.text, "");
  });

  it("holds exit status, marks the terminal exited, and offers no Stop then", () => {
    const r = make();
    r.apply(terminalUpdate("t1", { capabilities: set({ cancel: true }) }));
    r.apply(toolWithTerminal("call-1", "t1"));
    assert.equal(tools(r)[0]!.terminals![0]!.canCancel, true);

    r.apply(terminalUpdate("t1", { exitStatus: set({ exitCode: 0, signal: null }), capabilities: CLEAR }));
    const view = tools(r)[0]!.terminals![0]!;
    assert.equal(view.status, "exited");
    assert.equal(view.statusLabel, "Exited with code 0");
    assert.equal(view.exitCode, 0);
    assert.equal(view.canCancel, false);
  });

  it("reports the signal when a cancelled terminal exits by one", () => {
    const r = make();
    r.apply(terminalUpdate("t1", { capabilities: set({ cancel: true }) }));
    r.apply(toolWithTerminal("call-1", "t1"));
    r.apply(terminalUpdate("t1", { exitStatus: set({ exitCode: null, signal: "SIGTERM" }) }));
    assert.equal(tools(r)[0]!.terminals![0]!.statusLabel, "Exited with signal SIGTERM");
    assert.equal(tools(r)[0]!.terminals![0]!.signal, "SIGTERM");
  });

  it("offers the terminal target first, then the tool call's own marker", () => {
    const r = make();
    r.apply(terminalUpdate("t1", { capabilities: set({ cancel: true }) }));
    r.apply(toolWithTerminal("call-1", "t1"));
    const item = tools(r)[0]!;
    assert.deepEqual(r.cancelTargetOf(item.id), { terminalId: "t1" });

    r.apply(terminalUpdate("t1", { exitStatus: set({ exitCode: 0, signal: null }) }));
    assert.equal(r.cancelTargetOf(item.id), undefined, "an exited terminal offers nothing");

    r.apply({
      kind: "tool", toolCallId: "call-1", create: true, upsert: true,
      fields: {
        title: KEEP, kind: KEEP, status: KEEP, content: KEEP,
        locations: KEEP, rawInput: KEEP, rawOutput: KEEP,
        capabilities: set({ cancel: true }),
      },
    });
    assert.deepEqual(r.cancelTargetOf(tools(r)[0]!.id), { toolCallId: "call-1" });

    // A final status withdraws the effective control even while the marker is
    // still advertised (the protocol says the agent SHOULD clear it).
    r.apply({
      kind: "tool", toolCallId: "call-1", create: true, upsert: true,
      fields: {
        title: KEEP, kind: KEEP, status: set("completed"), content: KEEP,
        locations: KEEP, rawInput: KEEP, rawOutput: KEEP,
      },
    });
    assert.equal(r.cancelTargetOf(tools(r)[0]!.id), undefined);
  });

  it("keeps a terminal with no reference out of the timeline", () => {
    const r = make();
    r.apply(terminalUpdate("orphan", { command: set("cat") }));
    r.apply(terminalChunk("orphan", "output"));
    assert.equal(r.snapshot().length, 0);
    assert.equal(r.cancelTargetOf("tool-1"), undefined);
  });

  it("keeps the v1 terminal content label unchanged", () => {
    const r = make();
    r.apply({
      sessionUpdate: "tool_call", toolCallId: "t1", title: "T",
      content: [{ type: "terminal", terminalId: "client-term" }],
    });
    const item = tools(r)[0]!;
    assert.deepEqual(item.blocks, [{ kind: "label", label: "Terminal content" }]);
    assert.equal(item.terminals, undefined);
  });

  it("coalesces output chunks per flush and leaves the open thought run alone", () => {
    const presented: Envelope[] = [];
    const r = createTimelineReducer("v2-terminals", {
      now: () => FIXED_NOW,
      scheduler: createPresentationScheduler({ schedule: () => {}, cancel: () => {} }),
      onPresent: (env) => presented.push(env),
    });
    r.apply(toolWithTerminal("c1", "t1"));
    r.apply({ kind: "messageChunk", role: "thought", messageId: "th", append: { type: "text", text: "hm" } });
    assert.equal(r.apply(terminalChunk("t1", "a")), null);
    assert.equal(r.apply(terminalChunk("t1", "b")), null);
    assert.equal(r.flushPresentation().length, 1, "one patch for both chunks");
    assert.equal(presented.length, 1);
    assert.equal(tools(r)[0]!.terminals![0]!.text, "ab");
    const thought = r.snapshot().find((item) => item.type === "thought") as { endedAt?: number };
    assert.equal(thought.endedAt, undefined);
  });
});
