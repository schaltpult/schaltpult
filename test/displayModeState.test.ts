// The VS Code display-mode store: the user-level last cycle in one memento
// key, read through parseDisplayModes on every access.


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
});
