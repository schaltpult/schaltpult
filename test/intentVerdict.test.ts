// S-3: the shared verdict/membership leaf behind the three intent validators.
// Pure node — no DOM, no transport.

import assert from "node:assert/strict";
import { memberOf, nonEmptyString, reject, type Verdict } from "../src/protocol/intentVerdict.js";

type Failure = { accepted: false; reason: string };
const fails = (reason: string): Failure => ({ accepted: false, reason });

type MemberCase = {
  title: string;
  raw: Record<string, unknown>;
  field: string;
  allowed: readonly string[];
  notListedReason: string;
  expected: string | Failure;
};

describe("S-3 shared intent verdict helpers", () => {
  describe("reject", () => {
    it("returns the false verdict with the reason unchanged", () => {
      assert.deepEqual(reject("non-string chatId"), fails("non-string chatId"));
    });

    it("is assignable to a verdict union with any intent type", () => {
      const verdict: Verdict<{ command: string }> = reject("malformed payload");
      assert.deepEqual(verdict, fails("malformed payload"));
    });
  });

  describe("nonEmptyString", () => {
    const cases = [
      { title: "returns a non-empty string", raw: { field: "value" }, field: "field", expected: "value" },
      { title: "rejects an empty string", raw: { field: "" }, field: "field", expected: fails("non-string field") },
      { title: "rejects a non-string", raw: { field: 7 }, field: "field", expected: fails("non-string field") },
      { title: "rejects a missing field", raw: {}, field: "field", expected: fails("non-string field") },
      {
        title: "names the requested field in the reason",
        raw: { chatId: "" },
        field: "chatId",
        expected: fails("non-string chatId"),
      },
    ];
    for (const { title, raw, field, expected } of cases) {
      it(title, () => {
        assert.deepEqual(nonEmptyString(raw, field), expected);
      });
    }
  });

  describe("memberOf", () => {
    const allowed = ["alpha", "beta"] as const;
    const cases: MemberCase[] = [
      {
        title: "returns a listed value",
        raw: { id: "alpha" },
        field: "id",
        allowed,
        notListedReason: "id is not listed",
        expected: "alpha",
      },
      {
        title: "rejects an empty string before the list check",
        raw: { id: "" },
        field: "id",
        allowed,
        notListedReason: "id is not listed",
        expected: fails("non-string id"),
      },
      {
        title: "rejects a non-string before the list check",
        raw: { id: 7 },
        field: "id",
        allowed,
        notListedReason: "id is not listed",
        expected: fails("non-string id"),
      },
      {
        title: "rejects a missing field",
        raw: {},
        field: "id",
        allowed,
        notListedReason: "id is not listed",
        expected: fails("non-string id"),
      },
      {
        title: "rejects an unlisted value with the caller's reason",
        raw: { id: "gamma" },
        field: "id",
        allowed,
        notListedReason: "id is not listed",
        expected: fails("id is not listed"),
      },
      {
        title: "does not accept a differently cased listed value",
        raw: { id: "Alpha" },
        field: "id",
        allowed,
        notListedReason: "id is not listed",
        expected: fails("id is not listed"),
      },
      {
        title: "rejects an empty string even when the list contains it",
        raw: { id: "" },
        field: "id",
        allowed: ["alpha", ""],
        notListedReason: "id is not listed",
        expected: fails("non-string id"),
      },
      {
        title: "honours a custom field and reason",
        raw: { chatId: "other" },
        field: "chatId",
        allowed: ["open"],
        notListedReason: "chatId is not an open chat",
        expected: fails("chatId is not an open chat"),
      },
    ];
    for (const { title, raw, field, allowed: list, notListedReason, expected } of cases) {
      it(title, () => {
        assert.deepEqual(memberOf(raw, field, list, notListedReason), expected);
      });
    }
  });
});
