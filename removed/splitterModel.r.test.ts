// Extracted from ./splitterModel.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 6E: shared splitter geometry. The first half is a frozen characterisation of
// the pre-model wrappers (rail, Files, agents split) over a dense grid; the
// second half pins createSplitterModel directly. Behaviour-preserving refactor:
// the golden must stay untouched.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  clampAgentsHeight, clampRailWidth, clampRailWidthStatic, stepRail, stepSplit,
} from "../src/webapp/shellSplit.js";
import { clampFilesWidth, clampFilesWidthStatic, stepFiles } from "../src/webapp/filesState.js";

const GOLDEN_PATH = join(__dirname, "..", "..", "test", "fixtures", "splitterGolden.json");

/** Fixture number encoding: NaN/±Infinity are strings, null is the agents default. */
type RawNumber = number | "NaN" | "Infinity" | "-Infinity" | null;

function num(raw: RawNumber): number {
  if (typeof raw === "number") return raw;
  if (raw === "NaN") return Number.NaN;
  if (raw === "Infinity") return Number.POSITIVE_INFINITY;
  if (raw === "-Infinity") return Number.NEGATIVE_INFINITY;
  throw new Error(`unexpected encoded number: ${String(raw)}`);
}

function optionalNum(raw: RawNumber): number | null {
  return raw === null ? null : num(raw);
}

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

describe("6E splitter characterisation", () => {
  it("keeps the frozen rail static and viewport clamps", () => {
    assert.equal(golden.v, 1);
    golden.rail.static.prefs.forEach((pref, index) => {
      assert.equal(clampRailWidthStatic(num(pref)), num(golden.rail.static.expected[index]),
        `rail static pref=${String(pref)}`);
    });
    golden.rail.clamp.viewports.forEach((viewport, viewportIndex) => {
      golden.rail.clamp.prefs.forEach((pref, prefIndex) => {
        assert.equal(clampRailWidth(num(pref), num(viewport)),
          num(golden.rail.clamp.expected[viewportIndex][prefIndex]),
          `rail clamp viewport=${String(viewport)} pref=${String(pref)}`);
      });
    });
  });

  it("keeps the frozen Files static and viewport clamps", () => {
    golden.files.static.prefs.forEach((pref, index) => {
      assert.equal(clampFilesWidthStatic(num(pref)), num(golden.files.static.expected[index]),
        `files static pref=${String(pref)}`);
    });
    golden.files.clamp.viewports.forEach((viewport, viewportIndex) => {
      golden.files.clamp.rails.forEach((rail, railIndex) => {
        golden.files.clamp.prefs.forEach((pref, prefIndex) => {
          assert.equal(clampFilesWidth(num(pref), num(viewport), num(rail)),
            num(golden.files.clamp.expected[viewportIndex][railIndex][prefIndex]),
            `files clamp viewport=${String(viewport)} rail=${String(rail)} pref=${String(pref)}`);
        });
      });
    });
  });

  it("keeps the frozen rail and Files key steps", () => {
    const groups: [string, StepGroup, (current: number, key: string, shift: boolean) => number][] = [
      ["rail", golden.rail.step, stepRail],
      ["files", golden.files.step, stepFiles],
    ];
    for (const [label, group, step] of groups) {
      group.currents.forEach((current, currentIndex) => {
        group.keys.forEach((key, keyIndex) => {
          group.shifts.forEach((shift, shiftIndex) => {
            assert.equal(step(num(current), key, shift),
              num(group.expected[currentIndex][keyIndex][shiftIndex]),
              `${label} step current=${String(current)} key=${JSON.stringify(key)} shift=${shift}`);
          });
        });
      });
    }
  });

  it("keeps the frozen agents split clamp and step", () => {
    golden.agents.clamp.heights.forEach((height, heightIndex) => {
      golden.agents.clamp.prefs.forEach((pref, prefIndex) => {
        assert.equal(clampAgentsHeight(optionalNum(pref), num(height)),
          num(golden.agents.clamp.expected[heightIndex][prefIndex]),
          `agents clamp height=${String(height)} pref=${String(pref)}`);
      });
    });
    golden.agents.step.heights.forEach((height, heightIndex) => {
      golden.agents.step.currents.forEach((current, currentIndex) => {
        golden.agents.step.keys.forEach((key, keyIndex) => {
          golden.agents.step.shifts.forEach((shift, shiftIndex) => {
            assert.equal(stepSplit(num(current), key, shift, num(height)),
              num(golden.agents.step.expected[heightIndex][currentIndex][keyIndex][shiftIndex]),
              `agents step height=${String(height)} current=${String(current)} key=${JSON.stringify(key)} shift=${shift}`);
          });
        });
      });
    });
  });
});
