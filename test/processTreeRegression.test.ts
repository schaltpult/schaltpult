import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { windowsBridgePath } from "../src/processTree/windows.js";

describe("Windows bridge packaging", () => {
  it("resolves the source helper without depending on cwd", () => {
    const expected = readFileSync("src/processTree/windowsBridge.ps1", "utf8");
    const original = process.cwd();
    const temporary = mkdtempSync(resolve(tmpdir(), "acpgui-asset-"));
    try {
      process.chdir(temporary);
      assert.equal(readFileSync(windowsBridgePath(), "utf8"), expected);
    } finally {
      process.chdir(original);
      rmSync(temporary, { recursive: true });
    }
  });

});
