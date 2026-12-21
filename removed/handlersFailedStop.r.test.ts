// Extracted from ./handlersFailedStop.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E3 (R-1): fake-ctx unit tests for the failed-work recovery and retained
// stop handler module. Every refusal arm the public channel cannot reach
// deterministically is exercised here against a typed fake ctx; the success
// paths use the fake project runtime's failed/stopped-work seams.


import type { RecoverOutcome, RetainedDraft } from "../src/application/stoppedWork.js";
import { createViewContext } from "../src/application/viewContext.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import {
  createFailedStopHandlers,
  type FailedStopHandlersCtx,
} from "../src/server/handlers/failedStop.js";
import type {
  FailedDiscardRequest,
  FailedRecoverRequest,
  FailedRecoveryOutcome,
  FailedRetryRequest,
  FailedRetryResult,
  ProjectRuntime,
  RecoverRequest,
} from "../src/server/projects.js";
import { createTabContextStore } from "../src/server/tabContext.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import { createFakeProject, type FakeProject } from "./support/fakeRootChannel.js";

type FailedStopAuthorized = Extract<AuthorizedCommand, {
  command: "failed/recover" | "failed/discard" | "failed/retry" | "failed/recovery-state" | "stop/recover" | "stop/discard";
}>;
type FailedWorkTarget = Extract<FailedStopAuthorized["target"], { kind: "failed-work" }>;
type StoppedWorkTarget = Extract<FailedStopAuthorized["target"], { kind: "stopped-work" }>;

type Outcomes = {
  recoverFailed(request: FailedRecoverRequest): FailedRecoveryOutcome;
  discardFailed(request: FailedDiscardRequest): { kind: "discarded"; recoveryId: string; itemId: string; chatId: string } | { kind: "unknown"; recoveryId: string };
  retryFailed(request: FailedRetryRequest): Promise<FailedRetryResult>;
  failedRecoveryState(): FailedRecoveryOutcome;
  recoverStopped(request: RecoverRequest): RecoverOutcome;
  discardStopped(): { kind: "discarded"; recordId: string } | { kind: "unknown" };
};

type Harness = {
  project: FakeProject;
  frames: Array<{ t?: string; [key: string]: unknown }>;
  logs: string[];
  attachments: string[];
  viewContext: ReturnType<typeof createViewContext>;
  outcomes: Outcomes;
  setView(next: PanelHostState["view"]): void;
  setFocus(next: string): void;
  setDraft(next: RetainedDraft): void;
  handle(authorized: FailedStopAuthorized): void;
  flush(): Promise<void>;
};

function harness(): Harness {
  const project = createFakeProject("p1", [{ chatId: "chat-1" }]);
  const tabContext = createTabContextStore({ projectId: "p1" }).mint();
  const viewContext = createViewContext();
  const frames: Harness["frames"] = [];
  const logs: string[] = [];
  const attachments: string[] = [];
  const work: Promise<unknown>[] = [];
  const state: FailedStopHandlersCtx["state"] = { context: tabContext, view: "show-chat", focusedChatId: "chat-1", viewContext };
  let draft: RetainedDraft = { kind: "absent", revision: 0 };

  const outcomes: Outcomes = {
    recoverFailed: request => ({
      kind: "recovered",
      recoveryId: request.recoveryId,
      itemId: request.itemId,
      chatId: request.chatId,
      resolution: "direct",
      destination: "draft",
      text: "recovered text",
    }),
    discardFailed: request => ({
      kind: "discarded",
      recoveryId: request.recoveryId,
      itemId: request.itemId,
      chatId: request.chatId,
    }),
    retryFailed: async request => ({
      kind: "retried",
      recoveryId: request.recoveryId,
      itemId: request.itemId,
      chatId: request.chatId,
    }),
    failedRecoveryState: () => ({ kind: "unknown", recoveryId: "recovery-1", itemId: "item-1" }),
    recoverStopped: request => {
      request.commit({ kind: "present", text: "stopped text", revision: 4 });
      return { kind: "recovered", recordId: "record-1", text: "stopped text", revision: 4 };
    },
    discardStopped: () => ({ kind: "discarded", recordId: "record-1" }),
  };

  Object.assign(project.runtime, {
    recoverFailed: request => outcomes.recoverFailed(request),
    discardFailed: request => outcomes.discardFailed(request),
    retryFailed: request => outcomes.retryFailed(request),
    failedRecoveryState: () => outcomes.failedRecoveryState(),
    recoverStopped: request => outcomes.recoverStopped(request),
    discardStopped: () => outcomes.discardStopped(),
  } satisfies Pick<ProjectRuntime, "recoverFailed" | "discardFailed" | "retryFailed" | "failedRecoveryState" | "recoverStopped" | "discardStopped">);

  const ctx = {
    send: message => { frames.push(message as { t?: string }); },
    log: line => { logs.push(line); },
    runSafely: (_label, promise) => { work.push(promise); },
    authorizedRuntime: () => project.runtime,
    postAttachments: chatId => { attachments.push(chatId); },
    state,
    draftOfChat: () => draft,
    descriptorOf: attachment => ({ id: attachment.id, name: attachment.name, kind: "file" }),
  } satisfies FailedStopHandlersCtx;

  return {
    project,
    frames,
    logs,
    attachments,
    viewContext,
    outcomes,
    setView: next => { state.view = next; },
    setFocus: next => { state.focusedChatId = next; },
    setDraft: next => { draft = next; },
    handle: createFailedStopHandlers(ctx).handle,
    flush: async () => { await Promise.all(work); },
  };
}

function failedTarget(overrides: Partial<FailedWorkTarget> = {}): FailedWorkTarget {
  return {
    kind: "failed-work",
    projectId: "p1",
    chatId: "chat-1",
    itemId: "item-1",
    recoveryId: "recovery-1",
    resolution: "replace",
    expectedRevision: 3,
    ...overrides,
  };
}

function stoppedTarget(overrides: Partial<StoppedWorkTarget> = {}): StoppedWorkTarget {
  return { kind: "stopped-work", projectId: "p1", recordId: "record-1", resolution: "overwrite", ...overrides };
}

const recover: FailedStopAuthorized = { command: "failed/recover", target: failedTarget() };
const discard: FailedStopAuthorized = { command: "failed/discard", target: failedTarget() };
const retry: FailedStopAuthorized = { command: "failed/retry", target: failedTarget() };
const recoveryState: FailedStopAuthorized = { command: "failed/recovery-state", target: failedTarget() };
const recoverStop: FailedStopAuthorized = { command: "stop/recover", target: stoppedTarget() };
const discardStop: FailedStopAuthorized = { command: "stop/discard", target: stoppedTarget() };

describe("failedStop handlers (8E3)", () => {

  it("rejects a command outside the failed/stop family at compile time", () => {
    const h = harness();
    const foreign: Extract<AuthorizedCommand, { command: "roots/ack" }> = {
      command: "roots/ack",
      target: { kind: "read", projectId: "p1", chatId: "chat-1", revision: 1 },
    };
    // @ts-expect-error roots/ack is not a failed/stop command
    h.handle(foreign);
  });
});
