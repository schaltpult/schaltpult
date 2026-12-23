// The ordered rows a terminal renders: each op names the one row it changed.

import assert from "node:assert/strict";
import { createTranscript } from "../src/client/transcript.js";

type Frame = Parameters<ReturnType<typeof createTranscript>["replace"]>[0];
const row = (id: string, text = id): Frame["items"][number] => ({ type: "agent", id, text, html: "" }) as Frame["items"][number];

describe("client transcript", () => {
  it("appends, patches and removes by id and keeps the arrival order", () => {
    const transcript = createTranscript();
    assert.deepEqual(transcript.replace({ items: [row("a"), row("b")] }), { kind: "reset" });
    assert.deepEqual(transcript.apply({ kind: "append", item: row("c") }), { kind: "append", id: "c" });
    assert.deepEqual(transcript.apply({ kind: "patch", id: "b", patch: { ...row("z", "B") } }), { kind: "patch", id: "b" });
    assert.equal((transcript.get("b") as { text: string }).text, "B");
    assert.deepEqual(transcript.apply({ kind: "remove", id: "a" }), { kind: "remove", id: "a" });
    assert.deepEqual(transcript.items().map(item => item.id), ["b", "c"]);
    assert.deepEqual(transcript.apply({ kind: "patch", id: "c", patch: row("c", "C") }), { kind: "patch", id: "c" });
    assert.equal((transcript.get("c") as { text: string }).text, "C", "positions follow a removal");
  });

  it("a repeated append replaces the row instead of doubling it", () => {
    const transcript = createTranscript();
    transcript.replace({ items: [row("a")] });
    assert.deepEqual(transcript.apply({ kind: "append", item: row("a", "again") }), { kind: "patch", id: "a" });
    assert.equal(transcript.items().length, 1);
  });

  it("ignores ops for unknown rows and rows without an id", () => {
    const transcript = createTranscript();
    transcript.replace({ items: [row("a"), { type: "agent" }] });
    assert.equal(transcript.items().length, 1);
    assert.deepEqual(transcript.apply({ kind: "patch", id: "x", patch: {} }), { kind: "none" });
    assert.deepEqual(transcript.apply({ kind: "remove", id: "x" }), { kind: "none" });
    assert.deepEqual(transcript.apply({ kind: "append", item: { type: "agent" } }), { kind: "none" });
    assert.deepEqual(transcript.clear(), { kind: "reset" });
    assert.equal(transcript.get("a"), undefined);
  });
});
