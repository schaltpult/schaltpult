// Bare-loop retirement host (FIX-14): after the owned root exits, the only
// referenced work left is production retirement itself. It prints a completion
// marker and then lets the event loop drain naturally — a completion that is
// never observed, or one kept alive only by an unref'd timer, exits silently.

import { join } from "node:path";
import { spawnAgent } from "../../src/connection/spawn.js";

const agent = spawnAgent(
  { command: process.execPath, args: [join(__dirname, "processTreeChild.js"), "cooperative-exited"] },
  process.cwd(),
  { baseEnv: process.env },
);

agent.exited.then(
  async () => {
    try {
      await agent.kill();
      process.stdout.write(JSON.stringify({ completed: true }) + "\n");
    } catch (error) {
      process.stdout.write(JSON.stringify({ completed: false, error: String(error) }) + "\n");
      process.exitCode = 1;
    }
  },
  (error) => {
    process.stdout.write(JSON.stringify({ completed: false, error: String(error) }) + "\n");
    process.exitCode = 1;
  },
);
