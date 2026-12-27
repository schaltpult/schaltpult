// 8E3 (R-1): fake-ctx unit tests for the failed-work recovery and retained
// stop handler module. Every refusal arm the public channel cannot reach
// deterministically is exercised here against a typed fake ctx; the success
// paths use the fake project runtime's failed/stopped-work seams.

import { writable } from "./support/writable.js";
import assert from "node:assert/strict";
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
} from "../src/server/projectTypes.js";
import { createTabContextStore } from "../src/server/tabContext.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import { createFakeProject, type FakeProject } from "./support/fakeRootChannel.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

type FailedStopAuthorized = Extract<AuthorizedCommand, {
  command: "failed/recover" | "failed/discard" | "failed/retry" | "failed/recovery-state" | "stop/recover" | "stop/discard";
}>;
type FailedWorkTarget = Extract<FailedStopAuthorized["target"], { kind: "failed-work" }> & { itemId: string };
type StoppedWorkTarget = Extract<FailedStopAuthorized["target"], { kind: "stopped-work" }>;

type Outcomes = {
  recoverFailed(request: FailedRecoverRequest): FailedRecoveryOutcome;
  discardFailed(request: FailedDiscardRequest): { kind: "discarded"; recoveryId: string; itemId: string; chatId: string } | { kind: "unknown"; recoveryId: string };
  retryFailed(request: FailedRetryRequest, later?: (result: FailedRetryResult) => void): Promise<FailedRetryResult>;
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
    retryFailed: (request, later) => outcomes.retryFailed(request, later),
    failedRecoveryState: () => outcomes.failedRecoveryState(),
    stoppedChats: {
      ...project.runtime.stoppedChats,
      recoverStopped: request => outcomes.recoverStopped(request),
      discardStopped: () => outcomes.discardStopped(),
    },
  } satisfies Pick<ProjectRuntime, "recoverFailed" | "discardFailed" | "retryFailed" | "failedRecoveryState" | "stoppedChats">);

  const ctx = {
    send: message => { frames.push(message as { t?: string }); },
    log: collectLog((line) => { logs.push(line); }),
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
    setView: next => { writable(state).view = next; },
    setFocus: next => { writable(state).focusedChatId = next; },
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
  it("failed/recover builds the live destination from this connection's draft", () => {
    const h = harness();
    h.handle(recover);
    assert.equal(h.frames.length, 1);
    assert.equal(h.frames[0]!.kind, "recovered");
    assert.equal(h.frames[0]!.t, "failed-work-outcome");
    assert.deepEqual(h.attachments, ["chat-1"]);
  });

  it("failed/recover omits the destination when the chat is not presented", () => {
    const h = harness();
    h.setView("welcome");
    const seen: FailedRecoverRequest[] = [];
    h.outcomes.recoverFailed = request => {
      seen.push(request);
      return { kind: "unknown", recoveryId: request.recoveryId, itemId: request.itemId };
    };
    h.handle(recover);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.live, undefined);
    assert.deepEqual(h.attachments, []);
  });

  it("failed/recover keeps the live destination absent when another chat is focused", () => {
    const h = harness();
    h.setFocus("other-chat");
    const seen: FailedRecoverRequest[] = [];
    h.outcomes.recoverFailed = request => {
      seen.push(request);
      return { kind: "unknown", recoveryId: request.recoveryId, itemId: request.itemId };
    };
    h.handle(recover);
    assert.equal(seen[0]!.live, undefined);
  });

  it("failed/discard posts the discarded outcome", () => {
    const h = harness();
    h.handle(discard);
    assert.deepEqual(h.frames, [{
      t: "failed-work-outcome",
      chatId: "chat-1",
      recoveryId: "recovery-1",
      kind: "discarded",
      itemId: "item-1",
    }]);
  });

  it("failed/retry runs the async resend through runSafely", async () => {
    const h = harness();
    h.handle(retry);
    await h.flush();
    assert.equal(h.frames.length, 1);
    assert.equal(h.frames[0]!.kind, "retried");
  });

  it("failed/recovery-state answers the lookup", () => {
    const h = harness();
    h.handle(recoveryState);
    assert.deepEqual(h.frames, [{
      t: "failed-work-outcome",
      chatId: "chat-1",
      recoveryId: "recovery-1",
      kind: "unknown",
      itemId: "item-1",
    }]);
  });

  it("stop/recover commits into the stopped draft and answers", () => {
    const h = harness();
    h.handle(recoverStop);
    assert.deepEqual(h.frames, [{ t: "stop/recovered", recordId: "record-1", text: "stopped text", revision: 4 }]);
    assert.equal(h.viewContext.selection().kind, "stopped");
    assert.equal(h.viewContext.displayStore.draftOf(":stopped"), "stopped text");
  });

  it("stop/recover answers conflict, bytes-unavailable, no-work and logs an unknown", () => {
    const cases: Array<[RecoverOutcome, string]> = [
      [{ kind: "conflict", recordId: "record-1" }, "stop/conflict"],
      [{ kind: "bytes-unavailable", recordId: "record-1" }, "stop/bytes-unavailable"],
      [{ kind: "no-work", recordId: "record-1" }, "stop/no-work"],
    ];
    for (const [outcome, frameType] of cases) {
      const h = harness();
      h.outcomes.recoverStopped = () => outcome;
      h.handle(recoverStop);
      assert.equal(h.frames[0]!.t, frameType);
    }
    const unknown = harness();
    unknown.outcomes.recoverStopped = () => ({ kind: "unknown" });
    unknown.handle(recoverStop);
    assert.deepEqual(unknown.frames, []);
    assert.equal(unknown.logs.length, 1);
  });

  it("stop/discard answers a discarded record and logs an unknown one", () => {
    const h = harness();
    h.handle(discardStop);
    assert.deepEqual(h.frames, [{ t: "stop/discarded", recordId: "record-1" }]);
    const unknown = harness();
    unknown.outcomes.discardStopped = () => ({ kind: "unknown" });
    unknown.handle(discardStop);
    assert.deepEqual(unknown.frames, []);
    assert.equal(unknown.logs.length, 1);
  });
});
