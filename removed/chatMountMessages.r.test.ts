// Extracted from ./chatMountMessages.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8G1: the runtime mirror of the compile-time tag guards. `chatMount.update`
// owns 39 HostMessage tags (4F moved attachment-refused out and removed
// paste-refused) and ignores the other 27; the fixture pins the full union. A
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

function duplicates(tags: readonly string[]): string[] {
  return tags.filter((tag, index) => tags.indexOf(tag) !== index);
}

describe("chat mount host-message tags", () => {
  it("lists every tag once (no duplicates inside either list)", () => {
    assert.deepEqual(duplicates(CHAT_MOUNT_TAGS), [], "owned duplicates");
    assert.deepEqual(duplicates(IGNORED_HOST_TAGS), [], "ignored duplicates");
  });

  it("partitions the tags: the two lists do not overlap", () => {
    const ignored = new Set<string>(IGNORED_HOST_TAGS);
    assert.deepEqual(CHAT_MOUNT_TAGS.filter((tag) => ignored.has(tag)), [], "owned/ignored overlap");
  });
});
