// The browser display-mode store: the user-level last cycle in one localStorage
// key, read through parseStoredDisplayModes on every access.

import assert from "node:assert/strict";
import type { AppearanceStorage } from "../src/webapp/appearance.js";
import { memoryStorage } from "./support/storage.js";
import {
  DISPLAY_MODES_STORAGE_KEY,
  readDisplayModes,
  writeDisplayModes,
} from "../src/webapp/displayModes.js";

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
