// Deliberate leak fixture for the root-hook guard. Run as a subprocess by
// test/processGuard.test.ts with GUARD_CASE=throw|leak. Named without `.test`
// so the default spec glob never collects it.
import { writeFileSync } from "node:fs";
import { spawnAgent } from "../../src/connection/spawn.js";

const mode = process.env.GUARD_CASE;

function spawnLeakedChild(): void {
  const pidFile = process.env.GUARD_PID_FILE;
  if (pidFile === undefined) throw new Error("GUARD_PID_FILE is required");
  const spawned = spawnAgent(
    { command: process.execPath, args: ["-e", "process.stdin.resume()"] },
    process.cwd(),
    { baseEnv: process.env },
  );
  writeFileSync(pidFile, String(spawned.child.pid));
}

describe("leak guard case", () => {
  if (mode === "throw") {
    it("spawns a stdin-resuming child and throws after the spawn", () => {
      spawnLeakedChild();
      throw new Error("boom after spawn");
    });
  }
  if (mode === "leak") {
    it("spawns a stdin-resuming child and returns normally", () => {
      spawnLeakedChild();
    });
  }
});
