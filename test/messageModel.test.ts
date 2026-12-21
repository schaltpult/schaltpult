import { strict as assert } from "node:assert";
import { SEVERITY_RANK, compareForLine } from "../src/messages/model.js";
import type { LineOrder, Severity } from "../src/messages/model.js";

function lineOrder(severity: Severity, createdAt: number): LineOrder {
  return { severity, createdAt };
}

describe("message model", () => {
  it("ranks error above warning above info above success", () => {
    assert.deepEqual(SEVERITY_RANK, { success: 0, info: 1, warning: 2, error: 3 });
  });

  it("orders higher severity before lower severity", () => {
    const ordered = [
      lineOrder("success", 400),
      lineOrder("info", 100),
      lineOrder("error", 50),
      lineOrder("warning", 300),
    ].sort(compareForLine);
    assert.deepEqual(ordered.map((entry) => entry.severity), ["error", "warning", "info", "success"]);
  });

  it("orders newer entries first within one severity", () => {
    const ordered = [
      lineOrder("warning", 100),
      lineOrder("warning", 300),
      lineOrder("warning", 200),
    ].sort(compareForLine);
    assert.deepEqual(ordered.map((entry) => entry.createdAt), [300, 200, 100]);
  });

  it("treats equal severity and creation time as a tie", () => {
    assert.equal(compareForLine(lineOrder("info", 5), lineOrder("info", 5)), 0);
  });
});
