// 47-06 / 53-04: splitter and files-column geometry. Pure node — no VM needed.

import assert from "node:assert/strict";
import {
  RAIL_DEFAULT,
  RAIL_MAX,
  RAIL_MIN,
  REGION_MIN,
  clampAgentsHeight,
  clampRailWidth,
  decodeSizes,
  filesShellState,
  rightColumnOpensByDefault,
  stepRail,
  stepShellFiles,
  stepSplit,
} from "../src/webapp/shellSplit.js";
import { CHAT_MIN, SEPARATOR_SIZE } from "../src/webapp/splitMetrics.js";
import { FILES_DEFAULT_WIDTH, FILES_MAX_WIDTH, FILES_MIN_WIDTH } from "../src/files/contract.js";

describe("splitter geometry", () => {
  it("decodes defaults from invalid or absent preferences", () => {
    const base = { railHidden: false, railWidth: RAIL_DEFAULT, agentsHeight: null, filesWidth: FILES_DEFAULT_WIDTH, filesOpen: false };
    assert.deepEqual(decodeSizes(null, null), base);
    assert.deepEqual(decodeSizes("garbage", "x"), base);
    assert.deepEqual(decodeSizes("", ""), base);
    assert.deepEqual(decodeSizes("NaN", "Infinity"), base);
  });

  it("clamps a stored rail width into the hard 240–1600 range", () => {
    assert.equal(decodeSizes("9999", null).railWidth, RAIL_MAX);
    assert.equal(decodeSizes("-5", null).railWidth, RAIL_MIN);
    assert.equal(decodeSizes("311", null).railWidth, 311);
    assert.deepEqual(decodeSizes(null, "420"), {
      railHidden: false, railWidth: RAIL_DEFAULT, agentsHeight: 420,
      filesWidth: FILES_DEFAULT_WIDTH, filesOpen: false,
    });
    assert.equal(decodeSizes(null, "10").agentsHeight, REGION_MIN);
  });

  it("keeps the chat region at least 240px wide", () => {
    assert.equal(clampRailWidth(400, 1440), 400);
    assert.equal(clampRailWidth(470, 700), 700 - CHAT_MIN - SEPARATOR_SIZE);
    assert.equal(clampRailWidth(400, 320), RAIL_MIN);
    assert.equal(clampRailWidth(Number.NaN, 1440), RAIL_DEFAULT);
  });

  it("splits a short rail 50/50 so no region is clipped", () => {
    const short = REGION_MIN * 2 + SEPARATOR_SIZE - 1;
    assert.equal(clampAgentsHeight(400, short), Math.floor((short - SEPARATOR_SIZE) / 2));
    assert.equal(clampAgentsHeight(null, short), Math.floor((short - SEPARATOR_SIZE) / 2));
  });

  it("keeps 160px minimums when the rail has room", () => {
    assert.equal(clampAgentsHeight(null, 600), (600 - SEPARATOR_SIZE) / 2);
    assert.equal(clampAgentsHeight(10, 600), REGION_MIN);
    assert.equal(clampAgentsHeight(999, 600), 600 - REGION_MIN - SEPARATOR_SIZE);
    assert.equal(clampAgentsHeight(200, 600), 200);
  });

  it("steps the rail by 8px and 32px and resets to 300", () => {
    assert.equal(stepRail(300, "ArrowRight", false), 308);
    assert.equal(stepRail(300, "ArrowLeft", false), 292);
    assert.equal(stepRail(300, "ArrowRight", true), 332);
    assert.equal(stepRail(RAIL_MAX - 10, "ArrowRight", true), RAIL_MAX);
    assert.equal(stepRail(250, "ArrowLeft", true), RAIL_MIN);
    for (const key of ["Home", "End", "Enter", " "]) assert.equal(stepRail(420, key, false), RAIL_DEFAULT);
    assert.equal(stepRail(420, "Tab", false), 420);
  });

  it("steps the rail split and resets to 50/50", () => {
    assert.equal(stepSplit(300, "ArrowDown", false, 600), 308);
    assert.equal(stepSplit(300, "ArrowUp", false, 600), 292);
    assert.equal(stepSplit(300, "ArrowUp", true, 600), 268);
    assert.equal(stepSplit(150, "ArrowUp", false, 600), REGION_MIN);
    for (const key of ["Home", "End", "Enter", " "]) assert.equal(stepSplit(200, key, false, 600), (600 - SEPARATOR_SIZE) / 2);
    assert.equal(stepSplit(200, "Tab", false, 600), 200);
  });

  it("resets a short split to the 50/50 block size", () => {
    const short = 300;
    assert.equal(stepSplit(200, "Home", false, short), Math.floor((short - SEPARATOR_SIZE) / 2));
    assert.equal(stepSplit(200, "ArrowUp", false, short), Math.floor((short - SEPARATOR_SIZE) / 2));
  });
});

// ---------------------------------------------------------------------------
// 53-04: the Files column consumes filesState's pure geometry — one
// implementation of the clamp, the layout mode and the separator steps.
// ---------------------------------------------------------------------------

describe("files shell geometry", () => {
  it("derives the files column width and layout mode from the shared helpers", () => {
    assert.deepEqual(
      filesShellState({ filesWidth: FILES_DEFAULT_WIDTH, filesOpen: true }, 1440, 300),
      { mode: "column", width: 360 },
    );
    // 900 − 300 − 8 − 240 − 8 = 344: the column opens clamped, not at 360.
    assert.deepEqual(
      filesShellState({ filesWidth: FILES_DEFAULT_WIDTH, filesOpen: true }, 900, 300),
      { mode: "column", width: 344 },
    );
    // 700 − 300 − 8 − 240 − 8 = 144: four columns cannot fit.
    assert.deepEqual(
      filesShellState({ filesWidth: FILES_DEFAULT_WIDTH, filesOpen: true }, 700, 300),
      { mode: "takeover", width: FILES_MIN_WIDTH },
    );
    assert.deepEqual(
      filesShellState({ filesWidth: FILES_MAX_WIDTH, filesOpen: true }, 1440, 300),
      { mode: "column", width: 1440 - 300 - CHAT_MIN - 2 * SEPARATOR_SIZE },
    );
    assert.deepEqual(
      filesShellState({ filesWidth: FILES_MAX_WIDTH, filesOpen: false }, 1440, 300),
      { mode: "closed", width: 1440 - 300 - CHAT_MIN - 2 * SEPARATOR_SIZE },
    );
  });

  it("steps the files width by 8/32px and resets to 360", () => {
    assert.equal(stepShellFiles(360, "ArrowLeft", false), 368);
    assert.equal(stepShellFiles(360, "ArrowRight", false), 352);
    assert.equal(stepShellFiles(360, "ArrowLeft", true), 392);
    assert.equal(stepShellFiles(FILES_MAX_WIDTH - 10, "ArrowLeft", true), FILES_MAX_WIDTH);
    assert.equal(stepShellFiles(250, "ArrowRight", true), FILES_MIN_WIDTH);
    for (const key of ["Home", "End", "Enter", " "]) assert.equal(stepShellFiles(420, key, false), FILES_DEFAULT_WIDTH);
    assert.equal(stepShellFiles(420, "Tab", false), 420);
  });

  it("opens the right column by default only while the chat keeps 560px", () => {
    const defaults = { railHidden: false, railWidth: RAIL_DEFAULT, filesWidth: FILES_DEFAULT_WIDTH };
    assert.equal(rightColumnOpensByDefault(defaults, 1236), true);
    assert.equal(rightColumnOpensByDefault(defaults, 1235), false);
    // Narrower rail and column needs a narrower window for the same chat width.
    const narrow = { railHidden: false, railWidth: RAIL_MIN, filesWidth: FILES_MIN_WIDTH };
    assert.equal(rightColumnOpensByDefault(narrow, 1056), true);
    assert.equal(rightColumnOpensByDefault(narrow, 1055), false);
    assert.equal(rightColumnOpensByDefault(defaults, 600), false, "a narrow window stays a drawer");
    assert.equal(rightColumnOpensByDefault({ railHidden: false, railWidth: RAIL_MAX, filesWidth: FILES_MAX_WIDTH }, 1440), false);
    assert.equal(rightColumnOpensByDefault({ ...defaults, railHidden: true }, 1000), true, "a hidden left pane takes no room");
  });
});
