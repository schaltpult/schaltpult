// 8E3 (R-1): fake-ctx unit tests for the overview/root handler module. The
// moved bodies are navigation and disclosure only; these tests pin the
// per-connection reads (roots presentation, expansion stores, binding, stop
// flow) through a typed fake ctx and cover the arms the public channel cannot
// reach deterministically.

import assert from "node:assert/strict";
import { createIdleGroupExpansionState, createExpansionState } from "../src/agentOverview/expansion.js";
import type { ChildRowSummary } from "../src/agentOverview/contract.js";
import type { RequestOwner, RootAttentionInput } from "../src/subagents/attention.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import type { AuthorizedOf } from "../src/server/authority/types.js";
import {
  createOverviewRootsHandlers,
  type OverviewRootsHandlersCtx,
} from "../src/server/handlers/overviewRoots.js";
import { createRootsPresentation, type RootsPresentation } from "../src/server/rootsPresentation.js";
import { noStopFlow, type StopFlow } from "../src/server/stopFlowState.js";
import { createTabContextStore } from "../src/server/tabContext.js";
import { createFakeProject, createFakeProjects, type FakeProject } from "./support/fakeRootChannel.js";
import type { Log } from "../src/util/log.js";
import { sinkLog } from "./support/recordingLog.js";


type OverviewFamilyCommand =
  | "roots/ack"
  | "overview/activate"
  | "overview/select-child"
  | "overview/toggle-expand"
  | "overview/toggle-idle-group"
  | "overview/rename"
  | "overview/mark-all-read"
  | "overview/next-input"
  | "overview/start"
  | "overview/close-request"
  | "overview/close-confirm"
  | "overview/close-cancel";

type OverviewAuthorized = AuthorizedOf<OverviewFamilyCommand>;

type Harness = {
  project: FakeProject;
  presentation: RootsPresentation;
  sent: unknown[];
  posted: unknown[];
  logs: string[];
  presentedChildren: Array<{ chatId: string; childId: string }>;
  presentedRoots: string[];
  published: number;
  scheduled: number;
  bound: string[];
  applied: Array<{ chatId: string; kind: string }>;
  stopFlows: StopFlow[];
  setPresentation(next: RootsPresentation | undefined): void;
  setRows(next: readonly ChildRowSummary[]): void;
  setBound(next: string | undefined): void;
  handle(authorized: OverviewAuthorized): void;
  flush(): Promise<void>;
};

function idleRow(childId: string): ChildRowSummary {
  return {
    childId,
    title: "group",
    workStateTag: "group",
    errorTag: false,
    unread: false,
    needsInput: false,
    cancelPermitted: false,
    depth: 1,
    ancestorTitles: [],
    ancestorIds: [],
    hidden: false,
    idleGroup: { groupId: childId, label: "Inactive subagents (1)", count: 1 },
  };
}

function harness(): Harness {
  const project = createFakeProject("p1", [{ chatId: "chat-1", pending: true }]);
  const presentation = createRootsPresentation({ runtime: project.runtime });
  const tabContext = createTabContextStore({ projectId: "p1" }).mint();
  const sent: unknown[] = [];
  const posted: unknown[] = [];
  const logs: string[] = [];
  const presentedChildren: Harness["presentedChildren"] = [];
  const presentedRoots: string[] = [];
  const bound: string[] = [];
  const applied: Harness["applied"] = [];
  const stopFlows: StopFlow[] = [];
  const work: Promise<unknown>[] = [];
  let roots: RootsPresentation | undefined = presentation;
  let rows: readonly ChildRowSummary[] = [];
  let boundProjectId: string | undefined;
  let stopFlow: StopFlow = noStopFlow();
  // Accessors keep the old setter's observation: every assignment is recorded.
  const state: OverviewRootsHandlersCtx["state"] = {
    get rootsPresentation() { return roots; },
    set rootsPresentation(next) { roots = next; },
    get boundProjectId() { return boundProjectId; },
    set boundProjectId(next) { boundProjectId = next; },
    get stopFlow() { return stopFlow; },
    set stopFlow(next) { stopFlow = next; stopFlows.push(next); },
    context: tabContext,
  };
  let published = 0;
  let scheduled = 0;
  const ctx = {
    deps: { projects: createFakeProjects(project), projectEvents: createProjectEvents() },
    tabId: "tab-1",
    send: message => { sent.push(message); },
    post: message => { posted.push(message); },
    log: sinkLog(line => { logs.push(line); }),
    runSafely: (_label, promise) => { work.push(promise); },
    childExpansion: createExpansionState(),
    idleGroupExpansion: createIdleGroupExpansionState(),
    authorizedRuntime: () => project.runtime,
    presentChild: (_runtime, _application, chatId, childId) => { presentedChildren.push({ chatId, childId }); },
    presentLiveChat: (_runtime, _application, chatId) => { presentedRoots.push(chatId); },
    publishRoots: () => { published += 1; },
    scheduleRoots: () => { scheduled += 1; },
    childRowsOf: () => rows,
    bindProject: projectId => { bound.push(projectId); return undefined; },
    state,
    draftOfChat: () => ({ kind: "absent", revision: 0 }),
    applyStopOutcome: (chatId, outcome) => { applied.push({ chatId, kind: outcome.kind }); },
  } satisfies OverviewRootsHandlersCtx;
  return {
    project,
    presentation,
    sent,
    posted,
    logs,
    presentedChildren,
    presentedRoots,
    get published() { return published; },
    get scheduled() { return scheduled; },
    bound,
    applied,
    stopFlows,
    setPresentation: next => { roots = next; },
    setRows: next => { rows = next; },
    setBound: next => { boundProjectId = next; },
    handle: createOverviewRootsHandlers(ctx).handle,
    flush: async () => { await Promise.all(work); },
  };
}

function attentionPresentation(attention: RootAttentionInput[]): RootsPresentation {
  const unchanged = { changed: false, firstUnseen: undefined };
  return {
    snapshot: () => undefined,
    noteAppend: () => unchanged,
    ack: () => unchanged,
    firstUnseen: () => undefined,
    noteChildAppend: () => unchanged,
    ackChild: () => unchanged,
    childFirstUnseen: () => undefined,
    markUnread: () => false,
    opened: () => false,
    markAllRead: () => [],
    markStopping: () => {},
    settleStopping: () => {},
    order: () => [],
    titleOf: () => undefined,
    headerOf: () => null,
    attention: () => attention,
    lastOwner: (): RequestOwner | undefined => undefined,
    setLastOwner: () => {},
  } satisfies RootsPresentation;
}

function chatTarget(chatId = "chat-1"): Extract<OverviewAuthorized["target"], { kind: "chat" }> {
  return { kind: "chat", projectId: "p1", chatId };
}

describe("overviewRoots handlers (8E3)", () => {
  it("roots/ack answers this connection's own unseen marker", () => {
    const h = harness();
    h.presentation.noteAppend("chat-1", 5, "item-5");
    h.handle({ command: "roots/ack", target: { kind: "read", projectId: "p1", chatId: "chat-1", revision: 5 } });
    assert.equal(h.posted.length, 1);
    assert.equal((h.posted[0] as { t?: string }).t, "unseen");
    assert.equal(h.scheduled, 1);
  });

  it("overview/mark-all-read clears both kinds of mark, of chats and subagents, until something new comes", () => {
    const h = harness();
    h.presentation.noteAppend("chat-1", 5, "item-5");
    h.presentation.markUnread("chat-2");
    h.presentation.noteChildAppend("chat-1", "child", 3, "c-3");
    h.handle({ command: "overview/mark-all-read", target: { kind: "project", projectId: "p1" }, intent: { command: "overview/mark-all-read" } });
    assert.deepEqual(h.posted, [{ t: "unseen", chatId: "chat-1", firstUnseen: null }]);
    assert.equal(h.presentation.firstUnseen("chat-1"), undefined);
    assert.equal(h.presentation.childFirstUnseen("chat-1", "child"), undefined);
    assert.equal(h.published, 1);
    assert.deepEqual(h.presentation.noteAppend("chat-1", 6, "item-6").firstUnseen, { itemId: "item-6", revision: 6 });
  });

  it("roots/ack is silent without a roots presentation", () => {
    const h = harness();
    h.setPresentation(undefined);
    h.handle({ command: "roots/ack", target: { kind: "read", projectId: "p1", chatId: "chat-1", revision: 5 } });
    assert.deepEqual(h.posted, []);
    assert.equal(h.scheduled, 0);
  });

  it("overview/activate presents a live root", () => {
    const h = harness();
    h.handle({ command: "overview/activate", target: chatTarget(), intent: { command: "overview/activate", chatId: "chat-1" } });
    assert.deepEqual(h.presentedRoots, ["chat-1"]);
  });

  it("overview/activate answers an unknown chat with one notice", () => {
    const h = harness();
    h.handle({ command: "overview/activate", target: chatTarget("ghost"), intent: { command: "overview/activate", chatId: "ghost" } });
    assert.deepEqual(h.presentedRoots, []);
    assert.equal((h.sent[0] as { t?: string }).t, "notice");
    assert.equal(h.logs.length, 1);
  });

  it("overview/select-child presents the child", () => {
    const h = harness();
    h.handle({
      command: "overview/select-child",
      target: chatTarget(),
      intent: { command: "overview/select-child", chatId: "chat-1", childId: "child-1" },
    });
    assert.deepEqual(h.presentedChildren, [{ chatId: "chat-1", childId: "child-1" }]);
  });

  it("overview/toggle-expand refuses a child that is not announced", () => {
    const h = harness();
    h.handle({
      command: "overview/toggle-expand",
      target: chatTarget(),
      intent: { command: "overview/toggle-expand", chatId: "chat-1", childId: "child-1" },
    });
    assert.equal(h.logs.length, 1);
    assert.equal(h.published, 0);
  });

  it("overview/toggle-idle-group toggles a live group row", () => {
    const h = harness();
    h.handle({
      command: "overview/toggle-idle-group",
      target: chatTarget(),
      intent: { command: "overview/toggle-idle-group", chatId: "chat-1", childId: "ig:parent" },
    });
    assert.equal(h.logs.length, 1);
    h.setRows([idleRow("ig:parent")]);
    h.handle({
      command: "overview/toggle-idle-group",
      target: chatTarget(),
      intent: { command: "overview/toggle-idle-group", chatId: "chat-1", childId: "ig:parent" },
    });
    assert.equal(h.published, 1);
  });

  it("overview/rename writes one runtime title", () => {
    const h = harness();
    h.handle({
      command: "overview/rename",
      target: chatTarget(),
      intent: { command: "overview/rename", chatId: "chat-1", title: "Renamed" },
    });
    assert.deepEqual(h.project.effects.titleWrites, [{ chatId: "chat-1", title: "Renamed" }]);
  });

  it("overview/next-input answers when there is no presentation", () => {
    const h = harness();
    h.setPresentation(undefined);
    h.handle({ command: "overview/next-input", target: { kind: "connection", projectId: "p1" }, intent: { command: "overview/next-input" } });
    assert.equal((h.posted[0] as { t?: string }).t, "notice");
  });

  it("overview/next-input answers when the attention owner left the registry", () => {
    const h = harness();
    h.setPresentation(attentionPresentation([{
      chatId: "missing",
      generation: 1,
      ownPrimary: "needs-input",
      ownPendingRequests: 1,
      ownUnread: false,
      descendants: [],
    }]));
    h.handle({ command: "overview/next-input", target: { kind: "connection", projectId: "p1" }, intent: { command: "overview/next-input" } });
    assert.equal((h.posted[0] as { t?: string }).t, "notice");
    assert.deepEqual(h.presentedRoots, []);
  });

  it("overview/next-input answers when a child owner is no longer announced", () => {
    const h = harness();
    h.setPresentation(attentionPresentation([{
      chatId: "chat-1",
      generation: 1,
      ownPrimary: "ready",
      ownPendingRequests: 0,
      ownUnread: false,
      descendants: [{ childId: "child-1", pendingRequests: 1, unread: false }],
    }]));
    h.handle({ command: "overview/next-input", target: { kind: "connection", projectId: "p1" }, intent: { command: "overview/next-input" } });
    assert.equal((h.posted[0] as { t?: string }).t, "notice");
    assert.deepEqual(h.presentedChildren, []);
  });

  it("overview/next-input binds and presents the needs-input root", () => {
    const h = harness();
    h.handle({ command: "overview/next-input", target: { kind: "connection", projectId: "p1" }, intent: { command: "overview/next-input" } });
    assert.deepEqual(h.bound, ["p1"]);
    assert.deepEqual(h.presentedRoots, ["chat-1"]);
  });

  it("overview/close-request begins the stop and applies its outcome", async () => {
    const h = harness();
    h.handle({ command: "overview/close-request", target: chatTarget(), intent: { command: "overview/close-request", chatId: "chat-1" } });
    await h.flush();
    assert.equal(h.stopFlows.length, 1);
    assert.equal(h.stopFlows[0]!.phase, "stopping");
    assert.deepEqual(h.applied, [{ chatId: "chat-1", kind: "stopped" }]);
  });

  it("overview/close-confirm confirms the stop and applies its outcome", async () => {
    const h = harness();
    h.handle({ command: "overview/close-confirm", target: chatTarget(), intent: { command: "overview/close-confirm", chatId: "chat-1" } });
    await h.flush();
    assert.equal(h.stopFlows.length, 1);
    assert.deepEqual(h.applied, [{ chatId: "chat-1", kind: "stopped" }]);
  });

  it("overview/close-cancel clears the flow and republishes", () => {
    const h = harness();
    h.handle({ command: "overview/close-cancel", target: chatTarget(), intent: { command: "overview/close-cancel", chatId: "chat-1" } });
    assert.equal(h.stopFlows.length, 1);
    assert.equal(h.stopFlows[0]!.phase, "none");
    assert.equal(h.published, 1);
  });
});
