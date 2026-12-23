// Terminal views across reducer restore: restore() drops the terminal entities
// while rows keep their refs; the next settle must not erase a view whose
// entity is only unknown until a later terminal update arrives.

import assert from "node:assert/strict";
import { createTimelineReducer } from "../src/timeline/reducer.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";
import type { ToolItem } from "../src/timeline/types.js";

type Reducer = ReturnType<typeof createTimelineReducer>;

function apply(r: Reducer, update: Record<string, unknown>): void {
  for (const normalized of normalizeV2Update(update)) r.apply(normalized);
}

const b64 = (text: string): string => Buffer.from(text).toString("base64");
const toolOf = (r: Reducer): ToolItem => {
  const item = r.snapshot().find((candidate) => candidate.type === "tool");
  assert.ok(item !== undefined, "a tool row exists");
  return item as ToolItem;
};

function seeded(): { r: Reducer; snapshot: ReturnType<Reducer["snapshot"]> } {
  const r = createTimelineReducer("c");
  apply(r, { sessionUpdate: "terminal_update", terminalId: "t", command: "ls", output: { data: b64("hello\n") } });
  apply(r, {
    sessionUpdate: "tool_call_update",
    toolCallId: "a",
    title: "x",
    status: "in_progress",
    content: [{ type: "terminal", terminalId: "t" }],
  });
  const item = toolOf(r);
  assert.equal(item.terminals?.[0]?.text, "hello\n");
  return { r, snapshot: r.snapshot() };
}

describe("terminal views across reducer restore", () => {
  it("a restored row keeps its terminal view when the next settle rebuilds its terminals", () => {
    const { r, snapshot } = seeded();
    r.restore([]);
    r.restore(snapshot);
    r.closeOpenRuns();
    const view = toolOf(r).terminals?.[0];
    assert.equal(view?.terminalId, "t");
    assert.equal(view?.command, "ls");
    assert.equal(view?.text, "hello\n");
  });

  it("a known terminal still updates the row's view after restore", () => {
    const { r, snapshot } = seeded();
    r.restore([]);
    r.restore(snapshot);
    apply(r, { sessionUpdate: "terminal_update", terminalId: "t", output: { data: b64("updated\n") } });
    const view = toolOf(r).terminals?.[0];
    assert.equal(view?.terminalId, "t");
    assert.equal(view?.text, "updated\n");
  });

  it("a row whose terminal reference was really removed loses its view", () => {
    const { r } = seeded();
    apply(r, { sessionUpdate: "tool_call_update", toolCallId: "a", content: [] });
    const item = toolOf(r);
    assert.equal(item.terminalRefs, undefined, "the reference was cleared");
    assert.equal(item.terminals, undefined, "the view went with the reference");
  });
});
