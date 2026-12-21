// 49-04 (D-13/D-14/D-16): receipts are a projection of the one acceptance
// store. Nothing here may carry text, descriptor names or agent-supplied error
// strings across the boundary — only identity, outcome and a host-owned reason.

import assert from "node:assert/strict";
import {
  createSubmissionAcceptance,
  type AcceptanceVerdict,
  type FailureKind,
  type SubmissionAcceptanceRecord,
  type SubmissionIdentity,
} from "../src/application/submissionAcceptance.js";
import {
  FAILURE_REASONS,
  projectReceipts,
  projectRejected,
  uncertainCount,
} from "../src/application/submissionReceipts.js";
import { noopLog } from "../src/util/log.js";

const IDENTITY: SubmissionIdentity = { runtimeId: "rt-1", projectId: "pj-1", chatId: "chat-1", tabId: "tab-1" };

function memoryStore() {
  return createSubmissionAcceptance({ busy: () => false, log: noopLog });
}

function acceptedRecord(verdict: AcceptanceVerdict): SubmissionAcceptanceRecord {
  assert.strictEqual(verdict.status, "accepted");
  return (verdict as Extract<AcceptanceVerdict, { status: "accepted" }>).record;
}

describe("projectReceipts (49-04)", () => {
  it("projects identity + outcome and never the text or a descriptor name", () => {
    const store = memoryStore();
    const record = acceptedRecord(store.accept({
      identity: IDENTITY,
      actionId: "a1",
      text: "hello",
      draftRevision: 1,
      attachments: [{ id: "f1", name: "x.png", kind: "image", size: 3 }],
    }));
    store.settle(record, "uncertain");

    const receipts = projectReceipts(store.byOwner(IDENTITY.tabId));
    assert.deepEqual(receipts, [{ actionId: "a1", chatId: "chat-1", outcome: "uncertain" }]);
    const serialized = JSON.stringify(receipts);
    assert.equal(serialized.includes("hello"), false, "no submission text");
    assert.equal(serialized.includes("x.png"), false, "no descriptor name");
  });

  it("takes the reason from the fixed host table keyed by failureKind", () => {
    assert.equal(Object.isFrozen(FAILURE_REASONS), true);
    const store = memoryStore();
    const kinds: FailureKind[] = ["agent-refused", "auth-required", "session-gone", "pre-delivery", "busy"];
    kinds.forEach((failureKind, index) => {
      const record = acceptedRecord(store.accept({
        identity: IDENTITY,
        actionId: `f${index}`,
        text: "hello",
        draftRevision: 1,
      }));
      store.settle(record, "failed", "AGENT-SAID do not leak me", failureKind);
    });

    const receipts = projectReceipts(store.byOwner(IDENTITY.tabId));
    assert.strictEqual(receipts.length, kinds.length);
    const serialized = JSON.stringify(receipts);
    assert.equal(serialized.includes("AGENT-SAID"), false, "agent error text never crosses");
    for (const [index, receipt] of receipts.entries()) {
      assert.equal(receipt.outcome, "failed");
      assert.equal(receipt.reason, FAILURE_REASONS[kinds[index]!]);
      assert.equal(receipt.reason!.endsWith("."), false, "no terminal punctuation");
    }
  });

  it("omits the reason when a failed record carries no failureKind", () => {
    const store = memoryStore();
    const record = acceptedRecord(store.accept({
      identity: IDENTITY,
      actionId: "plain",
      text: "hello",
      draftRevision: 1,
    }));
    store.settle(record, "failed", "opaque host text");
    const [receipt] = projectReceipts(store.byOwner(IDENTITY.tabId));
    assert.deepEqual(receipt, { actionId: "plain", chatId: "chat-1", outcome: "failed" });
  });
});

// 49-04 (D-15): rejected work is a projection of failed records, never a
// second store; ordinals are per chat and recompute without reordering.
function failedRecord(
  store: ReturnType<typeof createSubmissionAcceptance>,
  identity: SubmissionIdentity,
  actionId: string,
  text: string,
): SubmissionAcceptanceRecord {
  const record = acceptedRecord(store.accept({ identity, actionId, text, draftRevision: 1 }));
  store.settle(record, "failed", "boom", "busy");
  return record;
}

describe("projectRejected / uncertainCount (49-04)", () => {
  it("numbers failed records per chat in acceptance order, never deduping by text", () => {
    const store = memoryStore();
    const chatA = { ...IDENTITY, chatId: "chat-a" };
    const chatB = { ...IDENTITY, chatId: "chat-b" };
    failedRecord(store, chatA, "a1", "identical");
    failedRecord(store, chatA, "a2", "identical");
    failedRecord(store, chatB, "b1", "other");
    const sentInA = acceptedRecord(store.accept({ identity: chatA, actionId: "a3", text: "sent", draftRevision: 1 }));
    store.settle(sentInA, "sent");

    const rows = projectRejected(store.byOwner(IDENTITY.tabId));
    assert.deepEqual(rows, [
      { chatId: "chat-a", actionId: "a1", sequence: 1, count: 2 },
      { chatId: "chat-a", actionId: "a2", sequence: 2, count: 2 },
      { chatId: "chat-b", actionId: "b1", sequence: 1, count: 1 },
    ]);
    assert.equal(JSON.stringify(rows).includes("identical"), false, "no text crosses");
  });

  it("recomputes ordinals when a rejected row is removed", () => {
    const store = memoryStore();
    failedRecord(store, IDENTITY, "a1", "first");
    failedRecord(store, IDENTITY, "a2", "second");
    store.ack(IDENTITY, "a1");

    assert.deepEqual(projectRejected(store.byOwner(IDENTITY.tabId)), [
      { chatId: "chat-1", actionId: "a2", sequence: 1, count: 1 },
    ]);
  });

  it("counts only live uncertain records of the requested chat", () => {
    const store = memoryStore();
    const chatA = { ...IDENTITY, chatId: "chat-a" };
    const chatB = { ...IDENTITY, chatId: "chat-b" };
    const uncertainA1 = acceptedRecord(store.accept({ identity: chatA, actionId: "u1", text: "one", draftRevision: 1 }));
    store.settle(uncertainA1, "uncertain");
    const uncertainA2 = acceptedRecord(store.accept({ identity: chatA, actionId: "u2", text: "two", draftRevision: 1 }));
    store.settle(uncertainA2, "uncertain");
    const uncertainB = acceptedRecord(store.accept({ identity: chatB, actionId: "u3", text: "three", draftRevision: 1 }));
    store.settle(uncertainB, "uncertain");
    const sentA = acceptedRecord(store.accept({ identity: chatA, actionId: "s1", text: "four", draftRevision: 1 }));
    store.settle(sentA, "sent");

    const owned = store.byOwner(IDENTITY.tabId);
    assert.equal(uncertainCount(owned, "chat-a"), 2);
    assert.equal(uncertainCount(owned, "chat-b"), 1);
    assert.equal(uncertainCount(owned, "chat-c"), 0);

    store.ack(chatA, "u1");
    assert.equal(uncertainCount(store.byOwner(IDENTITY.tabId), "chat-a"), 1, "acknowledged work drops out");
  });
});
