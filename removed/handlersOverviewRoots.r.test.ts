// Extracted from ./handlersOverviewRoots.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E3 (R-1): fake-ctx unit tests for the overview/root handler module. The
// moved bodies are navigation and disclosure only; these tests pin the
// per-connection reads (roots presentation, expansion stores, binding, stop
// flow) through a typed fake ctx and cover the arms the public channel cannot
// reach deterministically.


import { createIdleGroupExpansionState, createExpansionState } from "../src/agentOverview/expansion.js";
import type { ChildRowSummary } from "../src/agentOverview/contract.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import type { AuthorizedMemberFor } from "../src/server/handlers/authorizedMember.js";
import {
  createOverviewRootsHandlers,
  type OverviewRootsHandlersCtx,
} from "../src/server/handlers/overviewRoots.js";
import { createRootsPresentation, type RootsPresentation } from "../src/server/rootsPresentation.js";
import { noStopFlow, type StopFlow } from "../src/server/stopFlowState.js";
import { createTabContextStore } from "../src/server/tabContext.js";
import { createFakeProject, createFakeProjects, type FakeProject } from "./support/fakeRootChannel.js";

type OverviewFamilyCommand =
  | "roots/ack"
  | "overview/activate"
  | "overview/select-child"
  | "overview/toggle-expand"
  | "overview/toggle-idle-group"
  | "overview/rename"
  | "overview/next-input"
  | "overview/start"
  | "overview/close-request"
  | "overview/close-confirm"
  | "overview/close-cancel";

type OverviewAuthorized = AuthorizedMemberFor<OverviewFamilyCommand>;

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
    log: line => { logs.push(line); },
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

describe("overviewRoots handlers (8E3)", () => {

  it("rejects a command outside the overview/root family at compile time", () => {
    const h = harness();
    const foreign: Extract<AuthorizedCommand, { command: "chat/draft" }> = {
      command: "chat/draft",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "chat/draft", chatId: "chat-1", text: "" },
    };
    // @ts-expect-error chat/draft is not an overview/root command
    h.handle(foreign);
  });
});
