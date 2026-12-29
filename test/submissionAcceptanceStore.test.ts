// 49-04 (D-12/D-14/D-17, D-15/D-16): the pure submission-acceptance store —
// descriptor capture, terminal uncertain, delivery order, ack tombstones and
// owner release. No ChatService.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createSubmissionAcceptance,
  type AcceptanceVerdict,
} from "../src/application/submissionAcceptance.js";
import { noopLog } from "../src/util/log.js";
import { IDENTITY, acceptedRecord, memoryStore } from "./support/submissionFixtures.js";

// 49-04 (D-12/D-14/D-17): the store itself, no ChatService. Descriptors are
// captured without bytes; uncertain is terminal; omitted attachments are [].
describe("submissionAcceptance store (49-04)", () => {
  it("captures attachment descriptors frozen and settles uncertain terminally", () => {
    const store = memoryStore();
    const record = acceptedRecord(store.accept({
      identity: IDENTITY,
      actionId: "a1",
      text: "hello",
      draftRevision: 1,
      attachments: [{ id: "f1", name: "x.png", kind: "image", size: 3 }],
    }));
    assert.deepEqual(record.attachments, [{ id: "f1", name: "x.png", kind: "image", size: 3 }]);
    assert.equal(record.outcome, "accepted");
    assert.equal(Object.isFrozen(record.attachments), true, "descriptor array is frozen");
    assert.equal(Object.isFrozen(record.attachments[0]), true, "each descriptor is frozen");

    const uncertain = store.settle(record, "uncertain");
    assert.equal(uncertain.outcome, "uncertain");
    assert.equal(store.settle(uncertain, "sent").outcome, "uncertain", "uncertain never transitions out");
  });

  it("resolves an in-flight replay before the busy gate", () => {
    let busy = false;
    const store = createSubmissionAcceptance({ busy: () => busy, log: noopLog });
    const request = { identity: IDENTITY, actionId: "a3", text: "hello", draftRevision: 1 };
    const first = acceptedRecord(store.accept(request));
    busy = true;
    const replay = store.accept(request);
    assert.strictEqual(replay.status, "replayed");
    assert.strictEqual((replay as Extract<AcceptanceVerdict, { status: "replayed" }>).record, first);
  });

  it("returns live records in acceptance order, not lexical action-id order", () => {
    const store = memoryStore();
    const originalNow = Date.now;
    Date.now = () => 1_000;
    try {
      store.accept({ identity: IDENTITY, actionId: "zzz", text: "first", draftRevision: 1 });
      store.accept({ identity: IDENTITY, actionId: "aaa", text: "second", draftRevision: 1 });
    } finally {
      Date.now = originalNow;
    }
    assert.deepEqual(store.byOwner("tab-1").map(record => record.actionId), ["zzz", "aaa"]);
  });

  it("refuses whitespace-only text and malformed descriptors recordless", () => {
    const store = memoryStore();
    const blank = store.accept({ identity: IDENTITY, actionId: "blank", text: "  \n\t ", draftRevision: 1 });
    assert.strictEqual(blank.status, "refused");
    assert.equal((blank as Extract<AcceptanceVerdict, { status: "refused" }>).reason, "empty-text");

    // 55-02: an attachments-only send is legal; whitespace-only text with no
    // attachment descriptor stays empty-text.
    const attachmentsOnly = store.accept({
      identity: IDENTITY,
      actionId: "attachments-only",
      text: "",
      draftRevision: 1,
      attachments: [{ id: "f", name: "notes.txt", kind: "file" }],
    });
    assert.strictEqual(attachmentsOnly.status, "accepted");
    assert.deepEqual(
      (attachmentsOnly as Extract<AcceptanceVerdict, { status: "accepted" }>).record.attachments,
      [{ id: "f", name: "notes.txt", kind: "file" }],
    );
    const whitespaceWithAttachment = store.accept({
      identity: IDENTITY,
      actionId: "whitespace-with-attachment",
      text: "  \n",
      draftRevision: 1,
      attachments: [{ id: "g", name: "notes.txt", kind: "file" }],
    });
    assert.strictEqual(whitespaceWithAttachment.status, "accepted");
    const whitespaceNoAttachment = store.accept({
      identity: IDENTITY,
      actionId: "whitespace-no-attachment",
      text: "  \n",
      draftRevision: 1,
    });
    assert.strictEqual(whitespaceNoAttachment.status, "refused");
    assert.equal((whitespaceNoAttachment as Extract<AcceptanceVerdict, { status: "refused" }>).reason, "empty-text");

    const malformed: unknown[] = [
      [{ id: "", name: "x", kind: "image" }],
      [{ id: "x".repeat(129), name: "x", kind: "image" }],
      [{ id: "f", name: "", kind: "image" }],
      [{ id: "f", name: "x".repeat(513), kind: "image" }],
      [{ id: "f", name: "x", kind: "" }],
      [{ id: "f", name: "x", kind: "image", size: -1 }],
      [{ id: "f", name: "x", kind: "image", size: 1.5 }],
      Array.from({ length: 33 }, (_, i) => ({ id: `f${i}`, name: `n${i}`, kind: "image" })),
    ];
    for (const attachments of malformed) {
      const refused = store.accept({
        identity: IDENTITY,
        actionId: "bad",
        text: "hello",
        draftRevision: 1,
        attachments: attachments as never,
      });
      assert.strictEqual(refused.status, "refused");
      assert.equal((refused as Extract<AcceptanceVerdict, { status: "refused" }>).reason, "malformed-attachments");
    }
    assert.equal(store.record(IDENTITY, "bad"), undefined, "refusals create no record");
    assert.equal(store.record(IDENTITY, "blank"), undefined);
  });
});

// 49-04 (D-15/D-16): ack replaces the live record with a digest tombstone that
// still blocks reacceptance; owner release tombstones settled work and defers
// in-flight work to its settle.
const sha256 = (value: string) => createHash("sha256").update(Buffer.from(value, "utf8")).digest("hex");

describe("submissionAcceptance ack and release (49-04)", () => {
  it("acknowledging a settled record leaves only a digest tombstone", () => {
    const store = memoryStore();
    const record = acceptedRecord(store.accept({
      identity: IDENTITY,
      actionId: "a1",
      text: "hello",
      draftRevision: 1,
      attachments: [{ id: "f1", name: "x.png", kind: "image", size: 3 }],
    }));
    store.settle(record, "sent");

    assert.deepEqual(store.ack(IDENTITY, "a1"), { kind: "acked" });
    assert.equal(store.record(IDENTITY, "a1"), undefined);
    const tombstone = store.tombstone(IDENTITY, "a1");
    assert.ok(tombstone);
    assert.equal(tombstone.outcome, "sent");
    assert.equal(tombstone.actionId, "a1");
    assert.equal(tombstone.digest, sha256("hello"));
    assert.equal("text" in tombstone, false, "no payload text");
    assert.equal("attachments" in tombstone, false, "no descriptors");

    const second = store.ack(IDENTITY, "a1");
    assert.deepEqual(second, { kind: "acked" }, "ack is idempotent");
    assert.equal(store.tombstone(IDENTITY, "a1")!.digest, sha256("hello"));
  });

  it("refuses to acknowledge an in-flight record and reports unknown ids", () => {
    const store = memoryStore();
    acceptedRecord(store.accept({ identity: IDENTITY, actionId: "live", text: "hello", draftRevision: 1 }));
    assert.deepEqual(store.ack(IDENTITY, "live"), { kind: "in-flight" });
    assert.ok(store.record(IDENTITY, "live"), "in-flight payload is retained");
    assert.deepEqual(store.ack(IDENTITY, "nope"), { kind: "unknown" });
    assert.equal(store.tombstone(IDENTITY, "nope"), undefined);
  });

  it("drops an accepted record without writing a tombstone (51 gap)", () => {
    const store = memoryStore();
    const record = acceptedRecord(store.accept({
      identity: IDENTITY,
      actionId: "dropped",
      text: "hello",
      draftRevision: 1,
    }));

    assert.equal(store.drop(record), true);
    assert.equal(store.record(IDENTITY, "dropped"), undefined, "the capture is released");
    assert.equal(store.tombstone(IDENTITY, "dropped"), undefined, "a drop is not a sent/failed claim");
    assert.deepEqual(store.ack(IDENTITY, "dropped"), { kind: "unknown" });
    assert.deepEqual(store.byOwner(IDENTITY.tabId), []);
    assert.equal(store.drop(record), false, "a repeated drop is inert");
  });

  it("rejects a tombstoned action payload and replays the tombstone for the same payload", () => {
    const store = memoryStore();
    const record = acceptedRecord(store.accept({
      identity: IDENTITY,
      actionId: "a1",
      text: "hello",
      draftRevision: 1,
      attachments: [{ id: "f1", name: "x.png", kind: "image", size: 3 }],
    }));
    store.settle(record, "sent");
    store.ack(IDENTITY, "a1");

    const replay = store.accept({
      identity: IDENTITY,
      actionId: "a1",
      text: "hello",
      draftRevision: 1,
      attachments: [{ id: "f1", name: "x.png", kind: "image", size: 3 }],
    });
    assert.strictEqual(replay.status, "replayed-tombstone");
    assert.equal((replay as Extract<AcceptanceVerdict, { status: "replayed-tombstone" }>).tombstone.digest, sha256("hello"));
    assert.equal(store.record(IDENTITY, "a1"), undefined, "no second record");

    const textClash = store.accept({ identity: IDENTITY, actionId: "a1", text: "different", draftRevision: 1 });
    assert.strictEqual(textClash.status, "refused");
    assert.equal((textClash as Extract<AcceptanceVerdict, { status: "refused" }>).reason, "action-conflict");

    const descriptorClash = store.accept({
      identity: IDENTITY,
      actionId: "a1",
      text: "hello",
      draftRevision: 1,
      attachments: [{ id: "f2", name: "y.png", kind: "image", size: 3 }],
    });
    assert.strictEqual(descriptorClash.status, "refused", "descriptor drift is a conflict too");
  });

  it("releases an owner: settled records tombstone at once, in-flight ones on settle", () => {
    const store = memoryStore();
    const owner = IDENTITY;
    const other = { ...IDENTITY, tabId: "tab-2" };
    const sent = acceptedRecord(store.accept({ identity: owner, actionId: "a", text: "one", draftRevision: 1 }));
    store.settle(sent, "sent");
    const failed = acceptedRecord(store.accept({ identity: owner, actionId: "b", text: "two!", draftRevision: 1 }));
    store.settle(failed, "failed", "boom", "busy");
    const inFlight = acceptedRecord(store.accept({ identity: owner, actionId: "c", text: "three", draftRevision: 1 }));
    const untouched = acceptedRecord(store.accept({ identity: other, actionId: "d", text: "four", draftRevision: 1 }));

    assert.equal(store.pendingTextChars("tab-1"), "one".length + "two!".length + "three".length);
    assert.equal(store.releaseOwner("tab-1"), 2);
    assert.equal(store.record(owner, "a"), undefined);
    assert.equal(store.record(owner, "b"), undefined);
    assert.equal(store.tombstone(owner, "a")!.outcome, "sent");
    assert.equal(store.tombstone(owner, "b")!.outcome, "failed");
    assert.strictEqual(store.record(owner, "c"), inFlight, "in-flight survives until it settles");

    store.settle(inFlight, "sent");
    assert.equal(store.record(owner, "c"), undefined, "tombstoned when it settled");
    assert.equal(store.tombstone(owner, "c")!.outcome, "sent");
    assert.equal(store.pendingTextChars("tab-1"), 0);

    assert.strictEqual(store.record(other, "d"), untouched, "another owner is untouched");
    assert.equal(store.tombstone(other, "d"), undefined);
    assert.equal(store.releaseOwner("tab-1"), 0, "nothing left to release");
  });
});
