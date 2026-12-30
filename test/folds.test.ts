// Fold state: the shared parsing and toggling, and the web app's one key.

import assert from "node:assert/strict";
import { parseFolds, parseStoredFolds, serializeFolds, toggleFold } from "../src/client/folds.js";
import { FOLD_STORAGE_KEY, readFolds, toggleStoredFold } from "../src/webapp/foldStorage.js";

function storage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

describe("fold state", () => {
  it("parses arrays of string ids and keeps unknown ids", () => {
    assert.deepEqual([...parseFolds(["context", "agents", "whatever"])], ["context", "agents", "whatever"]);
    assert.deepEqual([...parseFolds(["plan", 4, null])], ["plan"], "non-strings are ignored");
    assert.deepEqual([...parseFolds([])], []);
  });

  it("treats corrupt storage as nothing folded", () => {
    for (const corrupt of ["not json", "{", "null", "42", '{"context":true}', '"context"']) {
      assert.deepEqual([...parseStoredFolds(corrupt)], [], corrupt);
    }
    assert.deepEqual([...parseFolds({ context: true })], []);
    assert.deepEqual([...parseStoredFolds(null)], []);
    assert.deepEqual([...parseStoredFolds("")], []);
  });

  it("serialises a set and toggles without changing the old one", () => {
    const folded = new Set(["plan"]);
    const more = toggleFold(folded, "context");
    assert.deepEqual([...folded], ["plan"], "the old set is unchanged");
    assert.deepEqual([...more], ["plan", "context"]);
    assert.deepEqual([...toggleFold(more, "plan")], ["context"]);
    assert.deepEqual(serializeFolds(new Set(["queue", "running"])), ["queue", "running"]);
    assert.deepEqual([...parseFolds(serializeFolds(more))], ["plan", "context"]);
  });

  it("reads the web app key, and corrupt text folds nothing", () => {
    assert.equal([...readFolds(storage({ [FOLD_STORAGE_KEY]: '["context","chats"]' }))].join(","), "context,chats");
    assert.deepEqual([...readFolds(storage({ [FOLD_STORAGE_KEY]: '["context",' }))], []);
    assert.deepEqual([...readFolds(undefined)], []);
  });

  it("reads the stored set again before each write so another tab keeps its folds", () => {
    const store = storage({ [FOLD_STORAGE_KEY]: '["context"]' });
    // This tab last read an empty set; another tab folded context since.
    const next = toggleStoredFold(store, new Set(), "plan");
    assert.deepEqual([...next].sort(), ["context", "plan"]);
    assert.deepEqual(JSON.parse(store.data.get(FOLD_STORAGE_KEY)!) as string[], ["context", "plan"]);
    const back = toggleStoredFold(store, next, "context");
    assert.deepEqual([...back], ["plan"]);
  });

  it("still folds in memory while storage is unavailable or throws", () => {
    const noStore = toggleStoredFold(undefined, new Set(), "context");
    assert.deepEqual([...noStore], ["context"]);
    assert.deepEqual([...toggleStoredFold(undefined, noStore, "plan")], ["context", "plan"]);

    const broken = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
      removeItem: () => { throw new Error("blocked"); },
    };
    const one = toggleStoredFold(broken, new Set(), "context");
    assert.deepEqual([...one], ["context"]);
    const two = toggleStoredFold(broken, one, "plan");
    assert.deepEqual([...two], ["context", "plan"]);
    assert.deepEqual([...toggleStoredFold(broken, two, "context")], ["plan"]);

    const readOnly = { ...storage({ [FOLD_STORAGE_KEY]: '["plan"]' }), setItem: () => { throw new Error("full"); } };
    assert.deepEqual([...toggleStoredFold(readOnly, new Set(["context"]), "queue")].sort(), ["context", "queue"]);
  });

  it("recovers from corrupt stored text with the next toggle", () => {
    const store = storage({ [FOLD_STORAGE_KEY]: "{broken" });
    const next = toggleStoredFold(store, new Set(), "queue");
    assert.deepEqual([...next], ["queue"]);
    assert.equal(store.data.get(FOLD_STORAGE_KEY), '["queue"]');
  });
});
