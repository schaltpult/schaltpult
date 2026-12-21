// Extracted from ./handlersChatStop.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E2 (R-1): chat stop/close/resync handler unit tests through a fake ctx.

import assert from "node:assert/strict";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import { createFakeProject, createFakeProjects } from "./support/fakeRootChannel.js";
import { createTabContextStore } from "../src/server/tabContext.js";
import type { RootsPresentation } from "../src/server/rootsPresentation.js";
import {
  noStopFlow,
  type StopFlow,
} from "../src/server/stopFlowState.js";
import {
  createChatStopHandlers,
  type ChatStopHandlers,
  type ChatStopHandlersCtx,
} from "../src/server/handlers/chatStop.js";

type Authorized<C extends AuthorizedCommand["command"]> = Extract<AuthorizedCommand, { command: C }>;

type Fixture = {
  handlers: ChatStopHandlers;
  frames: unknown[];
  logs: string[];
  outcomes: Array<{ chatId: string; kind: string }>;
  presented: string[];
  publishes(): number;
  flow(): StopFlow;
};

function fixture(initialFlow: StopFlow = noStopFlow()): Fixture {
  const project = createFakeProject("p1", [{ chatId: "chat-1" }]);
  const projects = createFakeProjects(project);
  const tabContext = createTabContextStore({ projectId: "p1" }).mint();
  const state: ChatStopHandlersCtx["state"] = {
    stopFlow: initialFlow,
    rootsPresentation: { order: () => ["chat-1"] } as unknown as RootsPresentation,
    context: tabContext,
  };
  let publishes = 0;
  const frames: unknown[] = [];
  const logs: string[] = [];
  const outcomes: Array<{ chatId: string; kind: string }> = [];
  const presented: string[] = [];
  const ctx: ChatStopHandlersCtx = {
    deps: { projects },
    send: message => { frames.push(message); },
    log: line => { logs.push(line); },
    runSafely: (_label, work) => { void work; },
    authorizedRuntime: projectId => {
      const runtime = projects.get(projectId);
      if (runtime === undefined) throw new Error("unknown project");
      return runtime;
    },
    publishRoots: () => { publishes += 1; },
    state,
    draftOfChat: () => ({ kind: "absent", revision: 0 }),
    applyStopOutcome: (chatId, outcome) => { outcomes.push({ chatId, kind: outcome.kind }); },
    presentResumedChat: (_runtime, _application, chatId) => { presented.push(chatId); },
    centerOf: () => undefined,
    tabId: "tab-stop",
  };
  return {
    handlers: createChatStopHandlers(ctx),
    frames,
    logs,
    outcomes,
    presented,
    publishes: () => publishes,
    flow: () => state.stopFlow,
  };
}

describe("8E2 chatStop handlers", () => {

  it("rejects a command outside the family at compile time", () => {
    const fx = fixture();
    const outside: Authorized<"chat/draft"> = {
      command: "chat/draft",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "chat/draft", chatId: "chat-1", text: "x" },
    };
    // @ts-expect-error chat/draft is outside the chat-stop family
    fx.handlers.handle(outside);
    assert.ok(fx.handlers);
  });
});
