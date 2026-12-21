// Extracted from ./workingDir.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// CROSS-02 / D-05: working-dir precedence with VS Code-native pickers only,
// and abort semantics when the user cancels.

import assert from "node:assert";
import { resolveWorkingDir, type WorkingDirUi } from "../src/util/workingDir.js";

function fakeUi(
  overrides: { pick?: WorkingDirUi["showWorkspaceFolderPick"]; dialog?: WorkingDirUi["showOpenDialog"] } = {},
): WorkingDirUi & { pickCalls: number; dialogCalls: unknown[][] } {
  const inner = {
    pick: overrides.pick ?? (async () => undefined),
    dialog: overrides.dialog ?? (async () => undefined),
  };
  return {
    pickCalls: 0,
    dialogCalls: [] as unknown[][],
    async showWorkspaceFolderPick(...args: Parameters<WorkingDirUi["showWorkspaceFolderPick"]>) {
      this.pickCalls++;
      return inner.pick(...args);
    },
    async showOpenDialog(...args: Parameters<WorkingDirUi["showOpenDialog"]>) {
      this.dialogCalls.push(args);
      return inner.dialog(...args);
    },
  } satisfies WorkingDirUi & { pickCalls: number; dialogCalls: unknown[][] };
}

describe("resolveWorkingDir", () => {

  it("empty-string default is treated as unset", async () => {
    const ui = fakeUi();
    const res = await resolveWorkingDir(
      { config: { defaultWorkingDirectory: "" }, workspaceFolders: [{ uri: { fsPath: "/sole-ws" } }] },
      ui,
    );
    assert.deepStrictEqual(res, { dir: "/sole-ws" });
  });
});
