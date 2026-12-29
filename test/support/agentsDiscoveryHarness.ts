// Shared harness for the Agents discovery handler suites.
import assert from "node:assert/strict";
import type { AgentsIntent } from "../../src/agentsView/contract.js";
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import type { ChatRegistry } from "../../src/chat/chatRegistry.js";
import type { ChatService } from "../../src/application/chatService.js";
import { AGENTS_STATUS_TEXT } from "../../src/server/agentsCopy.js";
import type { AgentsSession, OpenTarget } from "../../src/server/agentsSession.js";
import type { AgentsAuthorityCommand, AuthorizedCommand } from "../../src/server/authority/types.js";
import { createAgentsDiscoveryHandlers, type AgentsDiscoveryHandlersCtx } from "../../src/server/handlers/agentsDiscovery.js";
import type { ProjectRuntimes } from "../../src/server/projects.js";
import type { ActivationPorts } from "../../src/server/projectTypes.js";
import type { ProjectRuntime } from "../../src/server/projectTypes.js";
import { createFakeProject, createFakeProjects, type FakeProject } from "./fakeRootChannel.js";
import { createViewContext } from "../../src/application/viewContext.js";
import { noopLog } from "../../src/util/log.js";
import { createFakeMessageCenter, type MessageRaiseCall } from "./fakeMessageCenter.js";
import { fakeChat } from "./fakeChat.js";

export type ProjectWithOptions = {
  chats?: { chatId: string }[];
  catalog?: CatalogEntry[];
  consentGranted?: boolean;
  /** Replace runtime.application() with a no-application runtime. */
  application?: boolean;
  findBySession?: ChatRegistry["findBySession"];
  registryGet?: ChatRegistry["get"];
  openSession?: ChatService["openSession"];
  forkConversation?: ChatService["forkConversation"];
};

/** Build the fake project used by the open-session arms with only what varies. */
export function projectWith(opts: ProjectWithOptions = {}): FakeProject {
  const project = createFakeProject("p1", opts.chats ?? [], {
    ...(opts.catalog === undefined ? {} : { catalog: opts.catalog }),
    ...(opts.consentGranted === undefined ? {} : { consentGranted: opts.consentGranted }),
  });
  if (opts.application === false) {
    Object.assign(project.runtime, { application: () => undefined } satisfies Pick<ProjectRuntime, "application">);
    return project;
  }
  const application = project.runtime.application()!;
  if (opts.findBySession !== undefined || opts.registryGet !== undefined) {
    const patch: Partial<Pick<ChatRegistry, "findBySession" | "get">> = {};
    if (opts.findBySession !== undefined) patch.findBySession = opts.findBySession;
    if (opts.registryGet !== undefined) patch.get = opts.registryGet;
    Object.assign(application.registry, patch);
  }
  if (opts.openSession !== undefined || opts.forkConversation !== undefined) {
    const patch: Partial<Pick<ChatService, "openSession" | "forkConversation">> = {};
    if (opts.openSession !== undefined) patch.openSession = opts.openSession;
    if (opts.forkConversation !== undefined) patch.forkConversation = opts.forkConversation;
    Object.assign(application.service, patch);
  }
  return project;
}
type AgentsAuthorized = Extract<AuthorizedCommand, { command: AgentsAuthorityCommand }>;
type AgentsAuthorityIntent = Extract<AgentsIntent, { command: AgentsAuthorityCommand }>;

type Raised = MessageRaiseCall;
type DiscoveryAuthorized = Parameters<ReturnType<typeof createAgentsDiscoveryHandlers>["handle"]>[0];
type DiscoveryState = AgentsDiscoveryHandlersCtx["state"];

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
  handle(authorized: DiscoveryAuthorized): void;
  flush(): Promise<void>;
};

export const CATALOG: CatalogEntry[] = [{ name: "agent", agentDefinition: { command: "agent", args: [] } }];

export function stateOf(overrides: Partial<DiscoveryState> = {}): DiscoveryState {
  return {
    view: "welcome",
    focusedChatId: "",
    lease: "active",
    browsing: false,
    viewContext: createViewContext(),
    ...overrides,
  };
}

export function registryEntry(chatId: string) {
  return { chatId, agentName: "agent", cwd: "/work", chat: fakeChat({}) };
}

export function harness(options: { projects?: ProjectRuntimes; project?: FakeProject; state?: AgentsDiscoveryHandlersCtx["state"] } = {}): Harness {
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
  const center = createFakeMessageCenter();
  const ctx = {
    deps: { projects: options.projects ?? createFakeProjects(project) },
    agentsSession: session,
    send: message => { sends.push(message); },
    post: message => { posts.push(message); },
    runSafely: (_label, promise) => { work.push(promise); },
    loadOverlays: overlays,
    seenOpenInFlight: seen,
    tabId: "tab-1",
    centerOf: () => center,
    presentLiveChat: (_runtime, _application, chatId) => { presented.push(chatId); },
    postAgents: () => { snapshots += 1; },
    activationPorts: (): ActivationPorts => ({ catalog: () => [], createHostDeps: () => { throw new Error("unused host deps"); }, log: noopLog }),
    ensureFactsSubscribed: () => {},
    ensureAuthSubscribed: () => {},
    log: noopLog,
    titleOf: () => undefined,
    viewportExtras: () => ({}),
    state: options.state ?? stateOf(),
  } satisfies AgentsDiscoveryHandlersCtx;
  return {
    project,
    calls,
    statuses,
    raised: center.raised,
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

export function agentsCommand(
  command: AgentsAuthorityCommand,
  intent: AgentsAuthorityIntent,
): AgentsAuthorized {
  return { command, target: { kind: "project", projectId: "p1" }, intent } as AgentsAuthorized;
}
