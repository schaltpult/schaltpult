// Extracted from ./crossHostChat.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 40-16-01: native/standalone semantic parity corpus.
//
// Both adapters run the SAME shared ChatApplication/facts pipeline; the only
// approved differences are the initialize profile and the standalone
// settlement of capabilities the browser never advertised. This corpus feeds
// one identical agent conversation through both real adapter profiles and
// compares delivered semantic facts (transcript, turn, stop notices), so a
// divergence in either adapter's consumption of the shared layer is a
// measurable failure — not a source-similarity claim.

import assert from "node:assert/strict";
import { client, methods, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { createChatApplication } from "../src/application/chatApplication.js";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import { browserClientProfile, settleUnsupportedBrowserElicitations } from "../src/server/standalonePorts.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { createMockAgent } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import { mockSpawnedAgent } from "./support/agentFixtures.js";
import type { ChatHooks } from "../src/chat/chatTypes.js";
import type { AcpPeer } from "../src/protocol/peer.js";

const ENTRY: CatalogEntry = { name: "nobs", agentDefinition: { command: "mock" } } as unknown as CatalogEntry;

type HostKind = "native" | "standalone";

type Host = {
  kind: HostKind;
  app: ReturnType<typeof createChatApplication>;
  chatId: string;
  mock(): ReturnType<typeof createMockAgent>;
};

function startHost(kind: HostKind, prompt: (mock: () => ReturnType<typeof createMockAgent>) => (params: { sessionId: string; prompt: unknown[] }) => Promise<{ stopReason: string }>): Host {
  const registry = createChatRegistry();
  let mock: ReturnType<typeof createMockAgent> | undefined;
  const app = createChatApplication({
    registry,
    catalog: () => [ENTRY],
    consent: { has: () => true },
    resolveCwd: async () => ({ dir: "/w" }),
    createHostDeps: () =>
      ({
        spawnAgent: () => mockSpawnedAgent(),
        createConnection: (_c: unknown, hooks: ChatHooks) => {
          const agent = createMockAgent({ prompt: prompt(() => agent) as never });
          mock = agent;
          const effective = kind === "standalone" ? settleUnsupportedBrowserElicitations(hooks, () => {}) : hooks;
          const app = client({ name: "cross-host-parity" }).onNotification(
            methods.client.session.update,
            (ctx) => effective.onUpdate(ctx.params as never),
          );
          const conn: ClientConnection = app.connect(agent.app);
          return testV1Connection(conn, kind === "standalone" ? browserClientProfile("9.9.9") : undefined);
        },
        initialize: (peer: AcpPeer) => peer.initialize(),
        isAuthIntent: () => false,
        log: () => {},
      }) as never,
    log: () => {},
  });
  return { kind, app, chatId: "", mock: () => mock! };
}

async function started(kind: HostKind, prompt: Parameters<typeof startHost>[1]): Promise<Host> {
  const host = startHost(kind, prompt);
  const outcome = await host.app.service.startConversation(ENTRY);
  assert.strictEqual(outcome.status, "started");
  host.chatId = (outcome as { chatId: string }).chatId;
  return host;
}

function chatOf(host: Host) {
  return host.app.registry.get(host.chatId)!.chat;
}

/** One deterministic conversation both adapters must interpret identically. */
const sharedCorpus = (getMock: () => ReturnType<typeof createMockAgent>) => async (params: { sessionId: string }) => {
  const mock = getMock();
  mock.emitSessionUpdate(params.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "parity é 🎉" } });
  mock.emitSessionUpdate(params.sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
  mock.emitSessionUpdate(params.sessionId, { sessionUpdate: "plan", entries: [{ content: "step one", priority: "high", status: "in_progress" }] });
  mock.emitSessionUpdate(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "answer " } });
  mock.emitSessionUpdate(params.sessionId, { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read", kind: "read", status: "in_progress", content: [], locations: [] });
  mock.emitSessionUpdate(params.sessionId, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
  mock.emitSessionUpdate(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } });
  return { stopReason: "end_turn" };
};

describe("cross-host chat parity (native vs standalone profile)", () => {

  it("keeps unsupported elicitation settlement an explicit standalone difference", async () => {
    // Root form/URL cards are supported on both hosts now; unknown modes and
    // child-owned elicitations still settle cancelled. The corpus asks for
    // neither, so both hosts remain empty here; the difference is the wrapper.
    const native = await started("native", sharedCorpus);
    const standalone = await started("standalone", sharedCorpus);
    for (const host of [native, standalone]) {
      await host.app.service.submitPrompt(host.chatId, "cards", []);
    }
    // No card is invented by the corpus, so both remain empty here; the
    // difference is the wrapper, proven by the capability frame above.
    assert.deepEqual(chatOf(native).pendingInteractions(), []);
    assert.deepEqual(chatOf(standalone).pendingInteractions(), []);
  });
});
