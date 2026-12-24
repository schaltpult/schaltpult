// 8F1 (R-3): the two pure leaf projections extracted from main.ts. No DOM,
// no transport: both are data in, value out.

import assert from "node:assert/strict";
import { projectDisplayName } from "../src/webapp/projectName.js";

describe("webapp split leaf helpers", () => {
  it("projectDisplayName prefers the saved name and falls back to the folder basename", () => {
    assert.equal(projectDisplayName([{ id: "p1", displayName: "Saved" }], "p1", "/tmp/other"), "Saved");
    assert.equal(projectDisplayName([], "p1", "/a/b/c"), "c");
    assert.equal(projectDisplayName([], "p1", "C:\\x\\y"), "y");
    assert.equal(projectDisplayName([], "p1", undefined), "");
  });
});
