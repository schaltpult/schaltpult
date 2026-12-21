import { createRecordingLog } from "./support/recordingLog.js";
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import {
  createDisplayModeStore,
  DISPLAY_MODE_FIELD,
  parseDisplayModes,
  parseStoredDisplayModes,
  resolveDisplayDefaults,
  serializeDisplayModes,
  withDisplayMode,
  withoutDisplayMode,
} from "../src/wire/displayModes.js";
import { carriesDisplayDefaults, DISPLAY_MODE_KINDS, displayModeCycleOf, isVisibilityMode, MODE_CYCLE } from "../src/wire/visibilityMode.js";

describe("displayModes helpers", () => {
  describe("isVisibilityMode", () => {
    it("accepts the four cycle modes", () => {
      for (const mode of MODE_CYCLE) assert.equal(isVisibilityMode(mode), true);
    });

    it("rejects anything else", () => {
      for (const value of ["Auto", "", "collapsed ", null, undefined, 42, { mode: "show" }, ["show"], true]) {
        assert.equal(isVisibilityMode(value), false, String(value));
      }
    });
  });

  describe("DISPLAY_MODE_FIELD", () => {
    it("names the stored field of each kind", () => {
      assert.deepEqual([...DISPLAY_MODE_KINDS], ["reasoning", "tool"]);
      assert.deepEqual(
        Object.fromEntries(DISPLAY_MODE_KINDS.map((kind) => [kind, DISPLAY_MODE_FIELD[kind]])),
        { reasoning: "reasoningMode", tool: "toolMode" },
      );
    });
  });

  describe("parseDisplayModes", () => {
    it("keeps a valid field and drops a malformed one", () => {
      assert.deepEqual(parseDisplayModes({ reasoningMode: "bogus", toolMode: "hide" }), { toolMode: "hide" });
    });

    it("keeps auto as an ordinary value", () => {
      assert.deepEqual(parseDisplayModes({ reasoningMode: "auto", toolMode: "auto" }), { reasoningMode: "auto", toolMode: "auto" });
    });

    it("drops unknown keys", () => {
      assert.deepEqual(parseDisplayModes({ toolMode: "show", extra: 1 }), { toolMode: "show" });
    });

    it("returns an empty choice for non-objects", () => {
      for (const raw of [null, undefined, "show", 42, [], ["show"], true]) {
        assert.deepEqual(parseDisplayModes(raw), {}, String(raw));
      }
    });
  });

  describe("parseStoredDisplayModes", () => {
    it("reads an absent or corrupt document as an empty choice", () => {
      for (const text of [null, undefined, "", "not json", "null", "[]", '"show"', "42"]) {
        assert.deepEqual(parseStoredDisplayModes(text), {}, String(text));
      }
    });

    it("reads a valid document", () => {
      assert.deepEqual(parseStoredDisplayModes('{"reasoningMode":"collapsed","toolMode":"hide"}'), { reasoningMode: "collapsed", toolMode: "hide" });
    });

    it("drops one bad field of a document", () => {
      assert.deepEqual(parseStoredDisplayModes('{"reasoningMode":"nope","toolMode":"show"}'), { toolMode: "show" });
    });
  });

  describe("serializeDisplayModes", () => {
    it("omits absent fields", () => {
      assert.deepEqual(
        [serializeDisplayModes({}), serializeDisplayModes({ reasoningMode: "show" }), serializeDisplayModes({ reasoningMode: "auto", toolMode: "hide" })],
        ["{}", '{"reasoningMode":"show"}', '{"reasoningMode":"auto","toolMode":"hide"}'],
      );
    });

    it("round-trips through parseStoredDisplayModes", () => {
      const choice = { reasoningMode: "collapsed" as const, toolMode: "auto" as const };
      assert.deepEqual(parseStoredDisplayModes(serializeDisplayModes(choice)), choice);
    });
  });

  describe("withDisplayMode", () => {
    it("writes one slot and keeps the other", () => {
      assert.deepEqual(withDisplayMode({ toolMode: "hide" }, "reasoning", "show"), { reasoningMode: "show", toolMode: "hide" });
    });

    it("never creates an undefined field", () => {
      const next = withDisplayMode({}, "tool", "auto");
      assert.deepEqual(next, { toolMode: "auto" });
      assert.deepEqual(Object.keys(next).sort(), ["toolMode"]);
    });

    it("stores auto like any other mode", () => {
      assert.deepEqual(withDisplayMode({ reasoningMode: "hide", toolMode: "show" }, "reasoning", "auto"), { reasoningMode: "auto", toolMode: "show" });
    });

    it("leaves the input untouched", () => {
      const choice = { toolMode: "hide" as const };
      withDisplayMode(choice, "tool", "show");
      assert.deepEqual(choice, { toolMode: "hide" });
    });
  });

  describe("withoutDisplayMode", () => {
    it("drops one slot and keeps the other", () => {
      assert.deepEqual(withoutDisplayMode({ reasoningMode: "auto", toolMode: "show" }, "reasoning"), { toolMode: "show" });
      assert.deepEqual(withoutDisplayMode({}, "tool"), {});
    });
  });

  describe("resolveDisplayDefaults", () => {
    it("starts both fields at auto when nothing is chosen", () => {
      assert.deepEqual(resolveDisplayDefaults(undefined, undefined), { reasoningMode: "auto", toolMode: "auto" });
    });

    it("prefers the persisted cycle over the setting", () => {
      assert.deepEqual(
        resolveDisplayDefaults({ reasoningMode: "auto", toolMode: "show" }, { reasoningMode: "collapsed", toolMode: "hide" }),
        { reasoningMode: "auto", toolMode: "show" },
      );
    });

    it("prefers the setting over auto", () => {
      assert.deepEqual(resolveDisplayDefaults(undefined, { reasoningMode: "collapsed", toolMode: "hide" }), { reasoningMode: "collapsed", toolMode: "hide" });
    });

    it("resolves each field on its own", () => {
      assert.deepEqual(
        resolveDisplayDefaults({ reasoningingMode: "hide", toolMode: "show" }, { reasoningMode: "collapsed" }),
        { reasoningMode: "collapsed", toolMode: "show" },
      );
    });

    it("validates both layers: a malformed field falls through to the next layer", () => {
      assert.deepEqual(
        resolveDisplayDefaults({ reasoningMode: 42, toolMode: "hide" }, { reasoningMode: "collapsed", toolMode: "open" }),
        { reasoningMode: "collapsed", toolMode: "hide" },
      );
      assert.deepEqual(resolveDisplayDefaults("show", []), { reasoningMode: "auto", toolMode: "auto" });
    });
  });

  describe("displayModeCycleOf", () => {
    it("accepts a valid payload", () => {
      assert.deepEqual(displayModeCycleOf({ kind: "tool", mode: "show" }), { kind: "tool", mode: "show" });
    });

    it("returns undefined for anything else", () => {
      for (const raw of [
        { kind: "Reasoning", mode: "show" },
        { kind: "reasoning", mode: "Show" },
        { kind: "reasoning" },
        { mode: "show" },
        {},
        "reasoning",
        null,
        undefined,
        42,
        ["reasoning", "show"],
      ]) {
        assert.equal(displayModeCycleOf(raw), undefined, JSON.stringify(raw) ?? String(raw));
      }
    });
  });
});

describe("carriesDisplayDefaults", () => {
  it("selects view show-chat, view show-child and session-meta only", () => {
    assert.equal(carriesDisplayDefaults({ t: "view", view: "show-chat" }), true);
    assert.equal(carriesDisplayDefaults({ t: "view", view: "show-child" }), true);
    assert.equal(carriesDisplayDefaults({ t: "session-meta" }), true);
    for (const frame of [
      { t: "view", view: "welcome" },
      { t: "view", view: "add-form" },
      { t: "view" },
      { t: "display-defaults" },
      { t: "op" },
      { view: "show-chat" },
      "session-meta", null, undefined, 7, [],
    ]) assert.equal(carriesDisplayDefaults(frame), false, JSON.stringify(frame) ?? String(frame));
  });
});

describe("createDisplayModeStore", () => {
  function backend(initial?: unknown): { read(): unknown; write(choice: unknown): void; value: unknown; writes: unknown[] } {
    const state = { value: initial, writes: [] as unknown[] };
    return {
      read: () => state.value,
      write: (choice: unknown) => { state.value = choice; state.writes.push(choice); },
      get value() { return state.value; },
      writes: state.writes,
    };
  }

  it("without settings it resolves persisted over auto", () => {
    const b = backend({ toolMode: "hide" });
    const store = createDisplayModeStore(b);
    assert.deepEqual(store.defaults(), { reasoningMode: "auto", toolMode: "hide" });
    store.cycle("reasoning", "show");
    assert.deepEqual(b.value, { toolMode: "hide", reasoningMode: "show" });
    assert.deepEqual(store.defaults(), { reasoningMode: "show", toolMode: "hide" });
  });

  it("with settings it resolves persisted over setting over auto, read at each call", () => {
    let settings: unknown = { reasoningMode: "collapsed", toolMode: "show" };
    const b = backend({ toolMode: "hide" });
    const store = createDisplayModeStore(b, { settings: () => settings });
    assert.deepEqual(store.defaults(), { reasoningMode: "collapsed", toolMode: "hide" });
    settings = { reasoningMode: "hide" };
    assert.deepEqual(store.defaults(), { reasoningMode: "hide", toolMode: "hide" });
    settings = undefined;
    assert.deepEqual(store.defaults(), { reasoningMode: "auto", toolMode: "hide" });
  });

  it("reset drops one slot, keeps the other and lets the setting apply again", () => {
    const b = backend({ reasoningMode: "auto", toolMode: "hide" });
    const store = createDisplayModeStore(b, { settings: () => ({ reasoningMode: "collapsed" }) });
    store.reset("reasoning");
    assert.deepEqual(b.value, { toolMode: "hide" });
    assert.deepEqual(store.defaults(), { reasoningMode: "collapsed", toolMode: "hide" });
  });

  it("an untrusted backend value reads as absent per field", () => {
    for (const value of ["bogus", null, undefined, [], 7, { reasoningMode: 42 }]) {
      assert.deepEqual(createDisplayModeStore(backend(value)).defaults(), { reasoningMode: "auto", toolMode: "auto" }, JSON.stringify(value) ?? "undefined");
    }
  });

  it("a throwing or rejecting write is logged and never thrown", async () => {
    const recording = createRecordingLog();
    const log = recording.log;
    createDisplayModeStore({ read: () => undefined, write: () => { throw new Error("sync boom"); } }, { log }).cycle("tool", "hide");
    createDisplayModeStore({ read: () => undefined, write: () => Promise.reject(new Error("async boom")) }, { log }).cycle("tool", "hide");
    await new Promise((resolve) => setImmediate(resolve));
    const lines = recording.lines();
    assert.equal(lines.length, 2);
    assert.deepEqual(recording.entries.map((entry) => entry.level), ["error", "error"]);
    assert.match(lines[0]!, /sync boom/);
    assert.match(lines[1]!, /async boom/);
    // Without a logger the failure is swallowed.
    createDisplayModeStore({ read: () => undefined, write: () => { throw new Error("quiet"); } }).reset("tool");
  });
});
