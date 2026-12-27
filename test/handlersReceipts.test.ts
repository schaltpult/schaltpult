// 8E3 (R-1): fake-ctx unit tests for the receipt handler module. The refusal
// arms that the public channel cannot reach deterministically (owner-tab
// mismatches, a settle race, a newer draft) are exercised here; the success
// paths use the runtime's acceptance store through the fake project.

import { writable } from "./support/writable.js";
import assert from "node:assert/strict";
import type {
  SubmissionAcceptanceRecord,
  SubmissionIdentity,
  SubmissionTombstone,
} from "../src/application/submissionAcceptance.js";
import type { RetainedDraft } from "../src/application/stoppedWork.js";
import { createViewContext, type ChatViewContext } from "../src/application/viewContext.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import { createReceiptsHandlers, type ReceiptsHandlersCtx } from "../src/server/handlers/receipts.js";
import { createFakeProject } from "./support/fakeRootChannel.js";

type ReceiptAuthorized = Extract<AuthorizedCommand, { command: "receipt/read" | "receipt/ack" | "receipt/restore" }>;
type ReceiptTarget = ReceiptAuthorized["target"];

const IDENTITY: SubmissionIdentity = { runtimeId: "runtime-1", projectId: "p1", chatId: "chat-1", tabId: "tab-1" };

function record(overrides: Partial<SubmissionAcceptanceRecord> = {}): SubmissionAcceptanceRecord {
  return {
    identity: IDENTITY,
    actionId: "action-1",
    draftRevision: 1,
    text: "hello",
    acceptedAt: 1,
    attachments: [],
    mode: "queue",
    outcome: "failed",
    ...overrides,
  };
}

function tombstone(overrides: Partial<SubmissionTombstone> = {}): SubmissionTombstone {
  return {
    identity: IDENTITY,
    actionId: "action-1",
    outcome: "failed",
    digest: "d",
    attachmentsDigest: "a",
    ...overrides,
  };
}

type Harness = {
  frames: Array<{ t?: string; [key: string]: unknown }>;
  acks: string[];
  viewContext: ChatViewContext;
  setFocus(next: string): void;
  setDraft(next: RetainedDraft): void;
  ctx: ReceiptsHandlersCtx;
};

function harness(options: {
  record?: SubmissionAcceptanceRecord;
  tombstone?: SubmissionTombstone;
  focus?: string;
  draft?: RetainedDraft;
  center?: ReceiptsHandlersCtx["centerOf"] extends (id: string) => infer C ? C : never;
} = {}): Harness {
  const acks: string[] = [];
  const project = createFakeProject("p1", [{ chatId: "chat-1" }], {
    acceptance: {
      record: () => options.record,
      tombstone: () => options.tombstone,
      ack: (_identity, actionId) => { acks.push(actionId); },
    },
  });
  const frames: Harness["frames"] = [];
  const viewContext = createViewContext();
  const state: ReceiptsHandlersCtx["state"] = { focusedChatId: options.focus ?? "chat-1", viewContext };
  let draft = options.draft ?? { kind: "absent", revision: 0 };
  const ctx = {
    post: message => { frames.push(message); },
    authorizedRuntime: () => project.runtime,
    submissionIdentity: (_runtime, chatId) => ({ ...IDENTITY, chatId }),
    receiptOf: candidate => ({
      actionId: candidate.actionId,
      chatId: candidate.identity.chatId,
      outcome: candidate.outcome,
    }),
    state,
    draftOfChat: () => draft,
    centerOf: () => options.center,
    tabId: IDENTITY.tabId,
  } satisfies ReceiptsHandlersCtx;
  return {
    frames,
    acks,
    viewContext,
    setFocus: next => { writable(state).focusedChatId = next; },
    setDraft: next => { draft = next; },
    ctx,
  };
}

function target(chatId = "chat-1", actionId = "action-1"): ReceiptTarget {
  return { kind: "receipt", projectId: "p1", chatId, actionId };
}

function readCommand(receiptTarget = target()): ReceiptAuthorized {
  return { command: "receipt/read", target: receiptTarget };
}

function ackCommand(receiptTarget = target()): ReceiptAuthorized {
  return { command: "receipt/ack", target: receiptTarget };
}

function restoreCommand(receiptTarget = target()): ReceiptAuthorized {
  return { command: "receipt/restore", target: receiptTarget };
}

describe("receipts handlers (8E3)", () => {
  it("receipt/read answers the owner's live record", () => {
    const h = harness({ record: record() });
    createReceiptsHandlers(h.ctx).handle(readCommand());
    assert.deepEqual(h.frames, [{ actionId: "action-1", chatId: "chat-1", outcome: "failed", t: "receipt" }]);
  });

  it("receipt/read answers a transferred tombstone as a failed-work row", () => {
    const h = harness({ tombstone: tombstone({ transferred: true }) });
    createReceiptsHandlers(h.ctx).handle(readCommand());
    assert.deepEqual(h.frames, [{
      t: "receipt",
      chatId: "chat-1",
      actionId: "action-1",
      outcome: "failed",
      failedWork: true,
    }]);
  });

  it("receipt/read answers an unknown id with receipt-absent", () => {
    const h = harness();
    createReceiptsHandlers(h.ctx).handle(readCommand());
    assert.deepEqual(h.frames, [{ t: "receipt-absent", chatId: "chat-1", actionId: "action-1" }]);
  });

  it("receipt/read refuses a tombstone of another owner", () => {
    const h = harness({ tombstone: tombstone({ identity: { ...IDENTITY, tabId: "other-tab" } }) });
    createReceiptsHandlers(h.ctx).handle(readCommand());
    assert.deepEqual(h.frames, [{ t: "receipt-absent", chatId: "chat-1", actionId: "action-1" }]);
  });

  it("receipt/ack tombstones one settled record", () => {
    const h = harness({ record: record() });
    createReceiptsHandlers(h.ctx).handle(ackCommand());
    assert.deepEqual(h.acks, ["action-1"]);
  });

  it("receipt/ack ignores an accepted or unknown record", () => {
    const accepted = harness({ record: record({ outcome: "accepted" }) });
    createReceiptsHandlers(accepted.ctx).handle(ackCommand());
    assert.deepEqual(accepted.acks, []);
    const unknown = harness();
    createReceiptsHandlers(unknown.ctx).handle(ackCommand());
    assert.deepEqual(unknown.acks, []);
  });

  it("receipt/ack ignores another owner's record", () => {
    const h = harness({ record: record({ identity: { ...IDENTITY, tabId: "other-tab" } }) });
    createReceiptsHandlers(h.ctx).handle(ackCommand());
    assert.deepEqual(h.acks, []);
  });

  it("receipt/restore restores the rejected row and tombstones it in one step", () => {
    const h = harness({ record: record() });
    createReceiptsHandlers(h.ctx).handle(restoreCommand());
    assert.deepEqual(h.frames, [{ t: "receipt-restored", chatId: "chat-1", actionId: "action-1", text: "hello" }]);
    assert.deepEqual(h.acks, ["action-1"]);
    assert.equal(h.viewContext.displayStore.draftOf("chat-1"), "hello");
  });

  it("receipt/restore raises its outcome for the acting tab only", () => {
    const opts: Array<{ targetTabId?: string } | undefined> = [];
    const center = {
      raise: (_code: string, _scope: unknown, _params: unknown, o: { targetTabId?: string } | undefined) => { opts.push(o); return undefined; },
      clear: () => true,
    } as never;
    const h = harness({ record: record(), center });
    createReceiptsHandlers(h.ctx).handle(restoreCommand());
    assert.deepEqual(opts.map(o => o?.targetTabId), ["tab-1"]);
  });

  it("receipt/restore refuses an ended origin", () => {
    const h = harness({ record: record() });
    createReceiptsHandlers(h.ctx).handle(restoreCommand(target("ghost")));
    assert.deepEqual(h.frames, [{ t: "receipt-restore-refused", chatId: "ghost", actionId: "action-1", reason: "origin-ended" }]);
  });

  it("receipt/restore refuses when another chat is focused", () => {
    const h = harness({ record: record(), focus: "other-chat" });
    createReceiptsHandlers(h.ctx).handle(restoreCommand());
    assert.deepEqual(h.frames, [{ t: "receipt-restore-refused", chatId: "chat-1", actionId: "action-1", reason: "not-presented" }]);
  });

  it("receipt/restore refuses to overwrite a newer draft", () => {
    const h = harness({ record: record(), draft: { kind: "present", text: "newer", revision: 2 } });
    createReceiptsHandlers(h.ctx).handle(restoreCommand());
    assert.deepEqual(h.frames, [{ t: "receipt-restore-refused", chatId: "chat-1", actionId: "action-1", reason: "draft-newer" }]);
  });

  it("receipt/restore refuses an in-flight, foreign or non-failed record", () => {
    const h = harness({ record: record({ outcome: "sent" }) });
    createReceiptsHandlers(h.ctx).handle(restoreCommand());
    assert.deepEqual(h.frames, [{ t: "receipt-restore-refused", chatId: "chat-1", actionId: "action-1", reason: "not-presented" }]);
  });
});

