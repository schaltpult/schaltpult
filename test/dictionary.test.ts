// B08 (plan 06.2-11): the shared own-key dictionary policy — hostile
// prototype-named keys ("constructor", "toString", "__proto__") must never
// be inherited on read nor mutate the prototype chain on write.

import assert from "node:assert/strict";
import {
  cloneDictionary,
  getOwnValue,
  hasOwnKey,
  readValidatedDictionary,
  setOwnValue,
} from "../src/storage/dictionary.js";

function isNum(v: unknown): v is number {
  return typeof v === "number";
}

describe("dictionary own-key policy (B08)", () => {
  it("getOwnValue returns undefined for inherited names, values for own keys", () => {
    const record: Record<string, number> = { a: 1 };
    for (const name of ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"]) {
      assert.equal(getOwnValue(record, name), undefined, `${name} not inherited`);
      assert.equal(hasOwnKey(record, name), false);
    }
    assert.equal(getOwnValue(record, "a"), 1);
    assert.equal(getOwnValue(undefined, "a"), undefined);
    assert.equal(getOwnValue(null, "a"), undefined);
  });

  it("setOwnValue stores __proto__ as an own enumerable data key", () => {
    const record: Record<string, number> = {};
    setOwnValue(record, "__proto__", 7);
    setOwnValue(record, "b", 8);
    assert.equal(Object.getPrototypeOf(record), Object.prototype, "prototype unchanged");
    assert.equal(hasOwnKey(record, "__proto__"), true);
    assert.equal(getOwnValue(record, "__proto__"), 7);
    const roundtrip = JSON.parse(JSON.stringify(record)) as Record<string, number>;
    assert.equal(Object.hasOwn(roundtrip, "__proto__"), true, "JSON roundtrip keeps the own key");
    assert.deepEqual(Object.keys(record).sort(), ["__proto__", "b"]);
    assert.equal(getOwnValue(cloneDictionary(record), "__proto__"), 7, "clone preserves own key");
    assert.deepEqual(Object.keys(cloneDictionary(record)).sort(), ["__proto__", "b"]);
  });

  it("readValidatedDictionary keeps valid own entries, drops invalid ones, leaks nothing", () => {
    const source = JSON.parse('{"good": 1, "bad": "nope", "constructor": 2, "toString": 3}');
    const out = readValidatedDictionary(source, isNum);
    assert.equal(getOwnValue(out, "good"), 1);
    assert.equal(getOwnValue(out, "constructor"), 2, "own constructor key is data");
    assert.equal(getOwnValue(out, "toString"), 3);
    assert.equal(hasOwnKey(out, "bad"), false, "invalid value dropped");
    const none = readValidatedDictionary("garbage", isNum);
    assert.equal(getOwnValue(none, "constructor"), undefined);
    assert.deepEqual(Object.keys(none), []);
  });
});
