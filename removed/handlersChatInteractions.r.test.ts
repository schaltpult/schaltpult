// Extracted from ./handlersChatInteractions.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E2 (R-1): chat answer/form/auto-approve/auth handler unit tests through a
// fake ctx, including the defensive refusal arms the authority normally hides.

import assert from "node:assert/strict";
import { createViewContext } from "../src/application/viewContext.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import { createProjectEvents, type ProjectTabOriginEvent } from "../src/server/projectEvents.js";
import { createFakeProject, createFakeProjects, type FakeRoot } from "./support/fakeRootChannel.js";
import {
  createChatInteractionsHandlers,
  type ChatInteractionsHandlers,
  type ChatInteractionsHandlersCtx,
} from "../src/server/handlers/chatInteractions.js";

type Authorized<C extends AuthorizedCommand["command"]> = Extract<AuthorizedCommand, { command: C }>;

type Fixture = {
  handlers: ChatInteractionsHandlers;
  frames: unknown[];
  logs: string[];
  stale: Array<{ chatId: string; childId: string | undefined }>;
  pushes: Array<{ chatId: string; childId: string | undefined }>;
  authCards: Array<{ chatId: string; state: string | undefined }>;
  published: ProjectTabOriginEvent[];
  effects: ReturnType<typeof createFakeProject>["effects"];
  viewContext: ReturnType<typeof createViewContext>;
  flush(): Promise<void>;
};

function fixture(roots: readonly FakeRoot[] = [], options: Parameters<typeof createFakeProject>[2] = {}): Fixture {
  const project = createFakeProject("p1", roots, options);
  const projects = createFakeProjects(project);
  const viewContext = createViewContext();
  const frames: unknown[] = [];
  const logs: string[] = [];
  const stale: Array<{ chatId: string; childId: string | undefined }> = [];
  const pushes: Array<{ chatId: string; childId: string | undefined }> = [];
  const authCards: Array<{ chatId: string; state: string | undefined }> = [];
  const published: ProjectTabOriginEvent[] = [];
  const events = createProjectEvents();
  events.subscribe("p1", event => { if (event.t === "tab/origin") published.push(event); });
  const pending: Promise<unknown>[] = [];
  const ctx: ChatInteractionsHandlersCtx = {
    deps: { projects },
    projectEvents: events,
    tabId: "tab-1",
    send: message => { frames.push(message); },
    log: line => { logs.push(line); },
    runSafely: (_label, work) => { pending.push(work); },
    authorizedRuntime: projectId => {
      const runtime = projects.get(projectId);
      if (runtime === undefined) throw new Error("unknown project");
      return runtime;
    },
    postChildStaleNotice: (chatId, childId) => { stale.push({ chatId, childId }); },
    postInteractions: (chatId, childId) => { pushes.push({ chatId, childId }); },
    postAuthCard: (chatId, description) => { authCards.push({ chatId, state: description?.state }); },
    state: { viewContext },
  };
  return {
    handlers: createChatInteractionsHandlers(ctx),
    frames,
    logs,
    stale,
    pushes,
    authCards,
    published,
    effects: project.effects,
    viewContext,
    flush: async () => { await Promise.all(pending); },
  };
}

describe("8E2 chatInteractions handlers", () => {

  it("rejects a command outside the family at compile time", () => {
    const fx = fixture();
    const outside: Authorized<"chat/draft"> = {
      command: "chat/draft",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "chat/draft", chatId: "chat-1", text: "x" },
    };
    // @ts-expect-error chat/draft is outside the chat-interactions family
    fx.handlers.handle(outside);
    assert.ok(fx.handlers);
  });
});
