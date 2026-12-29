// Shared fixtures for the submission-acceptance store and receipt projections.
import assert from "node:assert/strict";
import {
  createSubmissionAcceptance,
  type AcceptanceVerdict,
  type SubmissionAcceptanceRecord,
  type SubmissionIdentity,
} from "../../src/application/submissionAcceptance.js";
import { noopLog } from "../../src/util/log.js";

export const IDENTITY: SubmissionIdentity = { runtimeId: "rt-1", projectId: "pj-1", chatId: "chat-1", tabId: "tab-1" };

export function memoryStore() {
  return createSubmissionAcceptance({ busy: () => false, log: noopLog });
}

export function acceptedRecord(verdict: AcceptanceVerdict): SubmissionAcceptanceRecord {
  assert.strictEqual(verdict.status, "accepted");
  if (verdict.status !== "accepted") throw new Error("expected an accepted verdict");
  return verdict.record;
}

export function failedRecord(
  store: ReturnType<typeof createSubmissionAcceptance>,
  identity: SubmissionIdentity,
  actionId: string,
  text: string,
): SubmissionAcceptanceRecord {
  const record = acceptedRecord(store.accept({ identity, actionId, text, draftRevision: 1 }));
  store.settle(record, "failed", "boom", "busy");
  return record;
}
