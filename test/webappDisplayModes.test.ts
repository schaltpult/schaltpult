// The browser display-mode store: the user-level last cycle in one localStorage
// key, read through parseStoredDisplayModes on every access.

import assert from "node:assert/strict";
import type { AppearanceStorage } from "../src/webapp/appearance.js";
import {
  DISPLAY_MODES_STORAGE_KEY,
  readDisplayModes,
  writeDisplayModes,
} from "../src/webapp/displayModes.js";

type MemoryStorage = AppearanceStorage & { entries: Map<string, string> };

function memoryStorage(initial: Record<string, string> = {}): MemoryStorage {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, value); },
    removeItem: key => { entries.delete(key); },
  };
}

describe("webapp display modes", () => {
  it("stores the choice under its key and reads it back", () => {
    const storage = memoryStorage();
    writeDisplayModes(storage, { reasoningMode: "collapsed", toolMode: "hide" });
    assert.equal(storage.entries.get(DISPLAY_MODES_STORAGE_KEY), '{"reasoningMode":"collapsed","toolMode":"hide"}');
    assert.equal(DISPLAY_MODES_STORAGE_KEY, "schaltpult.displayModes");
    assert.deepEqual(readDisplayModes(storage), { reasoningMode: "collapsed", toolMode: "hide" });
  });

  it("reads a missing key, corrupt JSON and a bad field as absent", () => {
    assert.deepEqual(readDisplayModes(memoryStorage()), {});
    assert.deepEqual(readDisplayModes(memoryStorage({ [DISPLAY_MODES_STORAGE_KEY]: "{nope" })), {});
    assert.deepEqual(readDisplayModes(memoryStorage({ [DISPLAY_MODES_STORAGE_KEY]: "null" })), {});
    assert.deepEqual(readDisplayModes(memoryStorage({ [DISPLAY_MODES_STORAGE_KEY]: '{"reasoningMode":"bogus","toolMode":"show"}' })), { toolMode: "show" });
  });

  it("writes one slot of a read-modify-write cycle and keeps the other", () => {
    const storage = memoryStorage();
    writeDisplayModes(storage, { toolMode: "hide" });
    writeDisplayModes(storage, { ...readDisplayModes(storage), reasoningMode: "auto" });
    assert.deepEqual(readDisplayModes(storage), { reasoningMode: "auto", toolMode: "hide" });
  });

  it("never throws without a storage or with a throwing one", () => {
    assert.deepEqual(readDisplayModes(undefined), {});
    writeDisplayModes(undefined, { reasoningMode: "show" });
    const throwing: AppearanceStorage = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
      removeItem: () => { throw new Error("denied"); },
    };
    assert.deepEqual(readDisplayModes(throwing), {});
    writeDisplayModes(throwing, { reasoningMode: "show" });
  });
});
