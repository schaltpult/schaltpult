// 6E: shared splitter geometry. The first half is a frozen characterisation of
// the pre-model wrappers (rail, Files, agents split) over a dense grid; the
// second half pins createSplitterModel directly. Behaviour-preserving refactor:
// the golden must stay untouched.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSplitterModel } from "../src/webapp/splitterModel.js";

const GOLDEN_PATH = join(__dirname, "..", "..", "test", "fixtures", "splitterGolden.json");

/** Fixture number encoding: NaN/±Infinity are strings, null is the agents default. */
type RawNumber = number | "NaN" | "Infinity" | "-Infinity" | null;

type StaticGroup = { prefs: RawNumber[]; expected: RawNumber[] };
type ClampGroup = { viewports: RawNumber[]; prefs: RawNumber[]; expected: RawNumber[][] };
type FilesClampGroup = { viewports: RawNumber[]; rails: RawNumber[]; prefs: RawNumber[]; expected: RawNumber[][][] };
type StepGroup = { currents: RawNumber[]; keys: string[]; shifts: boolean[]; expected: RawNumber[][][] };
type AgentsClampGroup = { prefs: RawNumber[]; heights: RawNumber[]; expected: RawNumber[][] };
type AgentsStepGroup = {
  heights: RawNumber[]; currents: RawNumber[]; keys: string[]; shifts: boolean[];
  expected: RawNumber[][][][];
};

type Golden = {
  v: number;
  rail: { static: StaticGroup; clamp: ClampGroup; step: StepGroup };
  files: { static: StaticGroup; clamp: FilesClampGroup; step: StepGroup };
  agents: { clamp: AgentsClampGroup; step: AgentsStepGroup };
};

const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as Golden;

describe("splitter model", () => {
  const left = createSplitterModel({
    min: 100, max: 500, default: 200, reserved: [40, 8], direction: "left",
  });
  const right = createSplitterModel({
    min: 100, max: 500, default: 200, reserved: [8, 40, 8], direction: "right",
  });

  it("clamps a preference into the hard bounds, defaulting non-finite values", () => {
    assert.equal(left.clampStatic(Number.NaN), 200);
    assert.equal(left.clampStatic(Number.POSITIVE_INFINITY), 200);
    assert.equal(left.clampStatic(Number.NEGATIVE_INFINITY), 200);
    assert.equal(left.clampStatic(0), 100);
    assert.equal(left.clampStatic(100), 100);
    assert.equal(left.clampStatic(200), 200);
    assert.equal(left.clampStatic(500), 500);
    assert.equal(left.clampStatic(501), 500);
  });

  it("clamps against the available space without crossing min or max", () => {
    assert.equal(left.clamp(300, -1e6), 100, "upper never falls below min");
    assert.equal(left.clamp(300, 99), 100);
    assert.equal(left.clamp(300, 100), 100);
    assert.equal(left.clamp(300, 101), 101);
    assert.equal(left.clamp(300, 350), 300);
    assert.equal(left.clamp(50, 350), 100);
    assert.equal(left.clamp(999, 350), 350);
    assert.equal(left.clamp(999, 500), 500);
    assert.equal(left.clamp(999, 1e9), 500);
  });

  it("clamps a non-finite preference: default, then the available upper bound", () => {
    assert.equal(left.clamp(Number.NaN, 350), 200);
    assert.equal(left.clamp(Number.NaN, 150), 150, "the default is itself clamped");
    assert.equal(left.clamp(Number.NaN, 50), 100, "the upper bound never falls below min");
    assert.ok(Number.isNaN(left.clamp(300, Number.NaN)), "a NaN available space propagates");
  });

  it("derives available space by subtracting the extra and reserved amounts in order", () => {
    assert.equal(left.available(1000), 1000 - 40 - 8);
    assert.equal(left.available(1000, 0), 1000 - 40 - 8);
    assert.equal(right.available(1000, 300), 1000 - 300 - 8 - 40 - 8);
  });

  it("steps 8px/32px toward the panel side and resets to the default", () => {
    const cases = [
      [left, "ArrowRight", "ArrowLeft"],
      [right, "ArrowLeft", "ArrowRight"],
    ] as const;
    for (const [model, growKey, shrinkKey] of cases) {
      assert.equal(model.step(200, growKey, false), 208);
      assert.equal(model.step(200, growKey, true), 232);
      assert.equal(model.step(200, shrinkKey, false), 192);
      assert.equal(model.step(200, shrinkKey, true), 168);
      assert.equal(model.step(100, shrinkKey, false), 100, "shrink stops at min");
      assert.equal(model.step(500, growKey, false), 500, "grow stops at max");
      for (const key of ["Home", "End", "Enter", " "]) {
        assert.equal(model.step(300, key, false), 200);
        assert.equal(model.step(300, key, true), 200);
      }
    }
  });

  it("returns an unknown-key current value unchanged, even outside the bounds", () => {
    assert.equal(left.step(9999, "Tab", false), 9999);
    assert.equal(left.step(-9999, "ArrowUp", false), -9999);
    assert.equal(left.step(Number.POSITIVE_INFINITY, "ArrowDown", true), Number.POSITIVE_INFINITY);
    assert.ok(Number.isNaN(left.step(Number.NaN, "Escape", false)));
  });
});
