// CROSS-02 / D-05: working-dir precedence with VS Code-native pickers only,
// and abort semantics when the user cancels.

import assert from "node:assert";
import { resolveWorkingDir, type WorkingDirUi } from "../src/util/workingDir.js";

type Folder = { uri: { fsPath: string } };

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

const dialogOpts = { canSelectFolders: true, canSelectFiles: false, canSelectMany: false };

describe("resolveWorkingDir", () => {
  it("explicit dir wins over everything", async () => {
    const ui = fakeUi();
    const res = await resolveWorkingDir(
      { explicit: "/explicit/dir", config: { defaultWorkingDirectory: "/default" }, workspaceFolders: [{ uri: { fsPath: "/ws" } }] },
      ui,
    );
    assert.deepStrictEqual(res, { dir: "/explicit/dir" });
    assert.strictEqual(ui.pickCalls, 0);
    assert.strictEqual(ui.dialogCalls.length, 0);
  });

  it("non-empty schaltpult.defaultWorkingDirectory beats workspace folders", async () => {
    const ui = fakeUi();
    const res = await resolveWorkingDir(
      { config: { defaultWorkingDirectory: "/default" }, workspaceFolders: [{ uri: { fsPath: "/ws" } }] },
      ui,
    );
    assert.deepStrictEqual(res, { dir: "/default" });
  });

  it("unset default + exactly one workspace folder → that folder's fsPath", async () => {
    const ui = fakeUi();
    const res = await resolveWorkingDir(
      { config: {}, workspaceFolders: [{ uri: { fsPath: "/sole-ws" } }] },
      ui,
    );
    assert.deepStrictEqual(res, { dir: "/sole-ws" });
  });

  it("multi-root → showWorkspaceFolderPick; pick → folder; cancel → aborted", async () => {
    const folders: Folder[] = [{ uri: { fsPath: "/a" } }, { uri: { fsPath: "/b" } }];
    const picked = fakeUi({ pick: async () => folders[1] });
    assert.deepStrictEqual(
      await resolveWorkingDir({ config: {}, workspaceFolders: folders }, picked),
      { dir: "/b" },
    );
    const cancelled = fakeUi();
    assert.deepStrictEqual(
      await resolveWorkingDir({ config: {}, workspaceFolders: folders }, cancelled),
      { aborted: true },
    );
    assert.strictEqual(cancelled.pickCalls, 1);
  });

  it("no workspace + no default → native showOpenDialog with folder-only options; cancel → aborted", async () => {
    const cancelled = fakeUi();
    assert.deepStrictEqual(await resolveWorkingDir({ config: {} }, cancelled), { aborted: true });
    assert.strictEqual(cancelled.dialogCalls.length, 1);
    // the dialog call itself was made with the folder-only option set
    const seen: unknown[] = [];
    const ui = fakeUi({
      dialog: async (opts: unknown) => {
        seen.push(opts);
        return [{ fsPath: "/picked-dir" }] as never;
      },
    });
    assert.deepStrictEqual(await resolveWorkingDir({ config: {} }, ui), { dir: "/picked-dir" });
    assert.deepStrictEqual(seen, [dialogOpts]);
  });
});
