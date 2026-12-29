// In-memory standalone channel fixture shared by the elicitation / partial-form
// / clone suites: a thin layer over `startInProcessChannel` that wires one
// catalog entry to a mock-agent host (in-process SDK pair, no child processes),
// tracks opened views, and exposes the prompt/chat conveniences those suites use.
import { client, type ClientConnection, type PromptRequest, type PromptResponse } from "@agentclientprotocol/sdk/unstable";
import { settleUnsupportedBrowserElicitations, type BrowserElicitationSupport } from "../../src/server/standalonePorts.js";
import { registerAgentRequestHandlers, type ClientProfile } from "../../src/connection/connection.js";
import type { HostAggregateDeps } from "../../src/application/chatService.js";
import { registerSessionUpdateListener } from "../../src/protocol/sessionUpdateListener.js";
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import type { ActivationPorts, ProjectRuntime } from "../../src/server/projectTypes.js";
import type { ProjectRuntimes } from "../../src/server/projects.js";
import type { HostMessage, PendingInteractionCard } from "../../src/wire/protocol.js";
import { isAuthIntent, isAuthRequired } from "../../src/util/errors.js";
import { noopLog } from "../../src/util/log.js";
import { createMockAgent, type MockAgent } from "../mocks/agent.js";
import { mockSpawnedAgent } from "./agentFixtures.js";
import { openView as openSocketView, type View } from "./openView.js";
import { testV1Connection } from "./testInitialize.js";
import { settleTicks } from "./ticks.js";
import { disposable } from "./dispose.js";
import { startInProcessChannel } from "./inProcessChannel.js";

export type InMemoryChannelCounts = { spawn: number; prompts: unknown[] };

export type InMemoryPrompt = (
  params: PromptRequest,
  agent: MockAgent,
  counts: InMemoryChannelCounts,
) => PromptResponse | Promise<PromptResponse>;

export type InMemoryChannelOptions = {
  runtimeId: string;
  entry: CatalogEntry;
  clientName: string;
  clientProfile?: ClientProfile;
  support?: BrowserElicitationSupport;
  cloneTicketTtlMs?: number;
  prompt?: InMemoryPrompt;
};

export type InMemoryChannel = {
  projects: ProjectRuntimes;
  origin: string;
  cookie: string;
  ports: ActivationPorts;
  counts: InMemoryChannelCounts;
  cleanup: Array<() => Promise<void>>;
  support?: BrowserElicitationSupport;
  agent(): MockAgent;
  /** Open a tracked view (closed automatically on dispose). */
  openView(): Promise<View>;
  /** Open a tracked view and send its ready ping for `projectId`. */
  present(projectId: string, ticks?: number): Promise<View>;
  /** Select a fresh project directory, grant consent and activate its runtime. */
  startProject(): Promise<{ projectId: string; runtime: ProjectRuntime }>;
  /** Start the entry's conversation in an existing project. */
  startChat(projectId: string): Promise<string>;
  /** Submit one prompt from the native tab and settle. */
  sendPrompt(projectId: string, chatId: string, text: string): Promise<void>;
  dispose(): Promise<void>;
};

export async function startInMemoryChannel(options: InMemoryChannelOptions): Promise<InMemoryChannel> {
  const counts: InMemoryChannelCounts = { spawn: 0, prompts: [] };
  const cleanup: Array<() => Promise<void>> = [];
  const views: View[] = [];
  let current: MockAgent | undefined;
  const promptHandler: InMemoryPrompt = options.prompt ?? ((params, _agent, promptCounts) => {
    promptCounts.prompts.push(params);
    return { stopReason: "end_turn" as const };
  });
  const { runtimeId, entry, clientName, support, cloneTicketTtlMs } = options;

  const inner = await startInProcessChannel({
    runtimeId,
    entries: [entry],
    clientVersion: "0.0.0-test",
    ...(support === undefined ? {} : { support }),
    projectCatalogFor: () => [],
    channelCatalogFor: () => [entry],
    ...(cloneTicketTtlMs === undefined ? {} : { cloneTicketTtlMs }),
    createHostDeps: ({ browserClientProfile }) => {
      const clientProfile = options.clientProfile ?? browserClientProfile;
      const createHostDeps = (): HostAggregateDeps => ({
        spawnAgent: () => {
          counts.spawn++;
          return mockSpawnedAgent();
        },
        createConnection: (_child, hooks) => {
          let agent!: MockAgent;
          agent = createMockAgent({
            prompt: (params) => promptHandler(params, agent, counts),
          });
          current = agent;
          const handlerHooks = support === undefined
            ? hooks
            : settleUnsupportedBrowserElicitations(hooks, noopLog, support);
          const app = registerAgentRequestHandlers(
            registerSessionUpdateListener(client({ name: clientName }), handlerHooks),
            handlerHooks,
          );
          const conn: ClientConnection = app.connect(agent.app);
          return testV1Connection(conn, clientProfile);
        },
        initialize: (peer) => peer.initialize(),
        isAuthIntent,
        isAuthRequired,
        log: noopLog,
      });
      return createHostDeps();
    },
  });

  const openView = async (): Promise<View> => {
    const view = await openSocketView({ origin: inner.origin, cookie: inner.cookie });
    views.push(view);
    return view;
  };

  const dispose = disposable(async () => {
    try {
      for (const view of views.splice(0)) view.close();
      for (const run of cleanup.splice(0).reverse()) await run();
    } finally {
      await inner.dispose();
    }
  });

  return {
    projects: inner.projects,
    origin: inner.origin,
    cookie: inner.cookie,
    ports: inner.ports,
    counts,
    cleanup,
    ...(support === undefined ? {} : { support }),
    agent: () => {
      if (current === undefined) throw new Error("agent not connected");
      return current;
    },
    openView,
    async present(projectId, ticks = 8) {
      const view = await openView();
      view.send({ command: "webview/ready", projectId });
      await settleTicks(ticks);
      return view;
    },
    async startProject() {
      const runtime = await inner.selectProject("acp-channel-proj-");
      runtime.consent.grant(entry.name, entry.agentDefinition);
      runtime.activate(inner.ports);
      return { projectId: runtime.projectId, runtime };
    },
    async startChat(projectId) {
      const runtime = inner.projects.get(projectId)!;
      const outcome = await runtime.application()!.service.startConversation(entry, { cwdDir: runtime.canonicalDir });
      if (outcome.status !== "started") throw new Error(`conversation failed: ${outcome.status}`);
      return outcome.chatId;
    },
    async sendPrompt(projectId, chatId, text) {
      const app = inner.projects.get(projectId)!.application()!;
      const outcome = await app.service.acceptSubmission({
        chatId,
        text,
        actionId: `a-${counts.prompts.length + 1}-${text.length}`,
        draftRevision: 1,
        identity: { runtimeId: projectId, projectId, tabId: "t-native" },
      });
      if (outcome.status === "refused") throw new Error(`submission refused: ${outcome.reason}`);
      await settleTicks(25);
    },
    dispose,
  };
}

export function interactionsOf(view: View): Extract<HostMessage, { t: "interactions" }> {
  const message = view.messages.filter((m): m is Extract<HostMessage, { t: "interactions" }> => m.t === "interactions").at(-1);
  if (!message) throw new Error("no interactions message");
  return message;
}

export type ElicitationCard = Extract<PendingInteractionCard, { kind: "elicitation" }>;

export function elicitationCard(view: View, mode?: string): ElicitationCard | undefined {
  return interactionsOf(view).interactions.find(
    (c): c is ElicitationCard => c.kind === "elicitation" && (mode === undefined || c.mode === mode),
  );
}

export function formCard(view: View): ElicitationCard | undefined {
  return elicitationCard(view, "form");
}

export function settledFor(view: View, interactionId: string) {
  return (interactionsOf(view).settledElicitations ?? []).filter((e) => e.interactionId === interactionId);
}
