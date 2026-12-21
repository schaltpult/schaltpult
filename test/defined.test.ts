import assert from "node:assert/strict";
import { defined } from "../src/util/defined.js";

type Case = {
  name: string;
  input: Record<string, unknown>;
  expected: Record<string, unknown>;
  removed: string[];
};

const cases: Case[] = [
  {
    name: "drops undefined-valued keys",
    input: { keep: 1, drop: undefined },
    expected: { keep: 1 },
    removed: ["drop"],
  },
  {
    name: "keeps null, 0, empty string and false",
    input: { nil: null, zero: 0, empty: "", no: false },
    expected: { nil: null, zero: 0, empty: "", no: false },
    removed: [],
  },
  {
    name: "returns an empty object when every value is undefined",
    input: { a: undefined, b: undefined },
    expected: {},
    removed: ["a", "b"],
  },
];

describe("defined", () => {
  for (const c of cases) {
    it(c.name, () => {
      const out = defined(c.input);
      assert.deepStrictEqual(out, c.expected);
      for (const key of c.removed) assert.equal(key in out, false, `${key} removed`);
    });
  }

  it("preserves key order", () => {
    const out = defined({ first: 1, skipped: undefined, third: 3, fourth: 4 });
    assert.deepEqual(Object.keys(out), ["first", "third", "fourth"]);
  });

  it("returns a new object and does not mutate the input", () => {
    const input = { keep: 1, drop: undefined };
    const out = defined(input);
    assert.notEqual(out, input);
    assert.deepEqual(Object.keys(input), ["keep", "drop"]);
    assert.equal("drop" in input, true);
    assert.equal(input.drop, undefined);
  });
});
