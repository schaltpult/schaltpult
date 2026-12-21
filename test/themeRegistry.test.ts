// Round 2 (F23/D9): the built-in theme registry and its CSS emission. Constant
// level only; the webapp spec proves the applied result in a browser.

import assert from "node:assert/strict";
import { MOCHA, STANDALONE_DESIGN_TOKENS, THEMES } from "../src/webview/standalone/tokens.js";

const ORDERED_IDS = ["mocha", "macchiato", "frappe", "latte", "tokyo-night", "tokyo-day"];
const MOCHA_KEYS = Object.keys(MOCHA).sort();

describe("built-in theme registry (round 2)", () => {
  it("lists Mocha first, then the built-ins in their published order", () => {
    assert.deepEqual(THEMES.map(theme => theme.id), ORDERED_IDS);
    assert.equal(new Set(THEMES.map(theme => theme.label)).size, THEMES.length, "labels are unique");
  });

  it("gives every theme the same complete token record", () => {
    for (const theme of THEMES) {
      assert.deepEqual(Object.keys(theme.tokens).sort(), MOCHA_KEYS, `${theme.id} token set`);
      for (const [token, value] of Object.entries(theme.tokens)) {
        assert.ok(value.length > 0, `${theme.id} ${token} is empty`);
      }
    }
  });

  it("declares the dark/light scheme for every theme", () => {
    for (const theme of THEMES) {
      assert.ok(theme.scheme === "dark" || theme.scheme === "light", `${theme.id} scheme`);
    }
    assert.equal(THEMES.find(theme => theme.id === "latte")?.scheme, "light");
    assert.equal(THEMES.find(theme => theme.id === "tokyo-day")?.scheme, "light");
  });

  it("keeps the derived signal beds equal to their soft roles in every theme", () => {
    for (const theme of THEMES) {
      assert.equal(theme.tokens["diff-add-bg"], theme.tokens["ok-soft"], `${theme.id} add bed`);
      assert.equal(theme.tokens["diff-del-bg"], theme.tokens["bad-soft"], `${theme.id} del bed`);
    }
  });

  it("derives the new themes' diff ink from the same signal swatch", () => {
    for (const theme of THEMES.filter(candidate => candidate.id !== "mocha" && candidate.id !== "latte")) {
      assert.equal(theme.tokens["diff-add-fg"], theme.tokens.ok, `${theme.id} add ink`);
      assert.equal(theme.tokens["diff-del-fg"], theme.tokens.bad, `${theme.id} del ink`);
    }
  });
});

describe("theme blocks in the design-token layer", () => {
  it("emits Mocha unconditionally on :root and one block per other theme", () => {
    assert.match(STANDALONE_DESIGN_TOKENS, /:root \{[\s\S]*color-scheme: dark;/);
    for (const theme of THEMES.filter(candidate => candidate.id !== "mocha")) {
      const block = new RegExp(`:root\\[data-theme="${theme.id}"\\] \\{ color-scheme: ${theme.scheme};`);
      assert.match(STANDALONE_DESIGN_TOKENS, block, `${theme.id} block missing`);
    }
    assert.equal(
      [...STANDALONE_DESIGN_TOKENS.matchAll(/:root\[data-theme="[a-z-]+"\]/g)].length,
      THEMES.length - 1,
      "exactly one attribute block per non-default theme",
    );
  });

  it("declares every token inside each theme block", () => {
    for (const theme of THEMES.filter(candidate => candidate.id !== "mocha")) {
      const start = STANDALONE_DESIGN_TOKENS.indexOf(`:root[data-theme="${theme.id}"]`);
      assert.ok(start >= 0, `${theme.id} block start`);
      const block = STANDALONE_DESIGN_TOKENS.slice(start, STANDALONE_DESIGN_TOKENS.indexOf("}", start));
      for (const token of MOCHA_KEYS) {
        assert.ok(block.includes(`--acp-${token}:`), `${theme.id} declares --acp-${token}`);
      }
    }
  });
});
