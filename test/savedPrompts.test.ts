// Saved prompts and their search.
import assert from "node:assert/strict";
import { createSavedPrompts, savedPromptsAnswer, type SavedPromptsStorage } from "../src/chat/savedPrompts.js";
import { searchSavedPrompts } from "../src/presentation/savedPromptsView.js";

describe("saved prompts", () => {
  function memory(first?: unknown) {
    const state: { document: unknown; writes: number } = { document: first, writes: 0 };
    const storage: SavedPromptsStorage = { load: async () => state.document, save: async document => { state.document = structuredClone(document); state.writes++; } };
    return { state, storage };
  }

  it("adds, replaces by name whatever its case, sorts and removes", async () => {
    const { storage } = memory();
    const store = createSavedPrompts(storage);
    await store.set("  Write   tests ", "one");
    await store.set("Fix", "two");
    assert.deepEqual(await store.set("write TESTS", "three"), { prompts: [{ name: "Fix", text: "two" }, { name: "write TESTS", text: "three" }] });
    assert.deepEqual((await savedPromptsAnswer(store, { command: "chat/saved-prompt-remove", name: "Fix" })).prompts.map(prompt => prompt.name), ["write TESTS"]);
    assert.deepEqual(searchSavedPrompts((await store.answer()).prompts, "three write").length, 1);
  });

  it("refuses an empty name or text, and never replaces a list it cannot read", async () => {
    const { state, storage } = memory({ version: 99, prompts: "?" });
    const store = createSavedPrompts(storage);
    assert.match((await store.set("a", "b")).problem!, /could not be changed/);
    assert.equal(state.writes, 0);
    state.document = undefined;
    assert.match((await store.set(" ", "b")).problem!, /name/);
    assert.match((await store.set("a", " ")).problem!, /empty/);
    assert.equal(state.writes, 0);
  });

  it("writes nothing after a reset began", async () => {
    const { state, storage } = memory();
    const store = createSavedPrompts(storage);
    store.latch();
    assert.match((await store.set("a", "b")).problem!, /reset/);
    assert.equal(state.writes, 0);
  });
});
