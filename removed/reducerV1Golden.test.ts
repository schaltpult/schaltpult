// V2 (INV-A): golden op stream for a long recorded v1 session. The committed
// snapshot was taken by replaying the same frames through the reducer at the
// commit before stage V2 (`git archive HEAD` at 8008a38e), so this asserts the
// normalized keyed-entity model reproduces the pre-V2 envelopes and final
// snapshot byte for byte. One later, deliberate exception: usage envelopes
// carry used/size/cost as patches (v2 usage_update), so the three usage ops
// were converted to that shape.
//
// The frames combine the committed root-updates fixture with a two-turn live
// stream (messages, tool calls with raw detail + diffs + locations, plans,
// usage, options, commands, unknown variants, images/audio, anonymous runs).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { createTimelineReducer } from "../src/timeline/reducer.js";
import { formatCreatedAt } from "../src/timeline/createdAt.js";
import type { TimelineItem } from "../src/timeline/reducer.js";

const DIR = path.resolve(__dirname, "..", "..", "test", "fixtures", "protocol", "sessions");

type Replay = {
  now: number;
  envelopes: unknown[];
  snapshot: unknown[];
};

function load(name: string): unknown[] {
  return readFileSync(path.join(DIR, name), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line).params.update);
}

/** `createdAtLabel` is local-time text; the fixture marks it and the test
 * re-derives it, so the golden stream is timezone independent. */
function canonical(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value), (key, entry) => (key === "createdAtLabel" ? "<local>" : entry));
}

describe("v1 golden op stream (V2)", () => {
  it("replays the recorded v1 session with the pre-V2 envelopes and snapshot", () => {
    const golden = JSON.parse(readFileSync(path.join(DIR, "v1-timeline.ops.json"), "utf8")) as Replay;
    const updates = load("v1-timeline.frames.jsonl");
    assert.ok(updates.length >= 30, `expected a long stream, got ${updates.length}`);
    const reducer = createTimelineReducer("golden-v1", { now: () => golden.now });
    const envelopes = updates.map((update) => reducer.apply(update));
    // The committed snapshot is JSON: compare at that fidelity (a JSON round
    // trip drops own `undefined` fields, which the old update path also had).
    assert.deepEqual(canonical(envelopes), golden.envelopes);
    const snapshot = reducer.snapshot();
    assert.deepEqual(canonical(snapshot), golden.snapshot);
    for (const item of snapshot as TimelineItem[]) {
      if (typeof item.createdAt !== "number") continue;
      assert.equal(item.createdAtLabel, formatCreatedAt(item.createdAt), `label for ${item.id}`);
    }
  });
});
