import assert from "node:assert/strict";
import { mapValid } from "../src/util/mapValid.js";

type Case = {
  name: string;
  raw: unknown;
  decode: (entry: unknown) => unknown;
  expected: unknown[];
};

const cases: Case[] = [
  { name: "treats a string as a non-array and returns []", raw: "junk", decode: () => "x", expected: [] },
  { name: "treats undefined as a non-array and returns []", raw: undefined, decode: () => "x", expected: [] },
  { name: "treats null as a non-array and returns []", raw: null, decode: () => "x", expected: [] },
  { name: "treats a plain object as a non-array and returns []", raw: { 0: "x" }, decode: () => "x", expected: [] },
  { name: "returns [] for an empty array", raw: [], decode: () => "x", expected: [] },
  {
    name: "keeps decoded entries in order and skips undefined results",
    raw: [1, "two", null, 3, { four: 4 }, 5],
    decode: (entry) => (typeof entry === "number" && entry % 2 === 1 ? { value: entry } : undefined),
    expected: [{ value: 1 }, { value: 3 }, { value: 5 }],
  },
  {
    name: "keeps falsy-but-defined decoded values (0, \"\", false, null)",
    raw: [0, "", false, null, undefined, true],
    decode: (entry) => entry,
    expected: [0, "", false, null, true],
  },
];

describe("mapValid", () => {
  for (const c of cases) {
    it(c.name, () => {
      assert.deepStrictEqual(mapValid(c.raw, c.decode), c.expected);
    });
  }
});
