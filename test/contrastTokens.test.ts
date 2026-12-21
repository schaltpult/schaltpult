// INV-6: every token pair the standalone surfaces actually use meets WCAG AA
// in both schemes — 4.5:1 for text, 3:1 for boundaries, focus rings and icons.
// Thresholds are fixed; the palette is tuned to them, never the other way.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { LATTE, MOCHA, PAIRS, THEMES } from "../src/webview/standalone/tokens.js";

interface ContrastApi {
  contrastRatio(a: string, b: string): number;
}

// scripts/contrast.mjs stays plain ESM outside the TypeScript build so future
// tooling can reuse it; Node 24 loads it through require(esm).
const { contrastRatio } = createRequire(__filename)("../../scripts/contrast.mjs") as ContrastApi;

const schemes = [
  ["MOCHA", MOCHA],
  ["LATTE", LATTE],
] as const;

// Catppuccin Mocha's 26 swatches. Everything else in MOCHA is a documented
// blend or shade from the token map, never an invented swatch.
const CANONICAL_MOCHA = new Set([
  "#f5e0dc", "#f2cdcd", "#f5c2e7", "#cba6f7", "#f38ba8", "#eba0ac", "#fab387",
  "#f9e2af", "#a6e3a1", "#94e2d5", "#89dceb", "#74c7ec", "#89b4fa", "#b4befe",
  "#cdd6f4", "#bac2de", "#a6adc8", "#9399b2", "#7f849c", "#6c7086", "#585b70",
  "#45475a", "#313244", "#1e1e2e", "#181825", "#11111b",
]);

const DERIVED_MOCHA = new Set([
  "accent-hover",
  "accent-soft",
  "warn-soft",
  "ok-soft",
  "bad-soft",
  "info-soft",
  "diff-add-bg",
  "diff-del-bg",
  "thought-bg",
]);

describe("standalone design tokens meet WCAG AA (INV-6)", () => {
  it("keeps Mocha and Latte byte-identical to the shipped palettes", () => {
    assert.deepEqual(THEMES.find(theme => theme.id === "mocha")?.tokens, MOCHA);
    assert.deepEqual(THEMES.find(theme => theme.id === "latte")?.tokens, LATTE);
  });

  it("covers text and non-text pairs", () => {
    assert.ok(PAIRS.length >= 25, `expected the used pairs, found ${PAIRS.length}`);
    assert.ok(PAIRS.some(([, , min]) => min === 4.5), "expected 4.5:1 text pairs");
    assert.ok(PAIRS.some(([, , min]) => min === 3), "expected 3:1 boundary pairs");
  });

  it("uses only canonical Catppuccin Mocha swatches outside the derived blends", () => {
    const swatches = Object.entries(MOCHA).filter(([name, value]) =>
      !DERIVED_MOCHA.has(name) && /^#[0-9a-f]{6}$/.test(value));
    assert.ok(swatches.length >= 20, `expected the swatch tokens, found ${swatches.length}`);
    for (const [name, value] of swatches) {
      assert.ok(
        CANONICAL_MOCHA.has(value),
        `--acp-${name}: ${value} is not a canonical Catppuccin Mocha swatch`,
      );
    }
  });

  it("takes the focus ring from the accent in Mocha and from accent-text in Latte", () => {
    assert.equal(MOCHA.focus, MOCHA.accent);
    assert.equal(LATTE.focus, LATTE["accent-text"]);
  });

  for (const [scheme, palette] of schemes) {
    describe(scheme, () => {
      for (const [foreground, background, minimum] of PAIRS) {
        it(`${foreground} on ${background} reaches ${minimum}:1`, () => {
          const ratio = contrastRatio(palette[foreground], palette[background]);
          assert.ok(
            ratio >= minimum,
            `${scheme} ${foreground} (${palette[foreground]}) on ${background} (${palette[background]}) `
              + `is ${ratio.toFixed(2)}:1, below ${minimum}:1`,
          );
        });
      }
    });
  }

  it("sanity-checks the WCAG helper at the endpoints", () => {
    assert.equal(contrastRatio("#000000", "#ffffff"), 21);
    assert.equal(contrastRatio("#123456", "#123456"), 1);
  });
});

// Round 2 (F23/D9): the four new themes ship their published palettes
// unmodified, so their contrast is reported, never enforced. A pair below the
// text/boundary floor is "below"; below 3:1 / 1.5:1 it is UNREADABLE.
describe("built-in theme contrast report (not enforced)", () => {
  for (const theme of THEMES.filter(candidate => candidate.id !== "mocha" && candidate.id !== "latte")) {
    it(`${theme.id} reports the pairs below their threshold`, () => {
      for (const [foreground, background, minimum] of PAIRS) {
        const ratio = contrastRatio(theme.tokens[foreground], theme.tokens[background]);
        if (ratio >= minimum) continue;
        const floor = minimum === 4.5 ? 3 : 1.5;
        const verdict = ratio < floor ? "UNREADABLE" : "below";
        console.log(`[${theme.id}] ${verdict} ${foreground} on ${background}: ${ratio.toFixed(2)}:1 < ${minimum}:1`);
      }
    });
  }
});
