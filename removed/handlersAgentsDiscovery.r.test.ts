// Extracted from ./handlersAgentsDiscovery.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E3 (R-1): fake-ctx unit tests for the Agents discovery handler module.
// Every agents command is dispatched through a typed structural session double;
// `openSavedSession`'s refusal arms (unknown project, stale row, unsupported
// via, missing definition, revoked consent) are exercised here because the
// public channel cannot reach them deterministically.


import type { AgentsIntent } from "../src/agentsView/contract.js";
import type { AgentsSession, OpenTarget } from "../src/server/agentsSession.js";
import type { AgentsAuthorityCommand, AuthorizedCommand } from "../src/server/authority/types.js";
import { createAgentsDiscoveryHandlers, type AgentsDiscoveryHandlersCtx } from "../src/server/handlers/agentsDiscovery.js";
import type { ActivationPorts, ProjectRuntimes } from "../src/server/projects.js";
import { createFakeProject, createFakeProjects, type FakeProject } from "./support/fakeRootChannel.js";

type AgentsAuthorized = Extract<AuthorizedCommand, { command: AgentsAuthorityCommand }>;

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

function harness(options: { projects?: ProjectRuntimes; project?: FakeProject } = {}): Harness {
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
  let openTarget: OpenTarget | undefined = { via: "none", label: "label" };
  const session = {
    snapshot: () => ({ rows: [], focusedRowId: null }),
    validatorState: () => ({ agentNames: [], sessionIds: [], sessionRows: [] }),
    recordPosted: () => {},
    openTarget: () => openTarget,
    noteStatus: (agentName: string, text: string) => { statuses.push({ agentName, text }); },
    copyResult: (intent: Extract<AgentsIntent, { command: "agents/copy-result" }>) => { calls.push(`copy:${intent.agentName}`); },
    forget: async (intent: Extract<AgentsIntent, { command: "agents/forget-session" }>) => { calls.push(`forget:${intent.agentName ?? ""}`); },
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
    activationPorts: (): ActivationPorts => ({ catalog: () => [], createHostDeps: () => { throw new Error("unused host deps"); }, log: () => {} }),
    ensureFactsSubscribed: () => {},
    ensureAuthSubscribed: () => {},
    state: { view: "welcome", focusedChatId: "" },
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

describe("agentsDiscovery handlers (8E3)", () => {

  it("rejects a command outside the agents family at compile time", () => {
    const h = harness();
    const foreign: Extract<AuthorizedCommand, { command: "roots/ack" }> = {
      command: "roots/ack",
      target: { kind: "read", projectId: "p1", chatId: "chat-1", revision: 1 },
    };
    // @ts-expect-error roots/ack is not an agents command
    h.handle(foreign);
  });
});
