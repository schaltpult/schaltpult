// Extracted from ./handlersReceipts.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E3 (R-1): fake-ctx unit tests for the receipt handler module. The refusal
// arms that the public channel cannot reach deterministically (owner-tab
// mismatches, a settle race, a newer draft) are exercised here; the success
// paths use the runtime's acceptance store through the fake project.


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
    setFocus: next => { state.focusedChatId = next; },
    setDraft: next => { draft = next; },
    ctx,
  };
}

function target(chatId = "chat-1", actionId = "action-1"): ReceiptTarget {
  return { kind: "receipt", projectId: "p1", chatId, actionId };
}

describe("receipts handlers (8E3)", () => {

  it("rejects a command outside the receipt family at compile time", () => {
    const handlers = createReceiptsHandlers(harness().ctx);
    const foreign: Extract<AuthorizedCommand, { command: "roots/ack" }> = {
      command: "roots/ack",
      target: { kind: "read", projectId: "p1", chatId: "chat-1", revision: 1 },
    };
    // @ts-expect-error roots/ack is not a receipts command
    handlers.handle(foreign);
  });
});

