// S13-F2: the explicit malformed-value policies over tri-state patches, plus
// guards pinning each adapter's chosen policy.

import assert from "node:assert/strict";
import { CLEAR, KEEP, set } from "../src/protocol/normalized.js";
import { dropOnMalformed, isContentBlock, isUsageCost, keepOnMalformed } from "../src/protocol/patchFields.js";
import { adaptSubagentUpdate } from "../src/protocol/subagentWire.js";
import { normalizeCompaction } from "../src/protocol/compaction.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";

const stringField = (raw: unknown): string | undefined => typeof raw === "string" ? raw : undefined;
const nonEmptyList = (raw: unknown): string[] | null | undefined =>
  Array.isArray(raw) ? (raw.length === 0 ? null : raw as string[]) : undefined;

describe("patch field policies (S13-F2)", () => {
  it("keepOnMalformed: absent keeps, null clears, valid sets, malformed keeps", () => {
    assert.deepEqual(keepOnMalformed(undefined, stringField), KEEP);
    assert.deepEqual(keepOnMalformed(null, stringField), CLEAR);
    assert.deepEqual(keepOnMalformed("value", stringField), set("value"));
    assert.deepEqual(keepOnMalformed(42, stringField), KEEP);
    assert.deepEqual(keepOnMalformed({}, stringField), KEEP);
  });

  it("dropOnMalformed: absent keeps, null clears, valid sets, malformed drops", () => {
    assert.deepEqual(dropOnMalformed(undefined, stringField), KEEP);
    assert.deepEqual(dropOnMalformed(null, stringField), CLEAR);
    assert.deepEqual(dropOnMalformed("value", stringField), set("value"));
    assert.equal(dropOnMalformed(42, stringField), undefined);
    assert.equal(dropOnMalformed({}, stringField), undefined);
  });

  it("a parser returning null clears (the empty-collection convention)", () => {
    assert.deepEqual(keepOnMalformed([], nonEmptyList), CLEAR);
    assert.deepEqual(keepOnMalformed(["a"], nonEmptyList), set(["a"]));
    assert.deepEqual(keepOnMalformed("not-a-list", nonEmptyList), KEEP);
    assert.deepEqual(dropOnMalformed([], nonEmptyList), CLEAR);
    assert.equal(dropOnMalformed("not-a-list", nonEmptyList), undefined);
  });

  it("isContentBlock accepts only non-empty typed objects", () => {
    assert.equal(isContentBlock({ type: "text", text: "hi" }), true);
    for (const value of [null, undefined, "text", [], {}, { type: "" }, { type: 3 }]) {
      assert.equal(isContentBlock(value), false, JSON.stringify(value));
    }
  });

  it("isUsageCost accepts only amount/currency objects", () => {
    assert.equal(isUsageCost({ amount: 1.5, currency: "USD" }), true);
    for (const value of [null, undefined, [], {}, { amount: 1, currency: 2 }, { amount: "1", currency: "USD" }]) {
      assert.equal(isUsageCost(value), false, JSON.stringify(value));
    }
  });

  it("adapter policies stay distinct: v2 keeps a malformed scalar, subagentWire drops", () => {
    const kept = normalizeV2Update({ sessionUpdate: "tool_call_update", toolCallId: "t", title: 7, status: null });
    assert.equal(kept.length, 1);
    const tool = kept[0]!;
    assert.equal(tool.kind, "tool");
    if (tool.kind !== "tool") return;
    assert.deepEqual(tool.fields.title, KEEP);
    assert.deepEqual(tool.fields.status, CLEAR);

    assert.equal(adaptSubagentUpdate({ sessionUpdate: "subagent_update", sessionId: "c", title: 7 }), undefined);
    const cleared = adaptSubagentUpdate({ sessionUpdate: "subagent_update", sessionId: "c", cwd: null });
    assert.deepEqual(cleared?.dirs.cwd, CLEAR);
    assert.deepEqual(cleared?.title, KEEP);
  });

  it("v2 usage drops on a malformed count while compaction salvages a malformed status", () => {
    assert.deepEqual(normalizeV2Update({ sessionUpdate: "usage_update", used: 1.5, size: 10 }), []);
    assert.deepEqual(normalizeV2Update({ sessionUpdate: "usage_update", used: -1, size: 10 }), []);
    assert.deepEqual(normalizeV2Update({ sessionUpdate: "usage_update", cost: "bad", used: null })[0], {
      kind: "usage",
      used: CLEAR,
      size: KEEP,
      cost: KEEP,
    });

    const [compaction] = normalizeCompaction({ sessionUpdate: "compaction_update", compactionId: "c", status: 7, error: null });
    assert.equal(compaction.kind, "compaction");
    if (compaction.kind !== "compaction") return;
    assert.deepEqual(compaction.status, KEEP);
    assert.deepEqual(compaction.error, CLEAR);
  });
});
