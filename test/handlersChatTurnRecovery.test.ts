// 8E2 (R-1): chat turn/health/recovery handler unit tests through a fake ctx,
// including the 8C recovery confirmations and the restart lease.

import { writable } from "./support/writable.js";
import assert from "node:assert/strict";
import { createViewContext } from "../src/application/viewContext.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ConversationRecovery } from "../src/host/conversationRecovery.js";
import { createTabContextStore, type ConsentPurpose, type TabContext } from "../src/server/tabContext.js";
import { noRecoveryConfirmations, type RecoveryConfirmations } from "../src/server/confirmationState.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import { createFakeProject, createFakeProjects, type FakeLaunchOutcome, type FakeRoot } from "./support/fakeRootChannel.js";
import {
  createChatTurnRecoveryHandlers,
  type ChatTurnRecoveryHandlers,
  type ChatTurnRecoveryHandlersCtx,
} from "../src/server/handlers/chatTurnRecovery.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

const PROJECT = "p1";
const ENTRY: CatalogEntry = { name: "agent", agentDefinition: { command: "agent", args: [] } };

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
  context: TabContext;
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
  cards: Array<{ entry: CatalogEntry; purpose: ConsentPurpose }>;
  overlayCalls: Array<{ chatId: string; up: boolean; label?: string }>;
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
    launchingChatId: undefined,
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
  const cards: Array<{ entry: CatalogEntry; purpose: ConsentPurpose }> = [];
  const overlayCalls: Array<{ chatId: string; up: boolean; label?: string }> = [];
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
    log: collectLog((line) => { logs.push(line); }),
    runSafely: (_label, work) => { pending.push(work); },
    recoveryCtl: recovery,
    loadOverlays,
    authorizedRuntime: runtimeOf,
    pendingRuntime: () => projects.get(PROJECT),
    entryOf: chatId => projects.get(PROJECT)?.application()?.registry.get(chatId),
    postAgents: force => { agents.push(force); },
    postTurnHealthNow: chatId => { health.push(chatId); },
    postRecovery: chatId => { recoveries.push(chatId); },
    postRestart: chatId => { restarts.push(chatId); },
    showConsentCard: (_runtime, entry, purpose) => { cards.push({ entry, purpose }); },
    setLoadOverlayState: (chatId, up, label) => {
      overlayCalls.push({ chatId, up, ...(label === undefined ? {} : { label }) });
      if (up) loadOverlays.set(chatId, label ?? "");
      else loadOverlays.delete(chatId);
    },
    presentLiveChat: (_runtime, _application, chatId) => {
      writable(state).view = "show-chat";
      writable(state).focusedChatId = chatId;
      presented.push(chatId);
    },
    requestReconnectConsent: async () => false,
    recordLaunchOutcome: (launch, outcome) => {
      if (state.context?.launch !== launch) return false;
      if (state.lease === "active") { state.context.launch = undefined; return false; }
      launch.outcome = outcome;
      return true;
    },
    activationPorts: () => ({
      catalog: () => options.catalog ?? [],
      createHostDeps: () => { throw new Error("unused"); },
      log: noopLog,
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
    cards,
    overlayCalls,
    confirmations: () => state.recoveryConfirmations,
    refusalPosted: () => state.restartRefusalPosted,
    lease: () => state.lease,
    context: tabContext,
    setLease: next => { state.lease = next; },
    setRefusalPosted: next => { state.restartRefusalPosted = next; },
    view: () => state.view,
    focusedChatId: () => state.focusedChatId,
    flush: async () => { await Promise.allSettled(pending); },
    project,
    viewContext,
  };
}

const CHAT = { kind: "chat" as const, projectId: PROJECT, chatId: "chat-1" };

describe("8E2 chatTurnRecovery handlers", () => {
  it("chat/cancel-turn cancels the captured generation and ignores a malformed one", async () => {
    const fx = fixture({ roots: [{ chatId: "chat-1", turnPhase: "running" }] });
    fx.handlers.handle({
      command: "chat/cancel-turn",
      target: { kind: "turn", projectId: PROJECT, chatId: "chat-1", turnToken: 1 },
    }, { generation: 1 });
    await fx.flush();
    assert.deepEqual(fx.logs, []);

    fx.handlers.handle({
      command: "chat/cancel-turn",
      target: { kind: "turn", projectId: PROJECT, chatId: "chat-1", turnToken: 1 },
    }, {});
    assert.match(fx.logs.join("\n"), /for an unknown chat/);
  });

  it("chat/cancel-load cancels only with this connection's overlay", () => {
    const fx = fixture({ roots: [{ chatId: "chat-1" }] });
    fx.handlers.handle({ command: "chat/cancel-load", target: CHAT }, {});
    assert.deepEqual(fx.agents, []);

    const fx2 = fixture({ roots: [{ chatId: "chat-1" }] });
    fx2.handlers.handle({ command: "chat/cancel-load", target: { kind: "chat", projectId: PROJECT, chatId: "gone" } }, {});
    assert.deepEqual(fx2.agents, [true]);
  });

  it("chat/dismiss-health dismisses and posts the current fact; unknown chat is inert", () => {
    const fx = fixture({ roots: [{ chatId: "chat-1", turnPhase: "running" }] });
    fx.handlers.handle({ command: "chat/dismiss-health", target: CHAT, payload: {} }, {});
    assert.deepEqual(fx.health, ["chat-1"]);
    assert.deepEqual(fx.project.effects.healthDismissals, ["chat-1"]);

    fx.handlers.handle({ command: "chat/dismiss-health", target: { kind: "chat", projectId: PROJECT, chatId: "gone" }, payload: {} }, {});
    assert.deepEqual(fx.health, ["chat-1"]);
  });

  it("chat/reconnect posts one notice on refusal and stays silent on success", async () => {
    let fail = false;
    const fx = fixture({
      reconnect: async () => { if (fail) throw new Error("refused"); },
    });
    fx.handlers.handle({ command: "chat/reconnect", target: CHAT }, {});
    await fx.flush();
    assert.deepEqual(fx.posts, []);

    fail = true;
    fx.handlers.handle({ command: "chat/reconnect", target: CHAT }, {});
    await fx.flush();
    assert.equal(fx.posts.length, 1);
    assert.match(String((fx.posts[0] as { text?: unknown }).text), /refused/);
  });

  it("arms, cancels and consumes the new-session confirmation", () => {
    const fx = fixture({ roots: [{ chatId: "chat-1", binding: { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } } }] });
    fx.handlers.handle({ command: "recovery/new-session", target: CHAT }, {});
    assert.equal(fx.confirmations().newSession?.chatId, "chat-1");
    assert.deepEqual(fx.recoveries, ["chat-1"]);

    fx.handlers.handle({ command: "recovery/new-session-cancel", target: CHAT }, {});
    assert.equal(fx.confirmations().newSession, undefined);

    fx.handlers.handle({ command: "recovery/new-session-confirm", target: CHAT }, {});
    assert.equal(fx.confirmations().newSession, undefined);
    assert.match(String((fx.frames[0] as { text?: unknown }).text), /no longer valid/);
  });

  it("refuses a new-session confirm when the agent left the catalog", () => {
    const fx = fixture({
      roots: [{ chatId: "chat-1", binding: { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } } }],
      catalog: [],
    });
    fx.handlers.handle({ command: "recovery/new-session", target: CHAT }, {});
    fx.handlers.handle({ command: "recovery/new-session-confirm", target: CHAT }, {});
    assert.match(String((fx.frames.at(-1) as { text?: unknown }).text), /not in the current effective catalog/);
    assert.equal(fx.project.effects.launches.length, 0);
  });

  it("refuses a new-session confirm while the agent is already starting", async () => {
    const fx = fixture({
      roots: [{ chatId: "chat-1", binding: { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } } }],
      catalog: [ENTRY],
    });
    fx.handlers.handle({ command: "recovery/new-session", target: CHAT }, {});
    assert.equal(fx.project.runtime.beginLaunch("agent"), true);
    fx.handlers.handle({ command: "recovery/new-session-confirm", target: CHAT }, {});
    await fx.flush();
    assert.match(String((fx.frames.at(-1) as { text?: unknown }).text), /already starting/);
    assert.equal(fx.project.effects.launches.length, 0);
  });

  it("moves the draft as it is when the new chat started, and keeps text already in the new chat", async () => {
    const fx = fixture({
      roots: [{ chatId: "chat-1", binding: { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } } }],
      catalog: [ENTRY],
      view: "show-chat",
      focusedChatId: "chat-2",
      launch: { kind: "started", chatId: "chat-2" },
    });
    fx.viewContext.displayStore.setDraft("chat-1", "unsent");
    fx.handlers.handle({ command: "recovery/new-session", target: CHAT }, {});
    fx.handlers.handle({ command: "recovery/new-session-confirm", target: CHAT }, {});
    fx.viewContext.displayStore.setDraft("chat-1", "unsent, edited");
    fx.viewContext.displayStore.setDraft("chat-2", "new text");
    await fx.flush();
    const restored = fx.frames.find(frame => (frame as { t?: unknown }).t === "tab/restore") as { draft?: unknown };
    assert.equal(restored.draft, "unsent, edited\nnew text");
    assert.equal(fx.viewContext.displayStore.draftOf("chat-2"), "unsent, edited\nnew text");
    assert.equal(fx.viewContext.displayStore.draftOf("chat-1"), "");
  });

  it("a tab that is away while its new session starts learns the outcome, and the draft moves along", async () => {
    for (const launch of [{ kind: "started", chatId: "chat-2" }, { kind: "consent-required" }] as const) {
      const fx = fixture({
        roots: [{ chatId: "chat-1", binding: { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } } }],
        catalog: [ENTRY],
        launch,
      });
      fx.viewContext.displayStore.setDraft("chat-1", "unsent");
      fx.handlers.handle({ command: "recovery/new-session", target: CHAT }, {});
      fx.handlers.handle({ command: "recovery/new-session-confirm", target: CHAT }, {});
      fx.context.surface = { kind: "chat", chatId: "chat-2" };
      const sent = fx.frames.length;
      fx.setLease("disconnected");
      await fx.flush();
      assert.equal(fx.frames.length, sent, "nothing is sent to a closed connection");
      assert.equal(fx.context.launch?.sourceChatId, "chat-1");
      assert.equal(fx.context.launch?.outcome?.kind, launch.kind === "started" ? "started" : "failed");
      assert.equal(fx.viewContext.displayStore.draftOf(launch.kind === "started" ? "chat-2" : "chat-1"), "unsent");
    }
  });

  it("recovery/retry raises and lifts the load overlay and re-presents the chat", async () => {
    const fx = fixture({
      roots: [{ chatId: "chat-1", sessionTitle: "Saved title", binding: { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } } }],
    });
    fx.handlers.handle({ command: "recovery/retry", target: CHAT }, {});
    await fx.flush();
    assert.deepEqual(fx.overlayCalls, [
      { chatId: "chat-1", up: true, label: "Saved title" },
      { chatId: "chat-1", up: false },
    ]);
    assert.deepEqual(fx.presented, ["chat-1"], "retry re-focuses/re-presents the chat");
  });

  it("recovery/retry does not pull the view back when the user moved to another chat meanwhile", async () => {
    const fx = fixture({
      roots: [{ chatId: "chat-1", binding: { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } } }],
    });
    const application = fx.project.runtime.application()!;
    const entry = application.registry.get("chat-1")!;
    const originalGet = application.registry.get.bind(application.registry);
    let finish!: () => void;
    const chat = {
      ...entry.chat,
      retryEstablishment: () => new Promise<void>((resolve) => { finish = resolve; }),
    };
    Object.assign(application.registry, {
      get: (chatId: string) => (chatId === "chat-1" ? { ...entry, chat } : originalGet(chatId)),
    });
    fx.handlers.handle({ command: "recovery/retry", target: CHAT }, {});
    fx.viewContext.select({ kind: "chat", chatId: "chat-other" });
    finish();
    await fx.flush();
    assert.deepEqual(fx.presented, [], "the newer chat selection survives");
    assert.deepEqual(fx.overlayCalls.at(-1), { chatId: "chat-1", up: false });
  });

  it("recovery/retry re-presents the root only while that chat's root view is selected", async () => {
    const cases = [
      { selection: { kind: "chat", chatId: "chat-1" } as const, presented: ["chat-1"] },
      { selection: { kind: "chat", chatId: "chat-1", childId: "child-1" } as const, presented: [] },
    ];
    for (const c of cases) {
      const fx = fixture({
        roots: [{ chatId: "chat-1", binding: { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } } }],
      });
      const application = fx.project.runtime.application()!;
      const entry = application.registry.get("chat-1")!;
      const originalGet = application.registry.get.bind(application.registry);
      let finish!: () => void;
      const chat = {
        ...entry.chat,
        retryEstablishment: () => new Promise<void>((resolve) => { finish = resolve; }),
      };
      Object.assign(application.registry, {
        get: (chatId: string) => (chatId === "chat-1" ? { ...entry, chat } : originalGet(chatId)),
      });
      fx.handlers.handle({ command: "recovery/retry", target: CHAT }, {});
      fx.viewContext.select(c.selection);
      finish();
      await fx.flush();
      assert.deepEqual(fx.presented, c.presented);
      assert.deepEqual(fx.overlayCalls.at(-1), { chatId: "chat-1", up: false });
    }
  });

  it("recovery/new-session-confirm opens the consent card when launch consent is required", async () => {
    const fx = fixture({
      roots: [{ chatId: "chat-1", binding: { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } } }],
      catalog: [ENTRY],
      launch: { kind: "consent-required" },
    });
    fx.handlers.handle({ command: "recovery/new-session", target: CHAT }, {});
    fx.handlers.handle({ command: "recovery/new-session-confirm", target: CHAT }, {});
    await fx.flush();
    assert.match(String((fx.frames.at(-1) as { text?: unknown }).text), /launch consent is required/);
    assert.deepEqual(fx.cards, [{ entry: ENTRY, purpose: { kind: "launch" } }]);
    assert.deepEqual(fx.recoveries, ["chat-1", "chat-1"], "armed recovery re-post plus the outcome recovery");
  });

  it("arms a restart decision only under launch authority", () => {
    const refused = fixture({ roots: [{ chatId: "chat-1", turnPhase: "running" }] });
    refused.handlers.handle({ command: "recovery/restart-request", target: CHAT }, {});
    assert.equal(refused.restarts.length, 0);
    assert.match(String((refused.posts[0] as { text?: unknown }).text), /not in the current effective catalog/);

    const ineligible = fixture({
      roots: [{ chatId: "chat-1", turnPhase: "running" }],
      catalog: [ENTRY],
      consentGranted: true,
      requestRestart: () => "ineligible",
    });
    ineligible.handlers.handle({ command: "recovery/restart-request", target: CHAT }, {});
    assert.equal(ineligible.restarts.length, 0);

    const armed = fixture({ roots: [{ chatId: "chat-1", turnPhase: "running" }], catalog: [ENTRY], consentGranted: true });
    armed.handlers.handle({ command: "recovery/restart-request", target: CHAT }, {});
    assert.deepEqual(armed.restarts, ["chat-1"]);
  });

  it("confirm answers stale once, suppresses a duplicate warning and resets the lease flag", async () => {
    const stale = fixture({ roots: [{ chatId: "chat-1", turnPhase: "running" }], confirmRestart: async () => "stale" });
    stale.handlers.handle({ command: "recovery/restart-confirm", target: CHAT }, {});
    await stale.flush();
    assert.match(String((stale.posts[0] as { text?: unknown }).text), /no longer valid/);
    assert.deepEqual(stale.restarts, ["chat-1"]);

    const alreadyPosted = fixture({ roots: [{ chatId: "chat-1", turnPhase: "running" }], confirmRestart: async () => "stale" });
    alreadyPosted.setRefusalPosted(true);
    alreadyPosted.handlers.handle({ command: "recovery/restart-confirm", target: CHAT }, {});
    await alreadyPosted.flush();
    assert.deepEqual(alreadyPosted.posts, []);
    assert.equal(alreadyPosted.refusalPosted(), false);

    const inactive = fixture({ roots: [{ chatId: "chat-1", turnPhase: "running" }], lease: "disconnected" });
    inactive.handlers.handle({ command: "recovery/restart-confirm", target: CHAT }, {});
    await inactive.flush();
    assert.deepEqual(inactive.restarts, []);
  });

  it("recovery/restart-cancel disarms and re-projects", () => {
    const fx = fixture({ roots: [{ chatId: "chat-1", turnPhase: "running" }] });
    fx.setRefusalPosted(true);
    fx.handlers.handle({ command: "recovery/restart-cancel", target: CHAT }, {});
    assert.deepEqual(fx.loads, ["cancel:chat-1"]);
    assert.deepEqual(fx.restarts, ["chat-1"]);
    assert.equal(fx.refusalPosted(), false);
  });

  it("overview/restart-request refuses unknown chats, launch refusals and ineligible leases", () => {
    const unknown = fixture({ roots: [] });
    unknown.handlers.handle({ command: "overview/restart-request", target: CHAT }, {});
    assert.match(unknown.logs.join("\n"), /for an unknown chat/);

    const refused = fixture({ roots: [{ chatId: "chat-1", turnPhase: "running" }] });
    refused.handlers.handle({ command: "overview/restart-request", target: CHAT }, {});
    assert.equal(refused.restarts.length, 0);
    assert.match(String((refused.posts[0] as { text?: unknown }).text), /not in the current effective catalog/);

    const ineligible = fixture({
      roots: [{ chatId: "chat-1", turnPhase: "running" }],
      catalog: [ENTRY],
      consentGranted: true,
      requestRestart: () => "ineligible",
    });
    ineligible.handlers.handle({ command: "overview/restart-request", target: CHAT }, {});
    assert.deepEqual(ineligible.restarts, []);
    assert.deepEqual(ineligible.presented, []);

    const armed = fixture({ roots: [{ chatId: "chat-1", turnPhase: "running" }], catalog: [ENTRY], consentGranted: true });
    armed.handlers.handle({ command: "overview/restart-request", target: CHAT }, {});
    assert.deepEqual(armed.presented, ["chat-1"]);
    assert.deepEqual(armed.restarts, ["chat-1"]);
  });

  it("overview/cancel-turn acts only on an active turn", async () => {
    const idle = fixture({ roots: [{ chatId: "chat-1" }] });
    idle.handlers.handle({ command: "overview/cancel-turn", target: CHAT }, {});
    assert.match(idle.logs.join("\n"), /no active turn/);

    idle.handlers.handle({ command: "overview/cancel-turn", target: { kind: "chat", projectId: PROJECT, chatId: "gone" } }, {});
    assert.match(idle.logs.join("\n"), /for an unknown chat/);

    const active = fixture({ roots: [{ chatId: "chat-1", turnPhase: "running", turnToken: 7 }] });
    active.handlers.handle({ command: "overview/cancel-turn", target: CHAT }, {});
    await active.flush();
    assert.deepEqual(active.logs, []);
  });
});
