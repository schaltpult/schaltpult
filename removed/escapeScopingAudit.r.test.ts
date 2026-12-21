// Extracted from ./escapeScopingAudit.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.3-10 Task 1 (§14.4/AO-16): the keybinding half of the Escape scoping
// matrix. The renderer half (overview-local consumption + local-ui signal)
// shipped in 06.3-07; here the workbench-side contract is proven:
//   1. the global Escape Cancel-turn when-clause yields whenever ANY
//      belt-2 context key (popup / load overlay / overview-local UI) is set,
//      including with schaltpult.turnInProgress true;
//   2. the overview provider forwards overview/local-ui to the host's
//      context-key maintainer (extension.ts schaltpult.overviewLocalUi);
//   3. cancel-turn and cancel-load remain separate commands — Escape is
//      bound to exactly one, and the load path keeps its own intent.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Binding = { command: string; key: string; when?: string };

function escapeBindings(): Binding[] {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
  return pkg.contributes.keybindings.filter((b: Binding) => b.key.toLowerCase() === "escape");
}

describe("escape scoping audit (06.3-10 §14.4, AO-16)", () => {

  it("the when-clause includes all three belt-2 exclusions (popup, load overlay, overview-local UI)", () => {
    const when = escapeBindings()[0]!.when ?? "";
    assert.ok(when.includes("schaltpult.turnInProgress"), `must require turnInProgress: ${when}`);
    for (const key of ["!schaltpult.popupOpen", "!schaltpult.loadOverlay", "!schaltpult.overviewLocalUi"]) {
      assert.ok(when.includes(key), `when-clause must include ${key}: ${when}`);
    }
  });
});
