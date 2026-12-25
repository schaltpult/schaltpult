// Text a user decides on: invisible characters are written out, except the
// joins and variation selectors that keep emoji readable.

import assert from "node:assert/strict";
import { copyableText } from "../src/tui/sanitize.js";
import { BIDI_CONTROLS, CONTROLS, literalText, LONE_SURROGATES } from "../src/util/literalText.js";

describe("literal text", () => {
  it("writes out the default-ignorable characters, also above U+FFFF", () => {
    assert.equal(literalText("a\u00adb"), "a\\u00adb");
    assert.equal(literalText("a\u200db"), "a\\u200db");
    assert.equal(literalText("a\u2062b"), "a\\u2062b");
    assert.equal(literalText("a\u3164b"), "a\\u3164b");
    assert.equal(literalText("a\u180eb"), "a\\u180eb");
    assert.equal(literalText("a\u{e0041}b"), "a\\u{e0041}b");
    assert.equal(literalText("a\u{e0100}b"), "a\\u{e0100}b");
    assert.equal(literalText("rm a\u202eb\x1b[8m\u200b"), "rm a\\u202eb\\u001b[8m\\u200b");
    assert.equal(literalText("a\u2028b\u2029c"), "a\\u2028b\\u2029c");
  });

  it("keeps emoji sequences readable", () => {
    for (const emoji of ["😀\u200d😀", "👨\u200d👩\u200d👧", "❤️\u200d🔥", "👍🏽\u200d👋", "😀\ufe0f", "👨🏽\u200d👩🏽\u200d👧🏽"]) {
      assert.equal(literalText(emoji), emoji, JSON.stringify(emoji));
    }
    assert.equal(literalText("\ufe0f😀"), "\\ufe0f😀", "U+FE0F is kept only after an extended pictographic");
    assert.equal(literalText("a\u200d😀"), "a\\u200d😀");
    assert.equal(literalText("😀\u200da"), "😀\\u200da");
    assert.equal(literalText("😀\u200d\u200d😀"), "😀\\u200d\\u200d😀");
    assert.equal(literalText("😀\ufe00"), "😀\\ufe00", "other variation selectors are written out");
  });

  it("replaces lone surrogates with U+FFFD", () => {
    assert.equal(literalText("a\ud800b"), "a\ufffdb");
    assert.equal(literalText("a\udc00b"), "a\ufffdb");
    assert.equal(literalText("😀\ud800"), "😀\ufffd");
    assert.equal(literalText("😀"), "😀");
  });

  it("exports control patterns with global and unicode flags", () => {
    for (const pattern of [CONTROLS, BIDI_CONTROLS, LONE_SURROGATES]) {
      assert.match(pattern.flags, /g/);
      assert.match(pattern.flags, /u/);
    }
  });

  it("keeps terminal cleaning free of the control characters", () => {
    assert.equal(copyableText("a\x1b[31mb\u202ec\ud800"), "abc\ufffd");
  });
});
