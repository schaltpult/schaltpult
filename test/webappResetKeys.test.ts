// Reset-all browser keys: the fixed list (never localStorage.clear()), pinned to the
// owners' literals, and the clear function leaves unrelated keys alone.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COMPOSER_HEIGHT_KEY,
  LAST_CHAT_KEY,
  LAST_PROJECT_KEY,
  RESET_LOCAL_STORAGE_KEYS,
  RESET_SESSION_STORAGE_KEYS,
  clearResetBrowserKeys,
} from "../src/webapp/resetKeys.js";

function storage(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial));
  return { data, removeItem: (k: string) => { data.delete(k); } };
}

describe("web app reset keys", () => {
  it("lists exactly the keys of spec 10.2", () => {
    assert.deepEqual([...RESET_LOCAL_STORAGE_KEYS].sort(), [
      "schaltpult.chatSidebar", "schaltpult.composerHeight", "schaltpult.density", "schaltpult.displayModes",
      "schaltpult.folds", "schaltpult.leftPane", "schaltpult.notificationSound",
      "schaltpult.notifications",
      "schaltpult.otherSubagents",
      "schaltpult.theme", "schaltpult.theme.dark", "schaltpult.theme.light",
    ]);
    assert.deepEqual([...RESET_SESSION_STORAGE_KEYS].sort(), [
      "schaltpult.collapsedProjects", "schaltpult.files.treeHeight", "schaltpult.files.v1", "schaltpult.inputRound", "schaltpult.lastChat", "schaltpult.lastProject", "schaltpult.pendingActions",
      "schaltpult.resume", "schaltpult.shell.agentsHeight", "schaltpult.shell.drawer", "schaltpult.shell.railWidth",
      "schaltpult.switchTarget",
    ]);
  });

  it("the three privately owned keys match their owners' literals", () => {
    assert.ok(readFileSync("src/webapp/main.ts", "utf8").includes(`LAST_CHAT_KEY = "${LAST_CHAT_KEY}"`));
    assert.ok(readFileSync("src/webapp/main.ts", "utf8").includes(`LAST_PROJECT_KEY = "${LAST_PROJECT_KEY}"`));
    assert.ok(readFileSync("src/webapp/features/chatMountFeature.ts", "utf8").includes(`COMPOSER_HEIGHT_KEY = "${COMPOSER_HEIGHT_KEY}"`));
  });

  it("clears the listed keys and leaves unrelated keys on the origin", () => {
    const local = storage({ "schaltpult.theme": "x", "other.app": "keep", "schaltpult.unlisted": "keep" });
    const session = storage({ "schaltpult.lastChat": "c", "other.session": "keep" });
    clearResetBrowserKeys(local, session);
    assert.deepEqual([...local.data.keys()].sort(), ["other.app", "schaltpult.unlisted"]);
    assert.deepEqual([...session.data.keys()], ["other.session"]);
  });
});
