import assert from "node:assert/strict";
import { createFailedWorkStore } from "../src/application/failedWork.js";
import type { AttachmentDescriptor } from "../src/application/submissionAcceptance.js";
import { failedWorkStoreSeed } from "./support/failedWorkViewHarness.js";

const d1: AttachmentDescriptor = { id: "d1", name: "one.txt", kind: "text/plain", size: 3 };
const d2: AttachmentDescriptor = { id: "d2", name: "two.txt", kind: "text/plain", size: 4 };
const emptyDestination = { text: "", attachments: [] as readonly AttachmentDescriptor[], revision: 0 };

function capture(
  store: ReturnType<typeof createFailedWorkStore>,
  overrides: Partial<Parameters<ReturnType<typeof createFailedWorkStore>["add"]>[0]> = {},
) {
  return store.add(failedWorkStoreSeed(overrides));
}

function itemIdOf(added: ReturnType<ReturnType<typeof createFailedWorkStore>["add"]>): string {
  assert.equal(added.kind, "added");
  if (added.kind !== "added") throw new Error("expected added");
  return added.item.itemId;
}

describe("51 failed work store", () => {
  it("mints a wire item id distinct from the action id and projects no owner fields", () => {
    const store = createFailedWorkStore({ now: () => 1000 });
    const added = capture(store);
    assert.equal(added.kind, "added");
    if (added.kind !== "added") return;
    assert.match(added.item.itemId, /^failed-\d+$/);
    assert.notEqual(added.item.itemId, "a1");
    assert.equal(added.item.failedAt, 1000);

    const rows = store.rows("c");
    assert.deepEqual(rows, [{
      itemId: added.item.itemId,
      chatId: "c",
      sequence: 1,
      text: "hello",
      attachments: [],
      outcome: "failed",
      reason: "agent refused",
    }]);
    assert.deepEqual(
      Object.keys(rows[0]).sort(),
      ["attachments", "chatId", "itemId", "outcome", "reason", "sequence", "text"],
    );
  });

  it("commits the complete destination before releasing the source", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store));
    let rowsDuringCommit = -1;
    const outcome = store.recover({
      tabId: "t1",
      chatId: "c",
      itemId,
      recoveryId: "r1",
      destination: emptyDestination,
      commit: destination => {
        rowsDuringCommit = store.rows("c").length;
        assert.deepEqual(destination, { text: "hello", attachments: [] });
        return "receipt-1";
      },
    });
    assert.equal(rowsDuringCommit, 1);
    assert.equal(outcome.kind, "recovered");
    if (outcome.kind !== "recovered") return;
    assert.equal(outcome.recoveryId, "r1");
    assert.equal(outcome.itemId, itemId);
    assert.equal(outcome.chatId, "c");
    assert.equal(outcome.resolution, "direct");
    assert.equal(outcome.receipt, "receipt-1");
    assert.deepEqual(store.rows("c"), []);
  });

  it("returns the memoized outcome for a repeated recovery id without committing again", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store));
    let commits = 0;
    const request = {
      tabId: "t1",
      chatId: "c",
      itemId,
      recoveryId: "r1",
      destination: emptyDestination,
      commit: () => { commits++; },
    };
    const first = store.recover(request);
    const second = store.recover(request);
    assert.equal(first.kind, "recovered");
    assert.deepEqual(second, first);
    assert.equal(commits, 1);
  });
});

describe("51 failed work store — conflict and interruption", () => {
  it("refuses a whitespace-only destination without a resolution and keeps the item", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store));
    let commits = 0;
    const outcome = store.recover({
      tabId: "t1",
      chatId: "c",
      itemId,
      recoveryId: "r1",
      destination: { text: " ", attachments: [], revision: 3 },
      commit: () => { commits++; },
    });
    assert.deepEqual(outcome, { kind: "conflict", recoveryId: "r1", itemId, destinationRevision: 3 });
    assert.equal(commits, 0);
    assert.equal(store.rows("c").length, 1);
  });

  it("refuses a destination that holds only attachments without a resolution", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store));
    const outcome = store.recover({
      tabId: "t1",
      chatId: "c",
      itemId,
      recoveryId: "r1",
      destination: { text: "", attachments: [d1], revision: 0 },
      commit: () => assert.fail("must not commit"),
    });
    assert.equal(outcome.kind, "conflict");
    assert.equal(store.rows("c").length, 1);
  });

  it("replaces a destination at the inspected revision with exactly the failed payload", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store, { text: "theirs", attachments: [d1, d2] }));
    let committed: { text: string; attachments: readonly AttachmentDescriptor[] } | undefined;
    const outcome = store.recover({
      tabId: "t1",
      chatId: "c",
      itemId,
      recoveryId: "r1",
      destination: { text: "mine", attachments: [d1], revision: 3 },
      resolution: "replace",
      expectedRevision: 3,
      commit: destination => { committed = destination; },
    });
    assert.equal(outcome.kind, "recovered");
    assert.deepEqual(committed, { text: "theirs", attachments: [d1, d2] });
    assert.deepEqual(store.rows("c"), []);
  });

  it("appends with exactly one newline and merges descriptors without duplicates", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store, { text: "theirs", attachments: [d1, d2] }));
    let committed: { text: string; attachments: readonly AttachmentDescriptor[] } | undefined;
    const outcome = store.recover({
      tabId: "t1",
      chatId: "c",
      itemId,
      recoveryId: "r1",
      destination: { text: "mine", attachments: [d1], revision: 3 },
      resolution: "append",
      expectedRevision: 3,
      commit: destination => { committed = destination; },
    });
    assert.equal(outcome.kind, "recovered");
    assert.equal(committed?.text, "mine\ntheirs");
    assert.deepEqual(committed?.attachments.map(descriptor => descriptor.id), ["d1", "d2"]);
  });

  it("rejects a stale expected revision and commits nothing", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store));
    let commits = 0;
    const outcome = store.recover({
      tabId: "t1",
      chatId: "c",
      itemId,
      recoveryId: "r1",
      destination: { text: "mine", attachments: [], revision: 3 },
      resolution: "replace",
      expectedRevision: 2,
      commit: () => { commits++; },
    });
    assert.equal(outcome.kind, "conflict");
    assert.equal(commits, 0);
    assert.equal(store.rows("c").length, 1);
  });

  it("keeps the source and memoizes nothing when the commit throws", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store));
    const failed = store.recover({
      tabId: "t1",
      chatId: "c",
      itemId,
      recoveryId: "r1",
      destination: emptyDestination,
      commit: () => { throw new Error("disk"); },
    });
    assert.deepEqual(failed, { kind: "failed", recoveryId: "r1", itemId, reason: "disk" });
    assert.equal(store.rows("c").length, 1);
    assert.deepEqual(store.outcomeOf("t1", "r1"), { kind: "unknown", recoveryId: "r1" });

    const retried = store.recover({
      tabId: "t1",
      chatId: "c",
      itemId,
      recoveryId: "r1",
      destination: emptyDestination,
      commit: () => {},
    });
    assert.equal(retried.kind, "recovered");
  });

  it("recovers directly into an empty destination even with a resolution", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store));
    const outcome = store.recover({
      tabId: "t1",
      chatId: "c",
      itemId,
      recoveryId: "r1",
      destination: emptyDestination,
      resolution: "append",
      expectedRevision: 99,
      commit: () => {},
    });
    assert.equal(outcome.kind, "recovered");
    if (outcome.kind === "recovered") assert.equal(outcome.resolution, "direct");
  });
});

describe("51 failed work store — races, scope and lifetime", () => {
  it("lets exactly one tab win a recovery race; the loser gets unknown", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store));
    let commits = 0;
    const base = { chatId: "c", itemId, destination: emptyDestination };
    const first = store.recover({ ...base, tabId: "tA", recoveryId: "r-a", commit: () => { commits++; } });
    const second = store.recover({ ...base, tabId: "tB", recoveryId: "r-b", commit: () => { commits++; } });
    assert.equal(first.kind, "recovered");
    assert.deepEqual(second, { kind: "unknown", recoveryId: "r-b" });
    assert.equal(commits, 1);
  });

  it("keeps discard and recover a single winner in either order", () => {
    const store = createFailedWorkStore();
    const firstId = itemIdOf(capture(store));
    assert.equal(store.discard({ tabId: "t", chatId: "c", itemId: firstId, recoveryId: "r-d" }).kind, "discarded");
    assert.deepEqual(
      store.recover({ tabId: "t", chatId: "c", itemId: firstId, recoveryId: "r-x", destination: emptyDestination, commit: () => {} }),
      { kind: "unknown", recoveryId: "r-x" },
    );

    const secondId = itemIdOf(capture(store, { actionId: "a2" }));
    assert.equal(
      store.recover({ tabId: "t", chatId: "c", itemId: secondId, recoveryId: "r-r", destination: emptyDestination, commit: () => {} }).kind,
      "recovered",
    );
    assert.equal(store.discard({ tabId: "t", chatId: "c", itemId: secondId, recoveryId: "r-d2" }).kind, "unknown");
  });

  it("never exposes another tab's recovery memo", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store));
    store.recover({ tabId: "tA", chatId: "c", itemId, recoveryId: "r-a", destination: emptyDestination, commit: () => {} });
    assert.deepEqual(store.outcomeOf("tB", "r-a"), { kind: "unknown", recoveryId: "r-a" });
    const foreign = store.recover({ tabId: "tB", chatId: "c", itemId, recoveryId: "r-a", destination: emptyDestination, commit: () => assert.fail("must not commit") });
    assert.equal(foreign.kind, "unknown");
  });

  it("refuses to address an item through a different chat", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store));
    const outcome = store.recover({ tabId: "t", chatId: "other", itemId, recoveryId: "r", destination: emptyDestination, commit: () => assert.fail("must not commit") });
    assert.deepEqual(outcome, { kind: "unknown", recoveryId: "r" });
    assert.equal(store.discard({ tabId: "t", chatId: "other", itemId, recoveryId: "r2" }).kind, "unknown");
  });

  it("is idempotent per action id and refuses only the empty-empty capture", () => {
    const store = createFailedWorkStore();
    const first = itemIdOf(capture(store));
    const again = capture(store, { text: "different payload" });
    assert.equal(again.kind, "added");
    if (again.kind === "added") assert.equal(again.item.itemId, first);
    const rows = store.rows("c");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].text, "hello");

    const attachmentsOnly = capture(store, { actionId: "a2", text: "", attachments: [d1] });
    assert.equal(attachmentsOnly.kind, "added");
    assert.equal(store.rows("c")[1].text, "");
    assert.deepEqual(store.rows("c")[1].attachments, [d1]);

    assert.deepEqual(
      capture(store, { actionId: "a3", text: "", attachments: [] }),
      { kind: "refused", reason: "empty" },
    );
    assert.equal(store.rows("c").length, 2);
  });

  it("round-trips CRLF, NUL, astral and combining text byte-identically", () => {
    const store = createFailedWorkStore();
    const text = "a\r\nb\u0000c😀e\u0301";
    const itemId = itemIdOf(capture(store, { text }));
    assert.equal(store.rows("c")[0].text, text);
    let committed: string | undefined;
    store.recover({ tabId: "t", chatId: "c", itemId, recoveryId: "r", destination: emptyDestination, commit: destination => { committed = destination.text; } });
    assert.equal(committed, text);
    assert.deepEqual([...(committed ?? "")].map(ch => ch.codePointAt(0)), [...text].map(ch => ch.codePointAt(0)));
  });

  it("lists identical texts as distinct rows in acceptance order", () => {
    const store = createFailedWorkStore();
    const firstId = itemIdOf(capture(store, { actionId: "a1", text: "same" }));
    const secondId = itemIdOf(capture(store, { actionId: "a2", text: "same" }));
    const rows = store.rows("c");
    assert.notEqual(firstId, secondId);
    assert.deepEqual(rows.map(row => row.sequence), [1, 2]);
    assert.deepEqual(rows.map(row => row.itemId), [firstId, secondId]);
    assert.deepEqual(rows.map(row => row.text), ["same", "same"]);
  });

  it("forgets only a tab's memo and releases everything only on dispose", () => {
    const store = createFailedWorkStore();
    const itemId = itemIdOf(capture(store, { chatId: "c1" }));
    itemIdOf(capture(store, { chatId: "c2", actionId: "a2" }));
    store.recover({ tabId: "tA", chatId: "c1", itemId, recoveryId: "r-a", destination: emptyDestination, commit: () => {} });
    const second = store.rows("c2")[0].itemId;
    store.recover({ tabId: "tB", chatId: "c2", itemId: second, recoveryId: "r-b", destination: emptyDestination, commit: () => {} });

    assert.equal(store.size(), 0);
    assert.equal(store.outcomeOf("tA", "r-a").kind, "recovered");
    store.forgetTab("tA");
    assert.equal(store.outcomeOf("tA", "r-a").kind, "unknown");
    assert.equal(store.outcomeOf("tB", "r-b").kind, "recovered");

    itemIdOf(capture(store, { chatId: "c1", actionId: "a3" }));
    itemIdOf(capture(store, { chatId: "c2", actionId: "a4" }));
    assert.equal(store.size(), 2);
    store.dispose();
    assert.deepEqual(store.rows("c1"), []);
    assert.deepEqual(store.rows("c2"), []);
    assert.equal(store.size(), 0);
  });
});

describe("51 failed work store — intent-scoped memo", () => {
  it("recover refuses a recovery id remembered by discard and keeps the row", () => {
    const store = createFailedWorkStore();
    const discardedId = itemIdOf(capture(store, { actionId: "a1" }));
    assert.equal(store.discard({ tabId: "t", chatId: "c", itemId: discardedId, recoveryId: "r-shared" }).kind, "discarded");
    const keptId = itemIdOf(capture(store, { actionId: "a2" }));
    let commits = 0;
    const outcome = store.recover({
      tabId: "t",
      chatId: "c",
      itemId: keptId,
      recoveryId: "r-shared",
      destination: emptyDestination,
      commit: () => { commits++; },
    });
    assert.deepEqual(outcome, { kind: "unknown", recoveryId: "r-shared" });
    assert.equal(commits, 0);
    assert.equal(store.rows("c").length, 1);
  });

  it("discard refuses a recovery id remembered by recover and keeps another row", () => {
    const store = createFailedWorkStore();
    const recoveredId = itemIdOf(capture(store, { actionId: "a1" }));
    assert.equal(
      store.recover({ tabId: "t", chatId: "c", itemId: recoveredId, recoveryId: "r-shared", destination: emptyDestination, commit: () => {} }).kind,
      "recovered",
    );
    const keptId = itemIdOf(capture(store, { actionId: "a2" }));
    assert.deepEqual(
      store.discard({ tabId: "t", chatId: "c", itemId: keptId, recoveryId: "r-shared" }),
      { kind: "unknown", recoveryId: "r-shared" },
    );
    assert.equal(store.rows("c").length, 1);
  });

  it("retry refuses a recovery id remembered by recover and names the refused row", () => {
    const store = createFailedWorkStore();
    const recoveredId = itemIdOf(capture(store, { actionId: "a1" }));
    assert.equal(
      store.recover({ tabId: "t", chatId: "c", itemId: recoveredId, recoveryId: "r-shared", destination: emptyDestination, commit: () => {} }).kind,
      "recovered",
    );
    const keptId = itemIdOf(capture(store, { actionId: "a2" }));
    assert.deepEqual(
      store.retry({ tabId: "t", chatId: "c", itemId: keptId, recoveryId: "r-shared" }),
      { kind: "unknown", recoveryId: "r-shared", itemId: keptId },
    );
    assert.equal(store.rows("c").length, 1);
  });

  it("replays same-intent discard and retry outcomes and forgetTab clears every intent", () => {
    const store = createFailedWorkStore();
    const discardId = itemIdOf(capture(store, { actionId: "a1" }));
    const discarded = store.discard({ tabId: "t", chatId: "c", itemId: discardId, recoveryId: "r-d" });
    assert.deepEqual(store.discard({ tabId: "t", chatId: "c", itemId: discardId, recoveryId: "r-d" }), discarded);
    const retryId = itemIdOf(capture(store, { actionId: "a2" }));
    const retried = store.retry({ tabId: "t", chatId: "c", itemId: retryId, recoveryId: "r-r" });
    assert.deepEqual(store.retry({ tabId: "t", chatId: "c", itemId: retryId, recoveryId: "r-r" }), retried);
    assert.equal(store.outcomeOf("t", "r-d").kind, "discarded");
    assert.equal(store.outcomeOf("t", "r-r").kind, "retried");
    store.forgetTab("t");
    assert.deepEqual(store.outcomeOf("t", "r-d"), { kind: "unknown", recoveryId: "r-d" });
    assert.deepEqual(store.outcomeOf("t", "r-r"), { kind: "unknown", recoveryId: "r-r" });
  });
});
