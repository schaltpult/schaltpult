// Extracted from ./readState.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import assert from "node:assert/strict";
import { createReadStates } from "../src/server/readState.js";

describe("48-03 read state — membership pruning and the per-root unseen cap", () => {

  it("defaults the cap to 10000 without dropping the earliest retained entry", () => {
    const states = createReadStates();
    for (let revision = 1; revision <= 10001; revision += 1) states.noteAppend("c", revision, `i${revision}`);
    assert.deepEqual(states.firstUnseen("c"), { itemId: "i1", revision: 1 });

    assert.deepEqual(states.ack("c", 10000), { changed: true, firstUnseen: undefined });
    assert.equal(states.unread("c"), true);
    assert.deepEqual(states.ack("c", 10001), { changed: true, firstUnseen: undefined });
    assert.equal(states.unread("c"), false);
  });
});
