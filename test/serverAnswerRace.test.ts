// 48-15 (TAB-04/TAB-05): two connections racing one root answer. Exactly one
// answer commits; both receive the same immutable settled audit; the losing
// connection gets exactly one `Answered in another tab:` notice and the winner
// gets none. Late/repeated answers are inert. Partial-form values die with
// their request in EVERY connection — not only the focused one — and are
// cleared when the chat stops.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { createViewChannel } from "../src/server/channel.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import { createProjectMessageCenters } from "../src/server/messageCenters.js";
import { createMemoryDismissalStore } from "./support/memoryDismissals.js";
import { tabNoticeChatId } from "../src/messages/tabMessages.js";
import { createProjectRuntimes, type ProjectRuntimes } from "../src/server/projects.js";
import type { ActivationPorts } from "../src/server/projectTypes.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import { registerAgentRequestHandlers } from "../src/connection/connection.js";
import type { HostAggregateDeps } from "../src/application/chatService.js";
import { createMockAgent, type MockAgent } from "./mocks/agent.js";
import { openView, type View } from "./support/openView.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import { registerSessionUpdateListener } from "../src/protocol/sessionUpdateListener.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import type { HostMessage, PendingInteractionCard } from "../src/wire/protocol.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { mockSpawnedAgent } from "./support/agentFixtures.js";
import { noopLog } from "../src/util/log.js";


const ENTRY = { name: "race", agentDefinition: { command: "mock" } } as unknown as CatalogEntry;

const CLIENT_PROFILE = {
  clientInfo: { name: "acp-answer-race-test", version: "0.0.0-test" },
  clientCapabilities: { elicitation: { form: {}, url: {} } },
};

type Fixture = {
  projects: ProjectRuntimes;
  origin: string;
  cookie: string;
  ports: ActivationPorts;
  /** Agent-observed answers, one line per settled request. */
  answers: string[];
  counts: { spawn: number; prompts: number };
  dispose(): Promise<void>;
};

function settle(ticks = 10): Promise<void> {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i++) p = p.then(() => new Promise<void>(resolve => setImmediate(resolve)));
  return p;
}

async function fixture(): Promise<Fixture> {
  const auth = createRuntimeAuthorization();
  const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
  const projects = createProjectRuntimes(createProjectCatalog({ stateDir: await mkdtemp(join(tmpdir(), "acp-race-catalog-")), log: noopLog }));
  const answers: string[] = [];
  const counts = { spawn: 0, prompts: 0 };
  let current: MockAgent | undefined;

  const basePorts = createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" });
  const createHostDeps = (): HostAggregateDeps => ({
    spawnAgent: () => {
      counts.spawn++;
      return mockSpawnedAgent();
    },
    createConnection: (_child: unknown, hooks: Parameters<typeof registerAgentRequestHandlers>[1]) => {
      const agent = createMockAgent({
        prompt: async params => {
          counts.prompts++;
          const text = params.prompt
            .filter((block): block is { type: "text"; text: string } => block.type === "text")
            .map(block => block.text)
            .join(" ");
          if (text.includes("permission")) {
            void agent.requestPermission({
              sessionId: params.sessionId,
              toolCall: { toolCallId: "race-tool", title: "Race tool" },
              options: [
                { optionId: "allow", name: "Allow", kind: "allow_once" },
                { optionId: "reject", name: "Reject", kind: "reject_once" },
              ],
            }).then(answer => { answers.push(`permission-answer:${answer.outcome.outcome}`); }).catch(() => {});
          } else if (text.includes("form")) {
            void agent.elicitationCreate({
              sessionId: params.sessionId,
              mode: "form",
              message: "Race form",
              requestedSchema: {
                type: "object",
                properties: { note: { type: "string", title: "Note" } },
                required: ["note"],
              },
            } as never).then(answer => { answers.push(`elicitation-answer:${JSON.stringify(answer)}`); }).catch(() => {});
          }
          return { stopReason: "end_turn" as const };
        },
      });
      current = agent;
      const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "answer-race-test" }), hooks), hooks);
      const conn: ClientConnection = app.connect(agent.app);
      return testV1Connection(conn, CLIENT_PROFILE);
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent,
    isAuthRequired,
    log: noopLog,
  });
  const ports: ActivationPorts = { catalog: () => [ENTRY], createHostDeps: () => createHostDeps(), log: noopLog };

  const server = createServer() as Server;
  const projectEvents = createProjectEvents();
  const messages = createProjectMessageCenters({ projectEvents, dismissals: createMemoryDismissalStore() });
  const channel = createViewChannel(server, auth, {
    projects,
    ports: { ...basePorts, createHostDeps: () => createHostDeps() },
    runtimeId: "answer-race-runtime",
    catalogFor: () => [ENTRY],
    saveAgentDefinition: async () => ({ ok: false, reason: "invalid", scope: "global", entryRevision: null, revision: null, current: null }),
    removeAgentDefinition: async () => ({ ok: false, reason: "invalid", scope: "global", entryRevision: null, revision: null, current: null }),
    snapshotFor: async () => [],
    projectEvents,
    messages,
    log: noopLog,
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    projects,
    origin,
    cookie,
    ports,
    answers,
    counts,
    dispose: async () => {
      channel.dispose();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

function interactionsOf(view: View): Extract<HostMessage, { t: "interactions" }> {
  const message = view.messages.filter((m): m is Extract<HostMessage, { t: "interactions" }> => m.t === "interactions").at(-1);
  if (!message) throw new Error("no interactions message");
  return message;
}

function interactionsCount(view: View): number {
  return view.messages.filter(message => message.t === "interactions").length;
}

function permissionCard(view: View): Extract<PendingInteractionCard, { kind: "permission" }> | undefined {
  return interactionsOf(view).interactions.find(
    (card): card is Extract<PendingInteractionCard, { kind: "permission" }> => card.kind === "permission",
  );
}

function formCard(view: View): Extract<PendingInteractionCard, { kind: "elicitation" }> | undefined {
  return interactionsOf(view).interactions.find(
    (card): card is Extract<PendingInteractionCard, { kind: "elicitation" }> => card.kind === "elicitation" && card.mode === "form",
  );
}

function answeredNotices(view: View): Extract<HostMessage, { t: "message/set" }>[] {
  return view.messages.filter((message): message is Extract<HostMessage, { t: "message/set" }> =>
    message.t === "message/set" && message.message.code === "tab.answered");
}

async function startChat(fx: Fixture): Promise<{ projectId: string; chatId: string }> {
  const selection = await fx.projects.select(await realpath(await mkdtemp(join(tmpdir(), "acp-race-proj-"))));
  if (!selection.ok) throw new Error(`selection failed: ${selection.reason}`);
  const runtime = fx.projects.get(selection.projectId)!;
  runtime.consent.grant(ENTRY.name, ENTRY.agentDefinition);
  runtime.activate(fx.ports);
  const outcome = await fx.projects.get(selection.projectId)!.application()!.service.startConversation(ENTRY, { cwdDir: runtime.canonicalDir });
  if (outcome.status !== "started") throw new Error(`conversation failed: ${outcome.status}`);
  return { projectId: runtime.projectId, chatId: outcome.chatId };
}

async function startSecondChat(fx: Fixture, projectId: string): Promise<string> {
  const runtime = fx.projects.get(projectId)!;
  const outcome = await runtime.application()!.service.startConversation(ENTRY, { cwdDir: runtime.canonicalDir });
  if (outcome.status !== "started") throw new Error(`second conversation failed: ${outcome.status}`);
  return outcome.chatId;
}

async function sendPrompt(fx: Fixture, projectId: string, chatId: string, text: string): Promise<void> {
  const app = fx.projects.get(projectId)!.application()!;
  const outcome = await app.service.acceptSubmission({
    chatId,
    text,
    actionId: `a-${fx.counts.prompts + 1}-${text.length}`,
    draftRevision: 1,
    identity: { runtimeId: projectId, projectId, tabId: "t-native" },
  });
  if (outcome.status === "refused") throw new Error(`submission refused: ${outcome.reason}`);
  await settle(25);
}

async function present(fx: Fixture, projectId: string): Promise<View> {
  const view = await openView(fx);
  view.send({ command: "webview/ready", projectId });
  await settle(10);
  return view;
}

describe("server answer race: exactly-once settlement and losing-tab outcome", function () {
  this.timeout(15_000);

  it("two connections answering one pending permission settle once with one truthful loser notice", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      const a = await present(fx, projectId);
      const b = await present(fx, projectId);
      await sendPrompt(fx, projectId, chatId, "permission please");

      const card = permissionCard(a);
      assert.ok(card, "one pending permission is presented");
      assert.ok(permissionCard(b), "the same card reaches the other connection");
      const generation = interactionsOf(a).generation ?? 0;
      assert.equal(fx.answers.length, 0, "no answer before the race");

      const envelope = {
        command: "chat/permission-answer",
        projectId,
        chatId,
        requestId: card!.requestId,
        generation,
        interactionId: card!.interactionId,
        optionId: "allow",
      };
      // Both answer within the same event-loop turn.
      a.send(envelope);
      b.send(envelope);
      await settle(20);

      assert.deepEqual(fx.answers, ["permission-answer:selected"], "the agent settled exactly once");
      const settledA = interactionsOf(a).settled ?? [];
      const settledB = interactionsOf(b).settled ?? [];
      assert.deepEqual(settledA, settledB, "every connection receives the same settled audit");
      assert.equal(settledA.filter(record => record.interactionId === card!.interactionId).length, 1, "one settled record");

      const noticesA = answeredNotices(a);
      const noticesB = answeredNotices(b);
      assert.equal(noticesA.length + noticesB.length, 1, "exactly one losing tab is told");
      const loser = noticesA.length === 1 ? a : b;
      assert.equal(answeredNotices(loser).length, 1);
      assert.equal(tabNoticeChatId(answeredNotices(loser)[0]!.message.key), chatId);
      assert.match(answeredNotices(loser)[0]!.message.text, /^Answered in another tab: .+\.$/, "the notice carries the shared title");

      // Replaying both frames after settlement is inert: no second marker, no
      // second notice, no new interactions frame.
      const framesA = interactionsCount(a);
      const framesB = interactionsCount(b);
      a.send(envelope);
      b.send(envelope);
      await settle(20);
      assert.deepEqual(fx.answers, ["permission-answer:selected"], "a replay never answers a second time");
      assert.equal(answeredNotices(a).length + answeredNotices(b).length, 1, "a replay never adds a notice");
      assert.equal(interactionsCount(a), framesA, "a replay pushes no new interactions frame to A");
      assert.equal(interactionsCount(b), framesB, "a replay pushes no new interactions frame to B");

      a.close();
      b.close();
    } finally {
      await fx.dispose();
    }
  });

  it("prunes a non-focused connection's partial values when another tab settles the card", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      const a = await present(fx, projectId);
      const b = await present(fx, projectId);
      await sendPrompt(fx, projectId, chatId, "form please");
      const card = formCard(a);
      assert.ok(card, "one pending form is presented");
      const generation = interactionsOf(a).generation ?? 0;

      // B types into the shared card, then looks at another root.
      b.send({ command: "chat/partial-form", projectId, chatId, interactionId: card!.interactionId, values: { note: "typed-in-b" } });
      await settle(10);
      const secondChatId = await startSecondChat(fx, projectId);
      await settle(10);
      b.send({ command: "overview/activate", projectId, chatId: secondChatId });
      await settle(12);

      // A settles the card while B is focused on the other root.
      a.send({ command: "chat/elicitation-answer", projectId, chatId, requestId: card!.requestId, generation, interactionId: card!.interactionId, action: "accept", content: { note: "from-a" } });
      await settle(20);
      assert.equal(fx.answers.length, 1, "exactly one elicitation answer reached the agent");

      // Re-presenting the root to B carries no partial value for the card.
      b.send({ command: "overview/activate", projectId, chatId });
      await settle(12);
      assert.equal(interactionsOf(b).partialForms?.[card!.interactionId], undefined, "the settled card keeps no value in the non-focused connection");

      a.close();
      b.close();
    } finally {
      await fx.dispose();
    }
  });

  it("clears a connection's partial values when the chat stops", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      const view = await present(fx, projectId);
      await sendPrompt(fx, projectId, chatId, "form please");
      const card = formCard(view);
      assert.ok(card);
      view.send({ command: "chat/partial-form", projectId, chatId, interactionId: card!.interactionId, values: { note: "typed-before-stop" } });
      await settle(10);

      // The stopping fact the stop transaction publishes before retirement.
      const application = fx.projects.get(projectId)!.application()!;
      application.facts.notifyStop(chatId, application.registry.get(chatId)!.chat.snapshot());
      await settle(12);

      view.send({ command: "overview/activate", projectId, chatId });
      await settle(12);
      assert.equal(interactionsOf(view).partialForms?.[card!.interactionId], undefined, "a stopped chat keeps no partial value in this connection");
      view.close();
    } finally {
      await fx.dispose();
    }
  });

  it("refuses a partial-form post that races the settlement of its card", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      const a = await present(fx, projectId);
      const b = await present(fx, projectId);
      await sendPrompt(fx, projectId, chatId, "form please");
      const card = formCard(a);
      assert.ok(card);
      const generation = interactionsOf(a).generation ?? 0;

      a.send({ command: "chat/elicitation-answer", projectId, chatId, requestId: card!.requestId, generation, interactionId: card!.interactionId, action: "accept", content: { note: "from-a" } });
      b.send({ command: "chat/partial-form", projectId, chatId, interactionId: card!.interactionId, values: { note: "raced" } });
      await settle(20);

      assert.equal(fx.answers.length, 1, "the card settled exactly once");
      assert.equal(formCard(a), undefined, "the settled form is gone from the transcript surface");

      // Re-presenting the settled chat stores no value for the dead card.
      b.send({ command: "overview/activate", projectId, chatId });
      await settle(12);
      assert.equal(interactionsOf(b).partialForms?.[card!.interactionId], undefined, "the raced value was never stored");

      a.close();
      b.close();
    } finally {
      await fx.dispose();
    }
  });
});
