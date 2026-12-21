// Extracted from ./submissionAcceptance.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 40-11-02: acceptance edge coverage at the ChatService seam (40-11). Same
// in-memory SDK pairs as chatCreatingSession.test.ts — no real children, so
// nothing can hold mocha open. Every case asserts the immutable-capture
// contract: refusals produce no records/effects, replays never re-prompt,
// identical texts stay distinct, precision boundaries refuse.

import assert from "node:assert/strict";
import {
  createSubmissionAcceptance,
  type AcceptanceVerdict,
  type SubmissionAcceptanceRecord,
  type SubmissionIdentity,
} from "../src/application/submissionAcceptance.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";

const SESSION_CAPS = { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } };

const identity = (chatId: string) => ({ runtimeId: "rt-1", projectId: "pj-1", tabId: "tab-1", chatId });

// 49-04 (D-12/D-14/D-17): the store itself, no ChatService. Descriptors are
// captured without bytes; uncertain is terminal; omitted attachments are [].
const STORE_IDENTITY: SubmissionIdentity = {
  runtimeId: "rt-1",
  projectId: "pj-1",
  chatId: "chat-1",
  tabId: "tab-1",
};

function memoryStore() {
  return createSubmissionAcceptance({ busy: () => false, log: () => {} });
}

function acceptedRecord(verdict: AcceptanceVerdict): SubmissionAcceptanceRecord {
  assert.strictEqual(verdict.status, "accepted");
  return (verdict as Extract<AcceptanceVerdict, { status: "accepted" }>).record;
}

describe("submissionAcceptance store (49-04)", () => {

  it("records an omitted attachment list as an empty frozen array", () => {
    const store = memoryStore();
    const record = acceptedRecord(store.accept({
      identity: STORE_IDENTITY,
      actionId: "a2",
      text: "hello",
      draftRevision: 1,
    }));
    assert.deepEqual(record.attachments, []);
    assert.equal(Object.isFrozen(record.attachments), true);
  });
});

describe("submissionAcceptance ack and release (49-04)", () => {

  it("replays the same in-flight record for a repeated id (race 5)", () => {
    const store = memoryStore();
    const first = acceptedRecord(store.accept({ identity: STORE_IDENTITY, actionId: "r", text: "hello", draftRevision: 1 }));
    const again = store.accept({ identity: STORE_IDENTITY, actionId: "r", text: "hello", draftRevision: 1 });
    assert.strictEqual(again.status, "replayed");
    assert.strictEqual((again as Extract<AcceptanceVerdict, { status: "replayed" }>).record, first);
  });
});
