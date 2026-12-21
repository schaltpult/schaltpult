// 7G: pins the socket frame boundary to the old receive path's shallow check.
// The old callback closed the socket for null and primitives, ignored any
// object without a tag, and entered dispatch for every object whose `t` was
// not undefined. The decoder keeps that shallow contract for wire frames:
// a plain object with a string tag is a frame, everything else is ignored.
import assert from "node:assert/strict";
import { decodeFrame } from "../src/webapp/frameDecoder.js";

describe("7G decodeFrame (socket frame boundary)", () => {
  it("accepts a plain object with a string tag and returns the same object", () => {
    const raw = JSON.parse('{"t":"overview","snapshot":{"selection":{"kind":"none"}}}');
    const decoded = decodeFrame(raw);
    assert.equal(decoded.kind, "frame");
    if (decoded.kind !== "frame") return;
    assert.equal(decoded.frame, raw);
    assert.equal(decoded.frame.t, "overview");
  });

  it("accepts unknown tags and extra keys without validating the payload", () => {
    const raw = { t: "future/frame", anything: { nested: [1, null, "x"] } };
    const decoded = decodeFrame(raw);
    assert.equal(decoded.kind, "frame");
    if (decoded.kind !== "frame") return;
    assert.equal(decoded.frame, raw);
    assert.deepEqual(Object.keys(decoded.frame).sort(), ["anything", "t"]);
  });

  it("accepts the empty string as a tag, exactly as the old undefined check did", () => {
    const decoded = decodeFrame({ t: "" });
    assert.equal(decoded.kind, "frame");
  });

  it("ignores every object without a string tag", () => {
    // Old path: `t !== undefined` was false, so no branch ran and the socket
    // stayed open. `null`/`undefined` tags entered no branch either.
    for (const raw of [{}, { snapshot: {} }, { t: undefined }, { t: null }, { t: 42 }, { t: true }, { t: {} }]) {
      assert.deepEqual(decodeFrame(raw), { kind: "ignored" }, JSON.stringify(raw));
    }
  });

  it("ignores arrays", () => {
    // JSON arrays never carry named properties, so the old path ignored them
    // too (no `t`); the decoder's plain-object gate excludes them explicitly.
    assert.deepEqual(decodeFrame([]), { kind: "ignored" });
    assert.deepEqual(decodeFrame([{ t: "agents" }]), { kind: "ignored" });
  });

  it("ignores null and primitives; the caller keeps the old socket close", () => {
    // Old path closed the socket for these before any dispatch. decodeFrame
    // reports "ignored"; the receive callback still closes on the same check.
    for (const raw of [null, undefined, 0, 1, false, true, "", "{\"t\":\"agents\"}"]) {
      assert.deepEqual(decodeFrame(raw), { kind: "ignored" }, String(raw));
    }
  });

  it("reads an inherited tag like the old property access did", () => {
    const raw: Record<string, unknown> = Object.create({ t: "agents" });
    raw.snapshot = {};
    const decoded = decodeFrame(raw);
    assert.equal(decoded.kind, "frame");
  });

  it("accepts a null-prototype object with an own tag", () => {
    const raw: Record<string, unknown> = Object.create(null);
    raw.t = "traffic";
    assert.equal(decodeFrame(raw).kind, "frame");
  });

  it("treats a __proto__ key as data and never touches Object.prototype", () => {
    const probe: Record<string, unknown> = {};
    const raw: unknown = JSON.parse('{"t":"agents","__proto__":{"polluted":true}}');
    const decoded = decodeFrame(raw);
    assert.equal(decoded.kind, "frame");
    assert.equal(probe.polluted, undefined);
  });

  it("does not mutate the raw value", () => {
    const raw = { t: "diagnostics", dropped: 2, lines: [] };
    const before = JSON.stringify(raw);
    decodeFrame(raw);
    assert.equal(JSON.stringify(raw), before);
  });
});
