// v2 text chunks coalesce through the presentation scheduler like v1, while
// ordering boundaries and removals never leave a stale queued patch behind.

import assert from "node:assert/strict";
import { createTimelineReducer } from "../src/timeline/reducer.js";
import { createPresentationScheduler, type PresentationPorts, type PresentationScheduler } from "../src/timeline/presentationScheduler.js";
import type { AgentItem, Envelope, ThoughtItem, TimelineItem, UserItem } from "../src/timeline/types.js";
import type { NormalizedMessage, NormalizedUpdate } from "../src/protocol/normalized.js";
import { renderMarkdown } from "../src/timeline/markdown.js";

const FIXED_NOW = 1_760_000_000_000;

const text = (value: string) => ({ type: "text", text: value });
const chunk = (role: "agent" | "thought" | "user", value: string, messageId = "m"): NormalizedUpdate => ({
  kind: "messageChunk", role, messageId, append: text(value),
});
const upsert = (role: "agent" | "thought" | "user", value: string, messageId = "m"): NormalizedMessage => ({
  kind: "message", role, messageId, content: { kind: "set", value: [text(value)] },
});

function manualPorts() {
  let armed: (() => void) | undefined;
  const ports: PresentationPorts = {
    schedule: (run) => { if (armed === undefined) armed = run; },
    cancel: () => { armed = undefined; },
  };
  return {
    ports,
    tick: () => { const run = armed; armed = undefined; run?.(); },
    isArmed: () => armed !== undefined,
  };
}

type Harness = {
  reducer: ReturnType<typeof createTimelineReducer>;
  step(update: unknown): Envelope | null;
  tick(): void;
  presented: Envelope[];
  events: Envelope[];
  eventsAfter(): Envelope[];
};

function makeHarness(opts: { scheduler?: PresentationScheduler; render?: (value: string) => string } = {}): Harness {
  const presented: Envelope[] = [];
  const events: Envelope[] = [];
  const reducer = createTimelineReducer("coalesce", {
    now: () => FIXED_NOW,
    ...(opts.render !== undefined ? { render: opts.render } : {}),
    ...(opts.scheduler !== undefined ? { scheduler: opts.scheduler } : {}),
    onPresent: (env) => { presented.push(env); events.push(env); },
  });
  return {
    reducer,
    step(update) {
      const env = reducer.apply(update);
      if (env !== null) events.push(env);
      return env;
    },
    tick() { opts.scheduler?.flush(); },
    presented,
    events,
    eventsAfter: () => events.slice(),
  };
}

function makeScheduled(opts: { render?: (value: string) => string } = {}) {
  const manual = manualPorts();
  const scheduler = createPresentationScheduler(manual.ports);
  const h = makeHarness({ scheduler, ...(opts.render !== undefined ? { render: opts.render } : {}) });
  return { ...h, manual, scheduler };
}

const itemOf = (items: readonly TimelineItem[], id: string): TimelineItem | undefined =>
  items.find((item) => item.id === id);
const firstOfType = <T extends TimelineItem>(items: readonly TimelineItem[], type: T["type"]): T =>
  items.find((item) => item.type === type) as T;

describe("v2 text coalescing (presentation scheduler)", () => {
  it("coalesces existing agent, thought and user rows: text mutates now, render and emit once per flush", () => {
    let renders = 0;
    const scheduled = makeScheduled({ render: (value) => { renders += 1; return `<md:${value}>`; } });
    let refRenders = 0;
    const reference = makeHarness({ render: (value) => { refRenders += 1; return `<md:${value}>`; } });

    for (const role of ["agent", "thought", "user"] as const) {
      const id = `msg-${role}`;
      const first = chunk(role, "he", id);
      const second = chunk(role, "llo", id);
      const third = chunk(role, "!", id);
      // Both start with the append that creates the keyed row.
      assert.ok(scheduled.step(first)?.op.kind === "append");
      assert.ok(reference.step(first)?.op.kind === "append");
      const beforeRenders = renders;
      const beforePresented = scheduled.presented.length;

      assert.equal(scheduled.step(second), null, "a coalesced v2 chunk returns no envelope");
      assert.equal(scheduled.step(third), null, "a coalesced v2 chunk returns no envelope");
      assert.equal(renders, beforeRenders, "no Markdown render while the chunk batch is pending");
      assert.equal(scheduled.presented.length, beforePresented, "no patch emitted before the flush");
      assert.equal(firstOfType<AgentItem | ThoughtItem | UserItem>(scheduled.reducer.rows(), role).text, "hello!", "authoritative text is complete synchronously");

      scheduled.tick();
      assert.equal(scheduled.presented.length, beforePresented + 1, "one coalesced patch per flush");
      assert.equal(renders, beforeRenders + (role === "user" ? 0 : 1), "one render per flush for text rows");
      assert.ok(reference.step(second) !== null && reference.step(third) !== null);
    }
    reference.reducer.boundary();
    scheduled.reducer.boundary();
    const scheduledItems = scheduled.reducer.snapshot();
    const referenceItems = reference.reducer.snapshot();
    for (const role of ["agent", "thought", "user"] as const) {
      const s = firstOfType<AgentItem | ThoughtItem | UserItem>(scheduledItems, role);
      const r = firstOfType<AgentItem | ThoughtItem | UserItem>(referenceItems, role);
      assert.equal(s.text, r.text);
      assert.equal((s as AgentItem | ThoughtItem).html, (r as AgentItem | ThoughtItem).html, "final html equals the non-scheduler output");
    }
    assert.equal(scheduled.presented.at(-1)!.op.kind === "patch" &&
      (scheduled.presented.at(-1)!.op as { patch?: { text?: string } }).patch?.text, "hello!");
  });

  it("coalesces the v2 echo-chunk path the same way through the scheduler", () => {
    let renders = 0;
    const scheduled = makeScheduled({ render: (value) => { renders += 1; return `<md:${value}>`; } });
    const reference = makeHarness({ render: (value) => `<md:${value}>` });
    for (const h of [scheduled, reference]) {
      h.reducer.echoUser("", undefined, { bindByMessageId: true });
      h.reducer.bindEcho("u1");
    }
    const rowId = scheduled.reducer.rows()[0]!.id;
    const beforeRenders = renders;
    assert.equal(scheduled.step(chunk("user", "sent ", "u1")), null, "the first echo chunk coalesces");
    assert.equal(scheduled.step(chunk("user", "text", "u1")), null, "the next echo chunk coalesces");
    assert.equal(scheduled.presented.length, 0, "no patch before the flush");
    assert.equal(renders, beforeRenders, "a user echo row has no Markdown render");
    assert.equal(firstOfType<UserItem>(scheduled.reducer.rows(), "user").text, "sent text");
    scheduled.tick();
    assert.equal(scheduled.presented.length, 1, "one coalesced echo patch per flush");
    assert.ok(scheduled.presented[0]!.op.kind === "patch" && scheduled.presented[0]!.op.id === rowId);
    assert.ok(reference.step(chunk("user", "sent ", "u1")) !== null);
    assert.ok(reference.step(chunk("user", "text", "u1")) !== null);
    assert.equal(
      firstOfType<UserItem>(scheduled.reducer.snapshot(), "user").text,
      firstOfType<UserItem>(reference.reducer.snapshot(), "user").text,
    );
  });

  it("reducers without a scheduler keep today's per-chunk behaviour", () => {
    let renders = 0;
    const h = makeHarness({ render: (value) => { renders += 1; return `<md:${value}>`; } });
    assert.ok(h.step(chunk("agent", "a"))?.op.kind === "append");
    const before = renders;
    const second = h.step(chunk("agent", "b"));
    assert.ok(second && second.op.kind === "patch", "without a scheduler the chunk patches immediately");
    assert.equal(renders, before + 1, "every chunk still renders without a scheduler");
    assert.equal((second.op as { patch: { html: string } }).patch.html, "<md:ab>");
  });

  it("flushes a pending presentation before a tool row, a notice and a plan envelope", () => {
    const h = makeScheduled();
    assert.ok(h.step(chunk("agent", "one"))?.op.kind === "append");
    assert.equal(h.step(chunk("agent", " two")), null);
    const tool = h.step({ sessionUpdate: "tool_call", toolCallId: "t1", title: "T", kind: "other", status: "pending" });
    assert.equal(tool?.op.kind, "append");
    assert.deepEqual(h.events.slice(1).map((env) => env.op.kind), ["patch", "append"], "the pending text patch precedes the tool row");

    assert.equal(h.step(chunk("agent", " three")), null);
    assert.equal(h.step({ kind: "unknown", variant: "future", update: {} })?.op.kind, "append");
    assert.deepEqual(h.events.slice(-2).map((env) => env.op.kind), ["patch", "append"], "the pending text patch precedes the notice row");

    assert.equal(h.step(chunk("agent", " four")), null);
    const plan = h.step({ sessionUpdate: "plan", entries: [{ content: "step", priority: "medium", status: "pending" }] });
    assert.equal(plan?.op.kind, "append");
    assert.deepEqual(h.events.slice(-2).map((env) => env.op.kind), ["patch", "append"], "the pending text patch precedes the plan row");
  });

  it("flushes a pending presentation before a whole-message upsert and keeps the old-then-new order", () => {
    const h = makeScheduled();
    const created = h.step(chunk("agent", "old"));
    assert.ok(created?.op.kind === "append");
    const id = (created!.op as { item: { id: string } }).item.id;
    assert.equal(h.step(chunk("agent", " text")), null);
    const before = h.events.length;
    const upserted = h.step(upsert("agent", "new text"));
    assert.ok(upserted?.op.kind === "patch");
    const tail = h.events.slice(before);
    assert.deepEqual(tail.map((env) => env.op.kind), ["patch", "patch"], "pending patch emitted before the upsert patch");
    assert.equal((tail[0]!.op as { id: string }).id, id);
    assert.equal((tail[0]!.op as { patch: { text: string } }).patch.text, "old text");
    assert.equal((tail[1]!.op as { patch: { text: string } }).patch.text, "new text");
    assert.ok(tail[0]!.rev < tail[1]!.rev, "revs stay strictly increasing");
  });

  it("flushes a pending presentation before a usage meta envelope", () => {
    const h = makeScheduled();
    assert.ok(h.step(chunk("agent", "one"))?.op.kind === "append");
    assert.equal(h.step(chunk("agent", " two")), null);
    const before = h.events.length;
    const usage = h.step({ sessionUpdate: "usage_update", used: 1, size: 10 });
    assert.equal(usage?.op.kind, "usage");
    const tail = h.events.slice(before);
    assert.deepEqual(tail.map((env) => env.op.kind), ["patch", "usage"]);
    assert.ok(tail[0]!.rev < tail[1]!.rev);
  });

  it("flushes a pending presentation before turn settle (closeOpenRuns/finalizeThought) and snapshot", () => {
    const h = makeScheduled();
    assert.ok(h.step(chunk("thought", "why"))?.op.kind === "append");
    assert.equal(h.step(chunk("thought", " not")), null);
    const beforeFinal = h.events.length;
    const final = h.reducer.finalizeThought();
    assert.ok(final && final.op.kind === "patch");
    h.events.push(final);
    const finalTail = h.events.slice(beforeFinal);
    assert.equal(finalTail[0]!.op.kind, "patch");
    assert.equal((finalTail[0]!.op as { patch: { text: string; endedAt?: number } }).patch.text, "why not");
    assert.equal((finalTail[0]!.op as { patch: { endedAt?: number } }).patch.endedAt, undefined, "the flushed text precedes finalization");
    assert.equal((finalTail[1]!.op as { patch: { endedAt?: number } }).patch.endedAt, FIXED_NOW);
    assert.ok(finalTail[0]!.rev < finalTail[1]!.rev);

    assert.ok(h.step(chunk("agent", "stream"))?.op.kind === "append");
    assert.equal(h.step(chunk("agent", " more")), null);
    const beforeSnapshot = h.presented.length;
    const snapshot = h.reducer.snapshot();
    assert.equal(h.presented.length, beforeSnapshot + 1, "snapshot flushes the pending presentation");
    assert.equal((firstOfType<AgentItem>(snapshot, "agent")).html, renderMarkdown("stream more"));
    const afterSnapshot = h.presented.length;
    h.tick();
    assert.equal(h.presented.length, afterSnapshot, "no later tick after the snapshot flush");
  });

  it("keeps revs strictly increasing across a mixed sequence of coalesced chunks and boundaries", () => {
    const h = makeScheduled();
    h.step(chunk("agent", "a"));
    h.step(chunk("agent", "b"));
    h.step({ sessionUpdate: "tool_call", toolCallId: "t1", title: "T", kind: "other", status: "pending" });
    h.step(chunk("agent", "c"));
    h.step(upsert("agent", "reset", "m"));
    h.step(chunk("agent", "d"));
    h.step({ kind: "unknown", variant: "future", update: {} });
    h.step(chunk("agent", "e"));
    h.reducer.boundary();
    h.step(chunk("agent", "f"));
    h.reducer.snapshot();
    const revs = h.events.map((env) => env.rev);
    assert.ok(revs.length >= 6);
    for (let i = 1; i < revs.length; i += 1) {
      assert.ok(revs[i]! > revs[i - 1]!, `rev ${revs[i]} must follow ${revs[i - 1]}`);
    }
  });

  it("emits no patch for a row removed by dropEcho, rewindTo or restore after it was marked dirty", () => {
    // dropEcho: an echoed user row with a pending v2 chunk patch.
    {
      const h = makeScheduled();
      h.reducer.echoUser("", undefined, { bindByMessageId: true });
      h.reducer.bindEcho("u1");
      const echoId = h.reducer.rows()[0]!.id;
      assert.equal(h.step(chunk("user", "draft", "u1")), null);
      h.reducer.dropEcho();
      h.tick();
      h.reducer.boundary();
      h.reducer.snapshot();
      assert.equal(h.presented.some((env) => env.op.kind === "patch" && env.op.id === echoId), false,
        "no patch for a removed echo row");
    }
    // rewindTo: a streamed row removed while its patch is pending.
    {
      const h = makeScheduled();
      const created = h.step(chunk("agent", "cut"));
      const rowId = (created!.op as { item: { id: string } }).item.id;
      assert.equal(h.step(chunk("agent", " me")), null);
      const removed = h.reducer.rewindTo(0);
      assert.deepEqual(removed.map((op) => op.kind === "remove" ? op.id : ""), [rowId]);
      h.tick();
      h.reducer.boundary();
      h.reducer.snapshot();
      assert.equal(h.presented.some((env) => env.op.kind === "patch" && env.op.id === rowId), false,
        "no patch for a rewound row");
    }
    // restore: rollback discards the pending presentation.
    {
      const h = makeScheduled();
      const empty = h.reducer.snapshot();
      const created = h.step(chunk("agent", "gone"));
      const rowId = (created!.op as { item: { id: string } }).item.id;
      assert.equal(h.step(chunk("agent", " soon")), null);
      const base = h.presented.length;
      h.reducer.restore(empty);
      h.tick();
      h.reducer.boundary();
      h.reducer.snapshot();
      assert.equal(h.presented.slice(base).some((env) => env.op.kind === "patch" && env.op.id === rowId), false,
        "no stale patch after restore");
    }
  });

  it("a coalesced v1 chunk still counts as accepted work", () => {
    const h = makeScheduled();
    const v1 = (value: string) => ({ sessionUpdate: "agent_message_chunk", messageId: "m", content: text(value) });
    assert.notEqual(h.step(v1("one")), null);
    assert.equal(h.reducer.lastApplyDeferred(), false);
    assert.equal(h.step(v1(" two")), null, "the presentation waits for the flush");
    assert.equal(h.reducer.lastApplyDeferred(), true, "the watchdog and the restore staging must still see it");
  });
});
