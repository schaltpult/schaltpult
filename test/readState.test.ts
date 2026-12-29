import assert from "node:assert/strict";
import { createReadStates } from "../src/server/readState.js";

describe("48-03 read state — monotonic ack watermark and first unseen append", () => {
  it("starts a fresh chat unread-free with ackedRevision -1", () => {
    const states = createReadStates();
    assert.equal(states.unread("c"), false);
    assert.equal(states.firstUnseen("c"), undefined);
    assert.equal(states.ackedRevision("c"), -1);
  });

  it("marks the first append unseen and keeps that marker for later appends", () => {
    const states = createReadStates();
    assert.deepEqual(states.noteAppend("c", 5, "i5"), {
      changed: true,
      firstUnseen: { itemId: "i5", revision: 5 },
    });
    assert.equal(states.unread("c"), true);
    // a later append is real content but the first-unseen identity does not move
    assert.deepEqual(states.noteAppend("c", 6, "i6"), {
      changed: false,
      firstUnseen: { itemId: "i5", revision: 5 },
    });
    assert.deepEqual(states.firstUnseen("c"), { itemId: "i5", revision: 5 });
    assert.equal(states.unread("c"), true);
  });

  it("advances the first unseen marker as acks reach unseen revisions", () => {
    const states = createReadStates();
    states.noteAppend("c", 5, "i5");
    states.noteAppend("c", 6, "i6");
    assert.deepEqual(states.ack("c", 5), { changed: true, firstUnseen: { itemId: "i6", revision: 6 } });
    assert.equal(states.unread("c"), true);
    assert.deepEqual(states.ack("c", 6), { changed: true, firstUnseen: undefined });
    assert.equal(states.unread("c"), false);
  });

  it("never lets a late ack clear newer unseen revisions", () => {
    const states = createReadStates();
    for (const revision of [5, 7, 9]) states.noteAppend("c", revision, `i${revision}`);

    // an ack below every unseen revision changes nothing
    assert.deepEqual(states.ack("c", 4), { changed: false, firstUnseen: { itemId: "i5", revision: 5 } });
    assert.equal(states.ackedRevision("c"), 4);
    assert.deepEqual(states.firstUnseen("c"), { itemId: "i5", revision: 5 });

    // the marker moves to the earliest revision above the ack, never to one at or before it
    assert.deepEqual(states.ack("c", 7), { changed: true, firstUnseen: { itemId: "i9", revision: 9 } });

    // a late ack behind the watermark changes nothing
    assert.deepEqual(states.ack("c", 6), { changed: false, firstUnseen: { itemId: "i9", revision: 9 } });
    assert.equal(states.ackedRevision("c"), 7);
    assert.equal(states.unread("c"), true);
  });

  it("ignores appends at or below the acknowledged revision", () => {
    const states = createReadStates();
    states.noteAppend("c", 5, "i5");
    states.ack("c", 5);
    assert.deepEqual(states.noteAppend("c", 5, "again"), { changed: false, firstUnseen: undefined });
    assert.deepEqual(states.noteAppend("c", 4, "stale"), { changed: false, firstUnseen: undefined });
    assert.equal(states.unread("c"), false);
    assert.equal(states.ackedRevision("c"), 5);
  });

  it("ignores ack revisions that are not non-negative integers", () => {
    const states = createReadStates();
    states.noteAppend("c", 5, "i5");
    const invalid = [-1, 2.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const revision of invalid) {
      assert.deepEqual(states.ack("c", revision), {
        changed: false,
        firstUnseen: { itemId: "i5", revision: 5 },
      });
      assert.equal(states.ackedRevision("c"), -1, `ack(${revision}) must not move the watermark`);
      assert.equal(states.unread("c"), true);
    }
  });

  it("keeps one chat's ack away from another chat's state", () => {
    const states = createReadStates();
    states.noteAppend("c1", 3, "a3");
    states.noteAppend("c2", 8, "b8");
    states.ack("c1", 3);
    assert.equal(states.unread("c1"), false);
    assert.equal(states.firstUnseen("c1"), undefined);
    assert.deepEqual(states.firstUnseen("c2"), { itemId: "b8", revision: 8 });
    assert.equal(states.ackedRevision("c2"), -1);
    assert.equal(states.unread("c2"), true);
  });
});

describe("48-03 read state — membership pruning and the per-root unseen cap", () => {
  it("forgets chats that are no longer live members", () => {
    const states = createReadStates();
    states.noteAppend("a", 4, "a4");
    states.noteAppend("b", 9, "b9");
    states.ack("a", 2);

    states.prune(["a"]);

    // the pruned chat reads exactly like a root the connection never saw
    assert.equal(states.unread("b"), false);
    assert.equal(states.firstUnseen("b"), undefined);
    assert.equal(states.ackedRevision("b"), -1);

    // the live chat keeps its watermark and marker
    assert.equal(states.ackedRevision("a"), 2);
    assert.deepEqual(states.firstUnseen("a"), { itemId: "a4", revision: 4 });
    assert.equal(states.unread("a"), true);
  });

  it("keeps the earliest retained unseen entry when appends exceed the cap", () => {
    const states = createReadStates({ maxUnseenPerChat: 3 });
    for (let revision = 1; revision <= 5; revision += 1) states.noteAppend("c", revision, `i${revision}`);
    assert.deepEqual(states.firstUnseen("c"), { itemId: "i1", revision: 1 });
    assert.equal(states.unread("c"), true);

    // overflow revisions are not retained individually, yet unread follows the latest one
    assert.deepEqual(states.ack("c", 3), { changed: true, firstUnseen: undefined });
    assert.equal(states.unread("c"), true);
    assert.deepEqual(states.ack("c", 5), { changed: true, firstUnseen: undefined });
    assert.equal(states.unread("c"), false);
  });
});

describe("a chat marked as unread", () => {
  it("stays unread through acknowledgements until it is opened", () => {
    const states = createReadStates();
    states.noteAppend("c", 1, "i1");
    states.ack("c", 1);
    states.markUnread("c");
    assert.equal(states.unread("c"), true);
    states.ack("c", 1);
    states.noteAppend("c", 2, "i2");
    states.ack("c", 2);
    assert.equal(states.unread("c"), true);
    states.opened("c");
    assert.equal(states.unread("c"), false);
  });

  it("is read with all the others, and unread again with the next item", () => {
    const states = createReadStates({ maxUnseenPerChat: 1 });
    states.noteAppend("seen", 1, "i1");
    states.noteAppend("seen", 2, "i2"); // beyond the cap
    states.markUnread("marked");
    states.ack("ahead", 9);
    assert.deepEqual(states.readAll(), ["seen"]);
    for (const chatId of ["seen", "marked", "ahead"]) assert.equal(states.unread(chatId), false);
    assert.equal(states.ackedRevision("ahead"), 9);
    assert.deepEqual(states.noteAppend("seen", 3, "i3"), { changed: true, firstUnseen: { itemId: "i3", revision: 3 } });
    assert.deepEqual(states.readAll(), ["seen"]);
    assert.deepEqual(states.readAll(), []);
  });
});
