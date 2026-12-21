// Extracted from ./sameLaunchIdentity.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 5B (D-6): the consent/accept re-check compares launch identity through the
// consent store's own structured identity. The table below also runs the old
// hand-written comparison (command !==, args length, args element-wise) as an
// oracle so the replacement is shown to agree on every combination.

import assert from "node:assert/strict";
import { sameLaunchIdentity } from "../src/discovery/consent.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";

type Launch = Pick<AgentDefinition, "command" | "args">;

/** The comparison channel.ts used before 5B (pending args are always an array). */
function oldComparison(pending: { command: string; args: string[] }, current: Launch): boolean {
  const currentArgs = [...(current.args ?? [])];
  return !(current.command !== pending.command
    || currentArgs.length !== pending.args.length
    || currentArgs.some((a, i) => a !== pending.args[i]));
}

describe("sameLaunchIdentity (5B)", () => {

  it("agrees with the previous hand comparison on a command x args matrix", () => {
    const commands = ["nobs", "nobs2", "", "a:b", "a"];
    const argLists: string[][] = [[], ["--acp"], ["--acp", "-v"], ["a:b"], ["", ""], ["[]"], ["a", "b"], ["a b"]];
    let compared = 0;
    for (const pc of commands) for (const pa of argLists) for (const cc of commands) for (const ca of argLists) {
      const expected = oldComparison({ command: pc, args: pa }, { command: cc, args: ca });
      const actual = sameLaunchIdentity("nobs", { command: pc, args: pa }, { command: cc, args: ca });
      assert.equal(actual, expected, JSON.stringify({ pc, pa, cc, ca }));
      compared += 1;
    }
    assert.equal(compared, commands.length ** 2 * argLists.length ** 2);
  });
});
