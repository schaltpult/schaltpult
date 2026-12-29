// V2 (D3): the reducer consumes NormalizedUpdate with keyed entities and
// explicit tri-state patches. v1 row behaviour must not change: anonymous
// chunks keep their run boundaries, and interleaved same-id chunks keep
// producing a new row instead of retargeting the earlier entity.

import assert from "node:assert/strict";
import { agentTexts, makeReducer, messageChunk, text, tool, toolsOf } from "./support/reducerFixtures.js";
import type { Envelope, ToolItem } from "../src/timeline/types.js";
import { CLEAR, set } from "../src/protocol/normalized.js";

const make = () => makeReducer({ chatId: "keyed" });
const chunk = messageChunk;
const tools = toolsOf;

describe("timeline reducer keyed entities (V2)", () => {
  it("patches a tool by toolCallId and ignores an update for an unknown id", () => {
    const r = make();
    const created = r.apply(tool("t1", true, { title: set("First"), status: set("pending") }));
    assert.ok(created && created.op.kind === "append");
    const itemId = (created.op.item as ToolItem).id;

    const patched = r.apply(tool("t1", false, { status: set("completed") }));
    assert.ok(patched && patched.op.kind === "patch");
    assert.equal(patched.op.id, itemId, "the keyed lookup patches the same row");

    assert.equal(r.apply(tool("missing", false, { status: set("completed") })), null);
    const rows = tools(r.snapshot());
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.status, "done");
    assert.equal(rows[0]!.title, "First");
  });

  it("applies keep / clear / set to tool fields", () => {
    const clouds = { ok: true };
    const r = make();
    r.apply(tool("t1", true, { rawOutput: set(clouds), title: set("Title") }));
    const before = tools(r.snapshot())[0]!;
    assert.equal(before.rawOutput, JSON.stringify(clouds));
    assert.equal(typeof before.rawOutputHtml, "string");

    // keep: an unrelated patch leaves the raw detail untouched
    r.apply(tool("t1", false, { status: set("in_progress") }));
    const kept = tools(r.snapshot())[0]!;
    assert.equal(kept.rawOutput, before.rawOutput);
    assert.equal(kept.rawOutputHtml, before.rawOutputHtml);

    // clear: the field and its derived html/flag disappear
    r.apply(tool("t1", false, { rawOutput: CLEAR }));
    const cleared = tools(r.snapshot())[0]!;
    assert.equal("rawOutput" in cleared, false);
    assert.equal("rawOutputHtml" in cleared, false);
    assert.equal("rawOutputTruncated" in cleared, false);
    assert.equal(cleared.status, "running", "cleared status falls back to the creation default");

    // set replaces
    r.apply(tool("t1", false, { rawOutput: set("plain") }));
    assert.equal(tools(r.snapshot())[0]!.rawOutput, "plain");
  });

  it("creates on the first upsert only when the update says so", () => {
    const r = make();
    assert.equal(r.apply(tool("t1", false, { status: set("completed") })), null, "v1 update never creates");
    assert.equal(tools(r.snapshot()).length, 0);
    const created = r.apply(tool("t1", true, { title: set("T") }));
    assert.ok(created && created.op.kind === "append");
    assert.equal(r.apply(tool("t1", true, { title: set("duplicate") })), null, "duplicate creation is idempotent");
    assert.equal(tools(r.snapshot())[0]!.title, "T");
  });

  it("keeps the v1 anonymous run byte-identical and key-merges interleaved v2 ids", () => {
    const r = make();
    // Anonymous chunks: every new run is a new row (no identity to merge on).
    const first = r.apply(chunk("agent", "a"));
    assert.ok(first && first.op.kind === "append");
    const merged = r.apply(chunk("agent", "b"));
    assert.ok(merged && merged.op.kind === "patch", "same anonymous run merges");
    r.apply(tool("t", true)); // boundary
    const afterBoundary = r.apply(chunk("agent", "c"));
    assert.ok(afterBoundary && afterBoundary.op.kind === "append", "a boundary starts a new anonymous row");
    // A chunk whose id interleaves another entity patches its own entity and
    // keeps the first-seen position (V5 keys normalized chunks by messageId).
    r.apply(chunk("agent", "X", "m1"));
    r.apply(chunk("agent", "Y", "m2"));
    const late = r.apply(chunk("agent", "Z", "m1"));
    assert.ok(late && late.op.kind === "patch");
    assert.deepEqual(agentTexts(r.snapshot()), ["ab", "c", "XZ", "Y"]);
  });

  it("still accepts raw v1 updates through the same seam", () => {
    const r = make();
    const env: Envelope | null = r.apply({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: text("raw") });
    assert.ok(env && env.op.kind === "append");
    assert.deepEqual(agentTexts(r.snapshot()), ["raw"]);
  });
});
