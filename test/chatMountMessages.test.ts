// 8G1: the runtime mirror of the compile-time tag guards. `chatMount.update`
// owns 40 HostMessage tags (4F moved attachment-refused out and removed
// paste-refused) and ignores the other others; the fixture pins the full union. A
// tag moved between the lists, dropped or duplicated fails here even when
// someone edits the types without running tsc.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT_MOUNT_TAGS, IGNORED_HOST_TAGS } from "../src/webview/chatMount.js";

const ROOT = join(__dirname, "..", "..");
const fixture = JSON.parse(readFileSync(join(ROOT, "test", "fixtures", "frameRouting.json"), "utf8")) as {
  hostMessage: string[];
};

describe("chat mount host-message tags", () => {

  it("classifies every HostMessage tag: the union equals the frameRouting fixture", () => {
    const classified = [...CHAT_MOUNT_TAGS, ...IGNORED_HOST_TAGS].sort();
    assert.deepEqual(classified, [...fixture.hostMessage].sort());
  });
});
