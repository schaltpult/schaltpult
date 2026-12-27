// 8E3 (R-1): fake-ctx unit tests for the Agents discovery handler module.
// Every agents command is dispatched through a typed structural session double;
// `openSavedSession`'s refusal arms (unknown project, stale row, unsupported
// via, missing definition, revoked consent) are exercised here because the
// public channel cannot reach them deterministically.

import assert from "node:assert/strict";
import type { AgentsIntent } from "../src/agentsView/contract.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ChatRegistry } from "../src/chat/chatRegistry.js";
import type { ChatService } from "../src/application/chatService.js";
import { AGENTS_STATUS_TEXT } from "../src/server/agentsCopy.js";
import type { AgentsSession, OpenTarget } from "../src/server/agentsSession.js";
import type { AgentsAuthorityCommand, AuthorizedCommand } from "../src/server/authority/types.js";
import { createAgentsDiscoveryHandlers, type AgentsDiscoveryHandlersCtx } from "../src/server/handlers/agentsDiscovery.js";
import type { ProjectRuntimes } from "../src/server/projects.js";
import type { ActivationPorts } from "../src/server/projectTypes.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";
import { createFakeProject, createFakeProjects, type FakeProject } from "./support/fakeRootChannel.js";
import { createChatDisplayStore } from "../src/wire/panelState.js";
import { createViewContext } from "../src/application/viewContext.js";
import { noopLog } from "../src/util/log.js";

type AgentsAuthorized = Extract<AuthorizedCommand, { command: AgentsAuthorityCommand }>;
type AgentsAuthorityIntent = Extract<AgentsIntent, { command: AgentsAuthorityCommand }>;

type Raised = { code: string; scope: unknown; params?: unknown; opts?: unknown };

type Harness = {
  project: FakeProject;
  calls: string[];
  statuses: Array<{ agentName: string; text: string }>;
  raised: Raised[];
  sends: unknown[];
  posts: unknown[];
  overlays: Map<string, string>;
  seen: Set<string>;
  presented: string[];
  snapshots: number;
  setOpenTarget(next: OpenTarget | undefined): void;
  handle(authorized: AgentsAuthorized): void;
  flush(): Promise<void>;
};

const CATALOG: CatalogEntry[] = [{ name: "agent", agentDefinition: { command: "agent", args: [] } }];

function harness(options: { projects?: ProjectRuntimes; project?: FakeProject; state?: AgentsDiscoveryHandlersCtx["state"] } = {}): Harness {
  const project = options.project ?? createFakeProject("p1", [{ chatId: "chat-1" }]);
  const calls: string[] = [];
  const statuses: Harness["statuses"] = [];
  const raised: Raised[] = [];
  const sends: unknown[] = [];
  const posts: unknown[] = [];
  const overlays = new Map<string, string>();
  const seen = new Set<string>();
  const presented: string[] = [];
  const work: Promise<unknown>[] = [];
  let snapshots = 0;
  let openTarget: OpenTarget | undefined = { kind: "refuse", reason: "list-only" };
  const session = {
    snapshot: () => ({ rows: [], focusedRowId: null }),
    validatorState: () => ({ agentNames: [], sessionIds: [], sessionRows: [] }),
    recordPosted: () => {},
    openTarget: () => openTarget,
    noteStatus: (agentName: string, text: string) => { statuses.push({ agentName, text }); },
    copyResult: (intent: Extract<AgentsIntent, { command: "agents/copy-result" }>) => { calls.push(`copy:${intent.agentName}`); },
    forget: async (intent: Extract<AgentsIntent, { command: "agents/forget-session" }>) => { calls.push(`forget:${intent.agentName ?? ""}`); },
    deleteSession: async (intent: Extract<AgentsIntent, { command: "agents/delete-session" }>) => { calls.push(`delete:${intent.sessionId}`); },
    clearStatus: (agentName: string) => { calls.push(`clear:${agentName}`); },
    clearStatuses: () => {},
    handle: async (intent: AgentsIntent) => { calls.push(`handle:${intent.command}`); },
    refused: () => {},
    onFactsChanged: () => {},
    dispose: async () => {},
  } satisfies AgentsSession;
  const center = {
    raise: (code: string, scope: unknown, params?: unknown, opts?: unknown) => {
      raised.push({ code, scope, params, opts });
      return undefined;
    },
    clear: () => false,
  };
  const ctx = {
    deps: { projects: options.projects ?? createFakeProjects(project) },
    agentsSession: session,
    send: message => { sends.push(message); },
    post: message => { posts.push(message); },
    runSafely: (_label, promise) => { work.push(promise); },
    loadOverlays: overlays,
    seenOpenInFlight: seen,
    tabId: "tab-1",
    centerOf: () => center as never,
    presentLiveChat: (_runtime, _application, chatId) => { presented.push(chatId); },
    postAgents: () => { snapshots += 1; },
    activationPorts: (): ActivationPorts => ({ catalog: () => [], createHostDeps: () => { throw new Error("unused host deps"); }, log: noopLog }),
    ensureFactsSubscribed: () => {},
    ensureAuthSubscribed: () => {},
    log: noopLog,
    titleOf: () => undefined,
    viewportExtras: () => ({}),
    state: options.state ?? { view: "welcome", focusedChatId: "", lease: "active", browsing: false, viewContext: createViewContext() },
  } satisfies AgentsDiscoveryHandlersCtx;
  return {
    project,
    calls,
    statuses,
    raised,
    sends,
    posts,
    overlays,
    seen,
    presented,
    get snapshots() { return snapshots; },
    setOpenTarget: next => { openTarget = next; },
    handle: createAgentsDiscoveryHandlers(ctx).handle,
    flush: async () => { await Promise.all(work); },
  };
}

function agentsCommand(
  command: AgentsAuthorityCommand,
  intent: AgentsAuthorityIntent,
): AgentsAuthorized {
  return { command, target: { kind: "project", projectId: "p1" }, intent } as AgentsAuthorized;
}

describe("agentsDiscovery handlers (8E3)", () => {
  it("dispatches the six slot operations through the per-connection session", async () => {
    const h = harness();
    const commands: AgentsAuthorityIntent[] = [
      { command: "agents/toggle-expand", agentName: "agent" },
      { command: "agents/refresh", agentName: "agent" },
      { command: "agents/load-more", agentName: "agent" },
      { command: "agents/retry", agentName: "agent" },
      { command: "agents/consent", agentName: "agent" },
      { command: "agents/authenticate", agentName: "agent" },
    ];
    for (const intent of commands) {
      h.handle(agentsCommand(intent.command, intent));
    }
    await h.flush();
    assert.deepEqual(h.calls, commands.map(intent => `handle:${intent.command}`));
  });

  it("agents/copy-result echoes the page's row outcome", () => {
    const h = harness();
    h.handle(agentsCommand("agents/copy-result", {
      command: "agents/copy-result",
      agentName: "agent",
      cwd: "/work",
      sessionId: "session-1",
      outcome: "copied",
    }));
    assert.deepEqual(h.calls, ["copy:agent"]);
  });

  it("agents/forget-session runs the metadata forget through runSafely", async () => {
    const h = harness();
    h.handle(agentsCommand("agents/forget-session", {
      command: "agents/forget-session",
      agentName: "agent",
      sessionId: "session-1",
    }));
    await h.flush();
    assert.deepEqual(h.calls, ["forget:agent"]);
  });

  it("agents/delete-session runs through runSafely", async () => {
    const h = harness();
    h.handle(agentsCommand("agents/delete-session", {
      command: "agents/delete-session",
      agentName: "agent",
      cwd: "/work",
      sessionId: "session-1",
    }));
    await h.flush();
    assert.deepEqual(h.calls, ["delete:session-1"]);
  });

  it("agents/open-session clears the row status before opening", async () => {
    const h = harness();
    h.setOpenTarget(undefined);
    h.handle(agentsCommand("agents/open-session", {
      command: "agents/open-session",
      agentName: "agent",
      cwd: "/work",
      sessionId: "session-1",
    }));
    await h.flush();
    assert.deepEqual(h.calls, ["clear:agent"]);
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.sessionStale }]);
  });

  it("openSavedSession refuses an unknown project", async () => {
    const project = createFakeProject("p1", []);
    const h = harness({ project, projects: createFakeProjects() });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openUnknownAgent }]);
  });

  it("openSavedSession refuses an unsupported open target and raises the list-only message", async () => {
    const project = createFakeProject("p1", []);
    Object.assign(project.runtime, { application: () => undefined } satisfies Pick<ProjectRuntime, "application">);
    const h = harness({ project });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openUnsupported }]);
    assert.deepEqual(h.raised, [{
      code: "session.list-only",
      scope: { kind: "project", projectId: "p1" },
      params: undefined,
      opts: { targetTabId: "tab-1" },
    }]);
  });

  it("openSavedSession raises the list-only message when the service answers unsupported", async () => {
    const project = createFakeProject("p1", [], { catalog: CATALOG, consentGranted: true });
    const application = project.runtime.application()!;
    Object.assign(application.registry, {
      findBySession: () => undefined,
    } satisfies Pick<ChatRegistry, "findBySession">);
    Object.assign(application.service, {
      openSession: async () => ({ status: "unsupported" }),
    } satisfies Pick<ChatService, "openSession">);
    const h = harness({ project });
    h.setOpenTarget({ kind: "open", via: "load", label: "label", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openUnsupported }]);
    assert.deepEqual(h.raised.map(r => r.code), ["session.list-only"]);
  });

  it("openSavedSession refuses a missing agent definition", async () => {
    const project = createFakeProject("p1", []);
    Object.assign(project.runtime, { application: () => undefined } satisfies Pick<ProjectRuntime, "application">);
    const h = harness({ project });
    h.setOpenTarget({ kind: "refuse", reason: "unknown-agent" });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openUnknownAgent }]);
  });

  it("openSavedSession refuses a definition whose consent was revoked", async () => {
    const project = createFakeProject("p1", [], { catalog: CATALOG, consentGranted: false });
    Object.assign(project.runtime, { application: () => undefined } satisfies Pick<ProjectRuntime, "application">);
    const h = harness({ project });
    h.setOpenTarget({ kind: "refuse", reason: "consent-revoked", entry: CATALOG[0]! });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openConsentRevoked }]);
  });

  it("openSavedSession reports a gone session open", async () => {
    const project = createFakeProject("p1", [], { catalog: CATALOG, consentGranted: true });
    const application = project.runtime.application()!;
    Object.assign(application.registry, {
      findBySession: () => undefined,
    } satisfies Pick<ChatRegistry, "findBySession">);
    Object.assign(application.service, {
      openSession: async () => ({ status: "failed", reason: "gone", error: new Error("gone") }),
    } satisfies Pick<ChatService, "openSession">);
    const h = harness({ project });
    h.setOpenTarget({ kind: "open", via: "load", label: "label", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openGone }]);
    assert.equal(h.sends.length, 1);
    assert.ok(h.snapshots >= 1);
  });

  it("openSavedSession reports a failed unsupported open without a notice", async () => {
    const project = createFakeProject("p1", [], { catalog: CATALOG, consentGranted: true });
    const application = project.runtime.application()!;
    Object.assign(application.registry, {
      findBySession: () => undefined,
    } satisfies Pick<ChatRegistry, "findBySession">);
    Object.assign(application.service, {
      openSession: async () => ({ status: "failed", reason: "unsupported", error: new Error("unsupported") }),
    } satisfies Pick<ChatService, "openSession">);
    const h = harness({ project });
    h.setOpenTarget({ kind: "open", via: "load", label: "label", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openUnsupported }]);
    assert.deepEqual(h.sends, []);
    assert.ok(h.snapshots >= 1);
  });

  it("chat/fork presents the copy, keeps its overlay label and restores the prompt to edit", async () => {
    const project = createFakeProject("p1", [{ chatId: "chat-1" }]);
    const application = project.runtime.application()!;
    const displayStore = createChatDisplayStore();
    const state = { view: "show-chat", focusedChatId: "chat-1", lease: "active", viewContext: { displayStore } } as unknown as AgentsDiscoveryHandlersCtx["state"];
    const requested: Array<{ chatId: string; rowId?: string; label: string }> = [];
    let refuse = false;
    Object.assign(application.service, {
      forkConversation: async (chatId, { rowId, label, onRegistered, onOverlay }) => {
        requested.push({ chatId, rowId, label });
        if (refuse) return { status: "refused", reason: "busy" };
        onRegistered?.("chat-fork");
        onOverlay?.("chat-fork", true);
        Object.assign(state, { focusedChatId: "chat-fork" });
        onOverlay?.("chat-fork", false);
        return { status: "forked", open: { status: "opened", chatId: "chat-fork" }, promptText: "edit me" };
      },
    } satisfies Pick<ChatService, "forkConversation">);
    const h = harness({ project, state });
    const fork = (rowId?: string) => h.handle({
      command: "chat/fork", target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "chat/fork", chatId: "chat-1", ...(rowId !== undefined ? { rowId } : {}) },
    } as never);
    fork("user-1");
    await h.flush();
    assert.equal(requested[0]?.rowId, "user-1");
    assert.match(requested[0]!.label, /^Fork of /);
    assert.deepEqual(h.presented, ["chat-fork"]);
    assert.equal(h.overlays.size, 0);
    assert.equal(displayStore.draftOf("chat-fork"), "edit me");
    assert.deepEqual(h.sends.map((m) => (m as { t: string; draft?: string }).t + ":" + (m as { draft?: string }).draft), ["tab/restore:edit me"]);
    refuse = true;
    fork();
    await h.flush();
    assert.equal((h.sends[1] as { code?: string; chatId?: string }).code, "session.fork-failed");
    assert.equal((h.sends[1] as { chatId?: string }).chatId, "chat-1");
  });

  it("chat/rewind puts the removed prompt above the draft, and reports a refusal", async () => {
    const project = createFakeProject("p1", [{ chatId: "chat-1" }]);
    const displayStore = createChatDisplayStore();
    displayStore.setDraft("chat-1", "typed");
    const state = { view: "show-chat", focusedChatId: "chat-1", lease: "active", viewContext: { displayStore } } as unknown as AgentsDiscoveryHandlersCtx["state"];
    const requested: string[] = [];
    let refuse = false;
    const chat = {
      rewindSession: async (rowId: string) => {
        requested.push(rowId);
        return refuse ? { ok: false, reason: "busy" } : { ok: true, promptText: "edit me" };
      },
    };
    Object.assign(project.runtime.application()!.registry, { get: () => ({ chat }) });
    const h = harness({ project, state });
    const rewind = () => h.handle({
      command: "chat/rewind", target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "chat/rewind", chatId: "chat-1", rowId: "user-1" },
    } as never);
    rewind();
    await h.flush();
    assert.deepEqual(requested, ["user-1"]);
    assert.deepEqual(h.sends[0], { t: "draft-recovered", chatId: "chat-1", text: "edit me\ntyped", source: "recovery" });
    assert.equal(displayStore.draftOf("chat-1"), "edit me\ntyped");
    refuse = true;
    rewind();
    await h.flush();
    assert.equal((h.sends[1] as { code?: string }).code, "session.rewind-failed");
    assert.equal(displayStore.draftOf("chat-1"), "edit me\ntyped");
  });

  it("openSavedSession opens with the planned label and carries it on the load overlay", async () => {
    const project = createFakeProject("p1", [], { catalog: CATALOG, consentGranted: true });
    const application = project.runtime.application()!;
    const opened: Array<{ label?: string }> = [];
    Object.assign(application.registry, {
      findBySession: () => undefined,
      get: () => undefined,
    } satisfies Pick<ChatRegistry, "findBySession" | "get">);
    Object.assign(application.service, {
      openSession: async (ref: { label?: string; onRegistered?: (id: string) => void; onOverlay?: (id: string, up: boolean) => void }) => {
        opened.push(ref);
        ref.onRegistered?.("chat-opened");
        ref.onOverlay?.("chat-opened", true);
        return { status: "opened", chatId: "chat-opened" };
      },
    } satisfies Pick<ChatService, "openSession">);
    const h = harness({ project });
    h.setOpenTarget({ kind: "open", via: "load", label: "Saved title · project", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work/project", sessionId: "session-1" }));
    await h.flush();
    assert.equal(opened.length, 1);
    assert.equal(opened[0]!.label, "Saved title · project");
    const up = h.posts.find(post => {
      const frame = post as { t?: string; up?: boolean; label?: string };
      return frame.t === "load/overlay" && frame.up === true;
    }) as { label?: string } | undefined;
    assert.equal(up?.label, "Saved title · project");
    assert.deepEqual(h.presented, ["chat-opened"]);
  });

  it("openSavedSession does not pull the view back when the user moved to another chat during the load", async () => {
    const project = createFakeProject("p1", [], { catalog: CATALOG, consentGranted: true });
    const application = project.runtime.application()!;
    Object.assign(application.registry, {
      findBySession: () => undefined,
      get: (chatId: string) => (chatId === "chat-opened" ? ({ chat: {} } as never) : undefined),
    } satisfies Pick<ChatRegistry, "findBySession" | "get">);
    let finish!: (outcome: { status: "opened"; chatId: string }) => void;
    Object.assign(application.service, {
      openSession: (ref: Parameters<ChatService["openSession"]>[0]) => {
        ref.onRegistered?.("chat-opened");
        return new Promise<{ status: "opened"; chatId: string }>((resolve) => { finish = resolve; });
      },
    } satisfies Pick<ChatService, "openSession">);
    const viewContext = createViewContext();
    const state = {
      view: "show-chat",
      focusedChatId: "chat-opened",
      lease: "active",
      viewContext,
    } as unknown as AgentsDiscoveryHandlersCtx["state"];
    const h = harness({ project, state });
    h.setOpenTarget({ kind: "open", via: "load", label: "Saved", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await Promise.resolve();
    viewContext.select({ kind: "chat", chatId: "chat-other" });
    Object.assign(state, { view: "show-chat", focusedChatId: "chat-other" });
    finish({ status: "opened", chatId: "chat-opened" });
    await h.flush();
    assert.deepEqual(h.presented, ["chat-opened"], "only the registration presentation; no pull back");
    assert.ok(h.snapshots >= 1, "the loaded chat is still published to the Agents rail");
  });

  it("openSavedSession does not pull a displayed subagent view back to the root during the load", async () => {
    const project = createFakeProject("p1", [], { catalog: CATALOG, consentGranted: true });
    const application = project.runtime.application()!;
    Object.assign(application.registry, {
      findBySession: () => undefined,
      get: (chatId: string) => (chatId === "chat-opened" ? ({ chat: {} } as never) : undefined),
    } satisfies Pick<ChatRegistry, "findBySession" | "get">);
    let finish!: (outcome: { status: "opened"; chatId: string }) => void;
    Object.assign(application.service, {
      openSession: (ref: Parameters<ChatService["openSession"]>[0]) => {
        ref.onRegistered?.("chat-opened");
        return new Promise<{ status: "opened"; chatId: string }>((resolve) => { finish = resolve; });
      },
    } satisfies Pick<ChatService, "openSession">);
    const viewContext = createViewContext();
    viewContext.select({ kind: "chat", chatId: "chat-opened" });
    const state = {
      view: "show-child",
      focusedChatId: "chat-opened",
      lease: "active",
      viewContext,
    } as unknown as AgentsDiscoveryHandlersCtx["state"];
    const h = harness({ project, state });
    h.setOpenTarget({ kind: "open", via: "load", label: "Saved", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await Promise.resolve();
    viewContext.select({ kind: "chat", chatId: "chat-opened", childId: "child-1" });
    finish({ status: "opened", chatId: "chat-opened" });
    await h.flush();
    assert.deepEqual(h.presented, ["chat-opened"], "only the registration presentation; the subagent view survives");
  });

  it("openSavedSession presents the loaded chat when nothing else is selected", async () => {
    const project = createFakeProject("p1", [], { catalog: CATALOG, consentGranted: true });
    const application = project.runtime.application()!;
    Object.assign(application.registry, {
      findBySession: () => undefined,
      get: (chatId: string) => (chatId === "chat-opened" ? ({ chat: {} } as never) : undefined),
    } satisfies Pick<ChatRegistry, "findBySession" | "get">);
    Object.assign(application.service, {
      openSession: async (ref: Parameters<ChatService["openSession"]>[0]) => {
        ref.onRegistered?.("chat-opened");
        return { status: "opened" as const, chatId: "chat-opened" };
      },
    } satisfies Pick<ChatService, "openSession">);
    const h = harness({ project });
    h.setOpenTarget({ kind: "open", via: "load", label: "Saved", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.presented, ["chat-opened", "chat-opened"], "registration and completion present the chat");
  });

  it("openSavedSession shows an already open session while another chat is selected", async () => {
    const project = createFakeProject("p1", [], { catalog: CATALOG, consentGranted: true });
    const application = project.runtime.application()!;
    Object.assign(application.registry, {
      get: (chatId: string) => (chatId === "chat-live" ? ({ chat: {} } as never) : undefined),
    } satisfies Pick<ChatRegistry, "get">);
    Object.assign(application.service, {
      openSession: async () => ({ status: "focused" as const, chatId: "chat-live" }),
    } satisfies Pick<ChatService, "openSession">);
    const viewContext = createViewContext();
    viewContext.select({ kind: "chat", chatId: "chat-other" });
    const state = {
      view: "show-chat",
      focusedChatId: "chat-other",
      lease: "active",
      viewContext,
    } as unknown as AgentsDiscoveryHandlersCtx["state"];
    const h = harness({ project, state });
    h.setOpenTarget({ kind: "open", via: "load", label: "Saved", alreadyOpen: true });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.presented, ["chat-live"]);
  });
  it("openSavedSession tells a client that browses once where the chat is", async () => {
    for (const open of ["loaded", "already open", "failed"] as const) {
      const project = createFakeProject("p1", [], { catalog: CATALOG, consentGranted: true });
      const application = project.runtime.application()!;
      Object.assign(application.registry, {
        findBySession: () => undefined,
        get: () => ({ chat: {} } as never),
      } satisfies Pick<ChatRegistry, "findBySession" | "get">);
      Object.assign(application.service, {
        openSession: async (ref: Parameters<ChatService["openSession"]>[0]) => {
          if (open !== "already open") ref.onRegistered?.("chat-1");
          return open === "failed" ? { status: "failed" as const } : { status: open === "loaded" ? "opened" as const : "focused" as const, chatId: "chat-1" };
        },
      } as Pick<ChatService, "openSession">);
      const h = harness({ project, state: { view: "welcome", focusedChatId: "", lease: "active", browsing: true, viewContext: createViewContext() } });
      h.setOpenTarget({ kind: "open", via: "load", label: "Saved", alreadyOpen: false });
      h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
      await h.flush();
      assert.deepEqual(h.posts.filter(post => (post as { t?: string }).t === "agents/opened"), [{ t: "agents/opened", projectId: "p1", chatId: "chat-1" }], open);
      assert.equal(h.snapshots, 1, open);
    }
  });
});
