// Extracted from ./serverAgentsRowActions.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 57-08 (HIST-07): the copy and forget session-row actions over the real
// WebSocket channel. The page reports an observed clipboard outcome; the host
// echoes it as that row's status. Forget is local-only: it removes exactly one
// local metadata entry, stops no live work and never issues session/delete.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { BROWSER_AGENTS_ACTIONS } from "../src/server/agentsListing.js";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");

async function sourceFiles(dir: string, out: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await sourceFiles(path, out);
    else if (entry.name.endsWith(".ts")) out.push(path);
  }
}

describe("serverAgentsRowActions: copy and forget over the real channel (57-08)", function () {
  this.timeout(240_000);

  it("advertises exactly the nine documented browser actions", () => {
    // Kept in this real-channel file so the advertised surface and the commands
    // that serve it are verified together.
    assert.deepEqual(
      [...BROWSER_AGENTS_ACTIONS],
      ["toggle-expand", "refresh", "copy-session-id", "forget-session", "load-more", "open-session", "consent", "authenticate", "retry"],
    );
    for (const forbidden of ["choose-folder", "edit", "remove"]) {
      assert.equal((BROWSER_AGENTS_ACTIONS as readonly string[]).includes(forbidden), false);
    }
  });
});
