import assert from "node:assert/strict";
import { pickNote } from "../src/webview/pickPanel.js";

describe("pickNote", () => {
  it("uses the panel's empty and no-match copy when nothing is found", () => {
    const copy = {
      noun: { one: "prompt", many: "prompts" },
      order: "first" as const,
      empty: () => "No prompt is saved yet.",
      noMatch: () => "No saved prompt matches.",
    };
    assert.equal(pickNote({ found: 0, shown: 0, total: 0 }, copy), "No prompt is saved yet.");
    assert.equal(pickNote({ found: 0, shown: 0, total: 3 }, copy), "No saved prompt matches.");
  });

  it("keeps each panel's order wording and singular/plural noun", () => {
    const newest = {
      noun: { one: "message", many: "messages" },
      order: "newest" as const,
      empty: () => "none",
      noMatch: () => "no match",
    };
    const first = {
      noun: { one: "prompt", many: "prompts" },
      order: "first" as const,
      empty: () => "none",
      noMatch: () => "no match",
    };
    assert.equal(pickNote({ found: 1, shown: 1, total: 1 }, newest), "1 message");
    assert.equal(pickNote({ found: 2, shown: 2, total: 2 }, newest), "2 messages");
    assert.equal(pickNote({ found: 5, shown: 2, total: 5 }, newest), "The newest 2 of 5 are shown.");
    assert.equal(pickNote({ found: 1, shown: 1, total: 1 }, first), "1 prompt");
    assert.equal(pickNote({ found: 2, shown: 2, total: 2 }, first), "2 prompts");
    assert.equal(pickNote({ found: 5, shown: 2, total: 5 }, first), "The first 2 of 5 are shown.");
  });
});
