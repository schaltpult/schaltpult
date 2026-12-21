// 8E2 (R-1): chat stop/close/resync handler unit tests through a fake ctx.

import assert from "node:assert/strict";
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
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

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
    log: collectLog((line) => { logs.push(line); }),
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
  it("chat/stop captures the pre-removal order and dispatches one request stop", async () => {
    const fx = fixture();
    const stop = {
      command: "chat/stop" as const,
      target: { kind: "chat" as const, projectId: "p1", chatId: "chat-1" },
    };
    fx.handlers.handle(stop);
    assert.deepEqual(fx.flow(), { phase: "stopping", chatId: "chat-1", order: ["chat-1"] });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fx.outcomes, [{ chatId: "chat-1", kind: "stopped" }]);
  });

  it("chat/close-stop switches the flow to stopping and dispatches one confirm stop", async () => {
    const fx = fixture({ phase: "confirming", chatId: "chat-1", order: ["chat-1"] });
    const closeStop = {
      command: "chat/close-stop" as const,
      target: { kind: "chat" as const, projectId: "p1", chatId: "chat-1" },
    };
    fx.handlers.handle(closeStop);
    assert.deepEqual(fx.flow(), { phase: "stopping", chatId: "chat-1", order: ["chat-1"] });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fx.outcomes, [{ chatId: "chat-1", kind: "stopped" }]);
  });

  it("chat/close-keep withdraws the confirmation and publishes roots", () => {
    const fx = fixture({ phase: "confirming", chatId: "chat-1", order: ["chat-1"] });
    const closeKeep = {
      command: "chat/close-keep" as const,
      target: { kind: "chat" as const, projectId: "p1", chatId: "chat-1" },
    };
    fx.handlers.handle(closeKeep);
    assert.deepEqual(fx.flow(), { phase: "none" });
    assert.equal(fx.publishes(), 1);
  });

  it("chat/resync re-presents a live root and answers an unknown one", () => {
    const done = fixture();
    done.handlers.handle({ command: "chat/resync", target: { kind: "resync", projectId: "p1", chatId: "chat-1" } });
    assert.deepEqual(done.presented, ["chat-1"]);
    assert.deepEqual(done.frames, []);

    const missing = fixture();
    missing.handlers.handle({ command: "chat/resync", target: { kind: "resync", projectId: "p1", chatId: "gone" } });
    assert.deepEqual(missing.frames, [{ t: "resync-failed", chatId: "gone" }]);
  });
});
