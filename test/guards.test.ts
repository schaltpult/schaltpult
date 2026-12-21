import assert from "node:assert";
import { errorMessage } from "../src/util/errorMessage.js";
import { fieldsOf, isObjectLike, isPlainObject, recordList } from "../src/util/guards.js";

describe("isPlainObject", () => {
  const cases: { name: string; value: unknown; expected: boolean }[] = [
    { name: "plain object", value: { a: 1 }, expected: true },
    { name: "empty object", value: {}, expected: true },
    { name: "array", value: [], expected: false },
    { name: "null", value: null, expected: false },
    { name: "undefined", value: undefined, expected: false },
    { name: "string", value: "text", expected: false },
    { name: "number", value: 7, expected: false },
    { name: "class instance", value: new (class Example {})(), expected: true },
    { name: "null-prototype object", value: Object.create(null), expected: true },
  ];

  for (const { name, value, expected } of cases) {
    it(name, () => {
      assert.strictEqual(isPlainObject(value), expected);
    });
  }
});

describe("isObjectLike", () => {
  const cases: { name: string; value: unknown; expected: boolean }[] = [
    { name: "plain object", value: { a: 1 }, expected: true },
    { name: "array", value: [], expected: true },
    { name: "null", value: null, expected: false },
    { name: "undefined", value: undefined, expected: false },
    { name: "string", value: "text", expected: false },
    { name: "number", value: 7, expected: false },
    { name: "function", value: () => 1, expected: false },
  ];

  for (const { name, value, expected } of cases) {
    it(name, () => {
      assert.strictEqual(isObjectLike(value), expected);
    });
  }
});

describe("fieldsOf", () => {
  it("returns the same object for an object", () => {
    const value = { a: 1 };
    assert.strictEqual(fieldsOf(value), value);
  });

  it("returns the same array for an array, so field reads match an unchecked cast", () => {
    const value = [1, 2];
    assert.strictEqual(fieldsOf(value), value as unknown);
    assert.strictEqual(fieldsOf(value).path, undefined);
  });

  for (const value of [null, undefined, "text", 7, true]) {
    it(`reads ${String(value)} as an object with no fields`, () => {
      assert.deepStrictEqual(fieldsOf(value), {});
      assert.strictEqual(fieldsOf(value).path, undefined);
    });
  }

  it("returns a fresh empty record per call", () => {
    assert.notStrictEqual(fieldsOf(null), fieldsOf(null));
  });
});

describe("recordList", () => {
  it("keeps object entries by identity and reads other entries as empty records", () => {
    const first = { id: "a" };
    const list = recordList([first, null, "x", undefined, 3]);
    assert.strictEqual(list[0], first);
    assert.deepStrictEqual(list.slice(1), [{}, {}, {}, {}]);
  });

  for (const value of [undefined, null, "list", { length: 1 }, 5]) {
    it(`yields an empty list for non-array ${JSON.stringify(value) ?? "undefined"}`, () => {
      assert.deepStrictEqual(recordList(value), []);
    });
  }
});

describe("errorMessage", () => {
  class ExampleError extends Error {}

  const cases: { name: string; value: unknown; expected: string }[] = [
    { name: "Error", value: new Error("boom"), expected: "boom" },
    { name: "Error subclass", value: new ExampleError("subclass boom"), expected: "subclass boom" },
    { name: "string", value: "plain text", expected: "plain text" },
    { name: "number", value: 42, expected: "42" },
    { name: "object", value: { a: 1 }, expected: "[object Object]" },
    { name: "undefined", value: undefined, expected: "undefined" },
    { name: "null", value: null, expected: "null" },
  ];

  for (const { name, value, expected } of cases) {
    it(name, () => {
      assert.strictEqual(errorMessage(value), expected);
    });
  }
});
