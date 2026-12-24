import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import { windowsBridgePath } from "../src/processTree/windows.js";
import { readReadyTree } from "./support/processTreeFixture.js";


export function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0] !== "Z";
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH" || (error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function readyTree(agent: SpawnedAgent): Promise<{ pid: number; grandchild: number }> {
  return readReadyTree(agent);
}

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
