// Extracted from ./handlersChatTurnRecovery.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E2 (R-1): chat turn/health/recovery handler unit tests through a fake ctx,
// including the 8C recovery confirmations and the restart lease.

import assert from "node:assert/strict";
import { createViewContext } from "../src/application/viewContext.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ConversationRecovery } from "../src/host/conversationRecovery.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import { createTabContextStore } from "../src/server/tabContext.js";
import { noRecoveryConfirmations, type RecoveryConfirmations } from "../src/server/confirmationState.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import { createFakeProject, createFakeProjects, type FakeLaunchOutcome, type FakeRoot } from "./support/fakeRootChannel.js";
import {
  createChatTurnRecoveryHandlers,
  type ChatTurnRecoveryHandlers,
  type ChatTurnRecoveryHandlersCtx,
} from "../src/server/handlers/chatTurnRecovery.js";

type Authorized<C extends AuthorizedCommand["command"]> = Extract<AuthorizedCommand, { command: C }>;

const PROJECT = "p1";

type FixtureOptions = {
  roots?: readonly FakeRoot[];
  catalog?: CatalogEntry[];
  consentGranted?: boolean;
  reconnect?: () => Promise<void>;
  view?: PanelHostState["view"];
  focusedChatId?: string;
  lease?: "active" | "disconnected" | "superseded";
  requestRestart?: () => "armed" | "ineligible";
  confirmRestart?: () => Promise<"started" | "stale">;
  launch?: FakeLaunchOutcome;
};

type Fixture = {
  handlers: ChatTurnRecoveryHandlers;
  frames: unknown[];
  posts: unknown[];
  logs: string[];
  agents: Array<boolean | undefined>;
  health: string[];
  recoveries: string[];
  restarts: string[];
  presented: string[];
  loads: string[];
  confirmations(): RecoveryConfirmations;
  refusalPosted(): boolean;
  lease(): "active" | "disconnected" | "superseded";
  setLease(next: "active" | "disconnected" | "superseded"): void;
  setRefusalPosted(next: boolean): void;
  view(): PanelHostState["view"];
  focusedChatId(): string;
  flush(): Promise<void>;
  project: ReturnType<typeof createFakeProject>;
  viewContext: ReturnType<typeof createViewContext>;
};

function fixture(options: FixtureOptions = {}): Fixture {
  const project = createFakeProject(PROJECT, options.roots ?? [{ chatId: "chat-1" }], {
    catalog: options.catalog ?? [],
    consentGranted: options.consentGranted === true,
    ...(options.reconnect !== undefined ? { reconnect: options.reconnect } : {}),
  });
  if (options.launch !== undefined) project.setLaunchOutcome(options.launch);
  const projects = createFakeProjects(project);
  const tabContext = createTabContextStore({ projectId: PROJECT }).mint();
  const viewContext = createViewContext();
  const state: ChatTurnRecoveryHandlersCtx["state"] = {
    recoveryConfirmations: noRecoveryConfirmations(),
    restartRefusalPosted: false,
    lease: options.lease ?? "active",
    view: options.view ?? "welcome",
    focusedChatId: options.focusedChatId ?? "",
    context: tabContext,
    viewContext,
  };
  const loadOverlays = new Map<string, string>([["chat-1", "Opening…"]]);
  const frames: unknown[] = [];
  const posts: unknown[] = [];
  const logs: string[] = [];
  const agents: Array<boolean | undefined> = [];
  const health: string[] = [];
  const recoveries: string[] = [];
  const restarts: string[] = [];
  const presented: string[] = [];
  const loads: string[] = [];
  const pending: Promise<unknown>[] = [];
  const recovery: ConversationRecovery = {
    restartOffered: () => true,
    requestRestart: () => options.requestRestart?.() ?? "armed",
    confirmRestart: () => options.confirmRestart?.() ?? Promise.resolve("started"),
    cancelRestart: chatId => { loads.push(`cancel:${chatId}`); },
    pendingRestart: () => undefined,
    dispose: () => {},
  };
  const runtimeOf = (projectId: string) => {
    const runtime = projects.get(projectId);
    if (runtime === undefined) throw new Error("unknown project");
    return runtime;
  };
  const ctx: ChatTurnRecoveryHandlersCtx = {
    deps: { projects, catalogFor: () => options.catalog ?? [] },
    send: message => { frames.push(message); },
    post: message => { posts.push(message); },
    log: line => { logs.push(line); },
    runSafely: (_label, work) => { pending.push(work); },
    recoveryCtl: recovery,
    loadOverlays,
    authorizedRuntime: runtimeOf,
    pendingRuntime: () => projects.get(PROJECT),
    entryOf: chatId => projects.get(PROJECT)?.application()?.registry.get(chatId),
    draftOfChat: chatId => {
      const text = viewContext.displayStore.draftOf(chatId);
      return text === ""
        ? { kind: "absent", revision: viewContext.displayStore.draftRevisionOf(chatId) }
        : { kind: "present", text, revision: viewContext.displayStore.draftRevisionOf(chatId) };
    },
    postAgents: force => { agents.push(force); },
    postTurnHealthNow: chatId => { health.push(chatId); },
    postRecovery: chatId => { recoveries.push(chatId); },
    postRestart: chatId => { restarts.push(chatId); },
    presentLiveChat: (_runtime, _application, chatId) => {
      state.view = "show-chat";
      state.focusedChatId = chatId;
      presented.push(chatId);
    },
    activationPorts: () => ({
      catalog: () => options.catalog ?? [],
      createHostDeps: () => { throw new Error("unused"); },
      log: () => {},
    }),
    ensureFactsSubscribed: () => { loads.push("facts"); },
    ensureAuthSubscribed: () => { loads.push("auth"); },
    viewportExtras: () => ({}),
    state,
  };
  return {
    handlers: createChatTurnRecoveryHandlers(ctx),
    frames,
    posts,
    logs,
    agents,
    health,
    recoveries,
    restarts,
    presented,
    loads,
    confirmations: () => state.recoveryConfirmations,
    refusalPosted: () => state.restartRefusalPosted,
    lease: () => state.lease,
    setLease: next => { state.lease = next; },
    setRefusalPosted: next => { state.restartRefusalPosted = next; },
    view: () => state.view,
    focusedChatId: () => state.focusedChatId,
    flush: async () => { await Promise.allSettled(pending); },
    project,
    viewContext,
  };
}

describe("8E2 chatTurnRecovery handlers", () => {

  it("rejects a command outside the family at compile time", () => {
    const fx = fixture();
    const outside: Authorized<"chat/draft"> = {
      command: "chat/draft",
      target: { kind: "chat", projectId: PROJECT, chatId: "chat-1" },
      intent: { command: "chat/draft", chatId: "chat-1", text: "x" },
    };
    // @ts-expect-error chat/draft is outside the chat-turn-recovery family
    fx.handlers.handle(outside, {});
    assert.ok(fx.handlers);
  });
});
