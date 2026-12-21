// 25-01 (FIX-03 host half): a thought run settles exactly once at its true
// end — the next timeline item, any non-message boundary, or closeOpenRuns.
// endedAt is the only done signal (no boolean), and the renderer-visible patch
// carries it.

import assert from "node:assert/strict";
import {
  createPresentationScheduler,
  type PresentationPorts,
} from "../../src/timeline/presentationScheduler.js";
import { createTimelineReducer } from "../../src/timeline/reducer.js";
import type { Envelope, ThoughtItem } from "../../src/timeline/types.js";

const FIXED_NOW = 1_760_000_000_000;
const text = (t: string) => ({ type: "text", text: t });
const thought = (r: ReturnType<typeof createTimelineReducer>) =>
  r.apply({ sessionUpdate: "agent_thought_chunk", content: text("thinking") });
const agent = (r: ReturnType<typeof createTimelineReducer>, messageId = "a1") =>
  r.apply({ sessionUpdate: "agent_message_chunk", messageId, content: text("answer") });

function make(opts: Parameters<typeof createTimelineReducer>[1] = {}) {
  return createTimelineReducer("c", { now: () => FIXED_NOW, ...opts });
}

const thoughtOf = (r: ReturnType<typeof createTimelineReducer>): ThoughtItem => {
  const item = r.snapshot().find((i) => i.type === "thought");
  assert.ok(item, "thought row present");
  return item;
};

describe("25-01 thought run finalization (FIX-03)", () => {
  it("the next appended timeline item sets the open thought's endedAt", () => {
    const r = make();
    const env = thought(r);
    assert.ok(env?.op.kind === "append");
    assert.equal("endedAt" in (env.op.item as ThoughtItem), false, "a live run has no endedAt key");

    agent(r);
    assert.equal(thoughtOf(r).endedAt, FIXED_NOW);
  });

  it("finalization reaches the renderer through onPresent for the root reducer", () => {
    const presented: Envelope[] = [];
    const r = make({ onPresent: (env) => presented.push(env) });
    thought(r);
    agent(r);
    const finalization = presented.filter((e) => e.op.kind === "patch"
      && e.op.patch.type === "thought" && (e.op.patch as ThoughtItem).endedAt === FIXED_NOW);
    assert.equal(finalization.length, 1, "exactly one finalization patch");
  });

  it("a non-message boundary finalizes a still-open thought", () => {
    const r = make();
    thought(r);
    r.apply({ sessionUpdate: "tool_call", toolCallId: "t", title: "T", kind: "other", status: "pending" });
    assert.equal(thoughtOf(r).endedAt, FIXED_NOW);
  });

  it("an explicit boundary() finalizes, and a second boundary neither re-emits nor changes the value", () => {
    let clock = FIXED_NOW;
    const presented: Envelope[] = [];
    const r = make({ now: () => clock, onPresent: (env) => presented.push(env) });
    thought(r);
    r.boundary();
    assert.equal(thoughtOf(r).endedAt, FIXED_NOW);
    const afterFirst = presented.length;

    clock = FIXED_NOW + 30_000;
    r.boundary();
    assert.equal(presented.length, afterFirst, "no duplicate finalization patch");
    assert.equal(thoughtOf(r).endedAt, FIXED_NOW, "endedAt is never recomputed");
  });

  it("closeOpenRuns() returns the finalization patch exactly once; snapshot carries the same endedAt", () => {
    const r = make();
    thought(r);
    const patches = r.closeOpenRuns();
    const finals = patches.filter((e) => e.op.kind === "patch" && e.op.patch.type === "thought");
    assert.equal(finals.length, 1, "returned exactly once alongside tool patches");
    const env = finals[0]!;
    assert.ok(env.op.kind === "patch");
    assert.equal((env.op.patch as ThoughtItem).endedAt, FIXED_NOW);
    assert.equal(thoughtOf(r).endedAt, FIXED_NOW, "mutation-first: the snapshot carries it");

    assert.deepEqual(r.closeOpenRuns(), [], "a settled run yields no second patch");
    r.boundary();
    assert.equal(thoughtOf(r).endedAt, FIXED_NOW);
  });

  it("refuses to finalize the item being appended and leaves the new run open", () => {
    const r = make();
    thought(r);
    agent(r);
    const items = r.snapshot();
    assert.equal(items[0]!.type, "thought");
    assert.equal((items[0] as ThoughtItem).endedAt, FIXED_NOW);
    assert.equal("endedAt" in items[1]!, false, "the appended agent item is not finalized");
  });

  it("scheduler mode emits the finalization patch after the last streamed text patch", () => {
    let armed: (() => void) | undefined;
    const ports: PresentationPorts = {
      schedule: (run) => { if (armed === undefined) armed = run; },
      cancel: () => { armed = undefined; },
    };
    const presented: Envelope[] = [];
    const r = make({
      scheduler: createPresentationScheduler(ports),
      onPresent: (env) => presented.push(env),
    });
    thought(r);
    r.apply({ sessionUpdate: "agent_thought_chunk", content: text(" more") }); // queued, unflushed
    r.boundary();

    const thoughtPatches = presented.filter((e) => e.op.kind === "patch" && e.op.patch.type === "thought");
    assert.equal(thoughtPatches.length, 2, "flushed text patch + finalization patch");
    assert.equal((thoughtPatches[0]!.op as { patch: ThoughtItem }).patch.endedAt, undefined);
    assert.equal((thoughtPatches[1]!.op as { patch: ThoughtItem }).patch.endedAt, FIXED_NOW);
    assert.equal(thoughtOf(r).text, "thinking more", "the queued text was presented before finalization");
  });

  it("closeOpenRuns in scheduler mode flushes queued text before finalization", () => {
    let armed: (() => void) | undefined;
    const ports: PresentationPorts = {
      schedule: (run) => { if (armed === undefined) armed = run; },
      cancel: () => { armed = undefined; },
    };
    const presented: Envelope[] = [];
    const r = make({
      scheduler: createPresentationScheduler(ports),
      onPresent: (env) => presented.push(env),
    });
    thought(r);
    r.apply({ sessionUpdate: "agent_thought_chunk", content: text(" more") }); // queued, unflushed
    const returned = r.closeOpenRuns();

    const thoughtPatches = presented.filter((e) => e.op.kind === "patch" && e.op.patch.type === "thought");
    // The flushed text reaches onPresent during closeOpenRuns; the finalization
    // is returned for the caller to emit, so it necessarily comes after.
    assert.equal(thoughtPatches.length, 1, "the queued text patch was flushed");
    assert.equal((thoughtPatches[0]!.op as { patch: ThoughtItem }).patch.endedAt, undefined);
    assert.ok((thoughtPatches[0]!.op as { patch: ThoughtItem }).patch.html!.includes("thinking more"),
      "text patch carries the queued html");
    assert.equal(thoughtOf(r).html, (thoughtPatches[0]!.op as { patch: ThoughtItem }).patch.html);
    const finals = returned.filter((e) => e.op.kind === "patch" && e.op.patch.type === "thought");
    assert.equal(finals.length, 1, "the returned array carries finalization exactly once");
    assert.equal((finals[0]!.op as { patch: ThoughtItem }).patch.endedAt, FIXED_NOW);
  });

  it("a thought chunk after closeOpenRuns starts a new row instead of extending the settled one", () => {
    const r = make();
    thought(r);
    r.closeOpenRuns();
    const second = r.apply({ sessionUpdate: "agent_thought_chunk", content: text("again") });
    assert.ok(second?.op.kind === "append");
    const rows = r.snapshot().filter((item) => item.type === "thought") as ThoughtItem[];
    assert.equal(rows.length, 2, "a settled run is never reopened");
    assert.equal(rows[0]!.endedAt, FIXED_NOW);
    assert.equal("endedAt" in rows[1]!, false, "the new run is live");
  });
});
