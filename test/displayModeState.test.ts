// The VS Code display-mode store: the user-level last cycle in one memento
// key, read through parseDisplayModes on every access.

import { createRecordingLog } from "./support/recordingLog.js";
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { createDisplayModeState, DISPLAY_MODES_STATE_KEY, type MementoLike } from "../src/vscode/displayModeState.js";
import { memoryState } from "./support/memoryState.js";

function memento(initial?: Record<string, unknown>): MementoLike & { writes: { key: string; value: unknown }[] } {
  const state = memoryState({ clone: true });
  for (const [key, value] of Object.entries(initial ?? {})) state.update(key, value);
  state.writes.length = 0;
  return state;
}

describe("displayModeState", () => {
  it("a cycle writes one slot and leaves the other", () => {
    const m = memento({ [DISPLAY_MODES_STATE_KEY]: { reasoningMode: "hide" } });
    const store = createDisplayModeState(m);
    store.cycle("tool", "show");
    assert.deepEqual(m.get(DISPLAY_MODES_STATE_KEY), { reasoningMode: "hide", toolMode: "show" });
    assert.deepEqual(m.writes, [{ key: DISPLAY_MODES_STATE_KEY, value: { reasoningMode: "hide", toolMode: "show" } }]);
    store.cycle("reasoning", "auto");
    assert.deepEqual(m.get(DISPLAY_MODES_STATE_KEY), { reasoningMode: "auto", toolMode: "show" });
  });

  it("reset drops one slot so the setting applies again and keeps the other", () => {
    const m = memento({ [DISPLAY_MODES_STATE_KEY]: { reasoningMode: "auto", toolMode: "hide" } });
    const store = createDisplayModeState(m);
    store.reset("reasoning");
    assert.deepEqual(m.get(DISPLAY_MODES_STATE_KEY), { toolMode: "hide" });
    assert.deepEqual(store.defaults({ reasoningMode: "collapsed", toolMode: "show" }), { reasoningMode: "collapsed", toolMode: "hide" });
  });

  it("defaults prefers the stored value over the setting and the setting over auto", () => {
    const m = memento({ [DISPLAY_MODES_STATE_KEY]: { toolMode: "hide" } });
    const store = createDisplayModeState(m);
    assert.deepEqual(store.defaults({ reasoningMode: "collapsed", toolMode: "show" }), { reasoningMode: "collapsed", toolMode: "hide" });
    assert.deepEqual(store.defaults({}), { reasoningMode: "auto", toolMode: "hide" });
    store.cycle("reasoning", "auto");
    assert.deepEqual(store.defaults({ reasoningMode: "collapsed" }), { reasoningMode: "auto", toolMode: "hide" });
    assert.deepEqual(createDisplayModeState(memento()).defaults(undefined), { reasoningMode: "auto", toolMode: "auto" });
  });

  it("a corrupt memento value reads as absent without throwing", () => {
    for (const value of ["bogus", [], { reasoningMode: 42 }, null, 7]) {
      const store = createDisplayModeState(memento({ [DISPLAY_MODES_STATE_KEY]: value }));
      assert.deepEqual(store.defaults({ reasoningMode: "collapsed", toolMode: "show" }), { reasoningMode: "collapsed", toolMode: "show" }, JSON.stringify(value));
      assert.deepEqual(store.defaults(undefined), { reasoningMode: "auto", toolMode: "auto" });
    }
    assert.deepEqual(
      createDisplayModeState(memento({ [DISPLAY_MODES_STATE_KEY]: { reasoningMode: "show", toolMode: 42 } })).defaults(undefined),
      { reasoningMode: "show", toolMode: "auto" },
    );
  });

  it("a rejecting update is logged and does not throw", async () => {
    const recording = createRecordingLog();
    const store = createDisplayModeState({ get: () => undefined, update: () => Promise.reject(new Error("disk full")) }, { log: recording.log });
    store.cycle("tool", "hide");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(recording.entries.map((entry) => entry.level), ["error"]);
    assert.match(recording.lines()[0]!, /disk full/);
  });

  it("a synchronous update is accepted", () => {
    const m = memento();
    const recording = createRecordingLog();
    createDisplayModeState(m, { log: recording.log }).cycle("reasoning", "show");
    assert.deepEqual(m.get(DISPLAY_MODES_STATE_KEY), { reasoningMode: "show" });
    assert.deepEqual(recording.entries, []);
  });
});
