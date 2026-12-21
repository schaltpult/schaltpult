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
import { noopLog } from "../src/util/log.js";

const ENTRY: CatalogEntry = { name: "demo-agent", agentDefinition: { command: "mock" } } as unknown as CatalogEntry;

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
          const effective = kind === "standalone" ? settleUnsupportedBrowserElicitations(hooks, noopLog) : hooks;
          const app = client({ name: "cross-host-parity" }).onNotification(
            methods.client.session.update,
            (ctx) => effective.onUpdate(ctx.params as never),
          );
          const conn: ClientConnection = app.connect(agent.app);
          return testV1Connection(conn, kind === "standalone" ? browserClientProfile("9.9.9") : undefined);
        },
        initialize: (peer: AcpPeer) => peer.initialize(),
        isAuthIntent: () => false,
        isAuthRequired: () => false,
        log: noopLog,
      }) as never,
    log: noopLog,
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

/** Canonical semantic shape: ids and chat identity are minted per host. */
function canonical(items: readonly unknown[]): unknown[] {
  return JSON.parse(JSON.stringify(items), (key, value) => (key === "id" || key === "chatId" || key === "itemId" || /At(Label)?$/.test(key) ? undefined : value));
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

const refusalCorpus = (getMock: () => ReturnType<typeof createMockAgent>) => async (params: { sessionId: string }) => {
  const mock = getMock();
  mock.emitSessionUpdate(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "no" } });
  return { stopReason: "refusal" };
};

describe("cross-host chat parity (native vs standalone profile)", () => {
  it("advertises the truthful, separately-approved initialize profile on each adapter", async () => {
    const native = await started("native", sharedCorpus);
    await native.app.service.submitPrompt(native.chatId, "profile", []);
    const standalone = await started("standalone", sharedCorpus);
    await standalone.app.service.submitPrompt(standalone.chatId, "profile", []);

    const nativeInit = native.mock().received.initialize[0]! as { clientInfo: { name: string }; clientCapabilities: Record<string, unknown> };
    const webInit = standalone.mock().received.initialize[0]! as { clientInfo: { name: string }; clientCapabilities: Record<string, unknown> };
    assert.equal(nativeInit.clientInfo.name, "vscode-schaltpult");
    assert.deepEqual(nativeInit.clientCapabilities.elicitation, { form: {}, url: {} });
    assert.ok("auth" in nativeInit.clientCapabilities && "subagents" in nativeInit.clientCapabilities);
    assert.equal(webInit.clientInfo.name, "schaltpult-standalone-webapp");
    // 43-06/56-15: the browser advertises both delivered elicitation modes
    // together and the subagents capability after the Phase 56 gates.
    assert.deepEqual(webInit.clientCapabilities.elicitation, { form: {}, url: {} });
    assert.deepEqual(webInit.clientCapabilities.subagents, {});
    // The SDK may serialize an absent auth block as all-false defaults; it
    // must never claim terminal auth.
    assert.ok(!webInit.clientCapabilities.auth || (webInit.clientCapabilities.auth as { terminal?: boolean }).terminal !== true);
  });

  it("delivers the same semantic transcript and turn outcome through both adapters", async () => {
    const native = await started("native", sharedCorpus);
    const standalone = await started("standalone", sharedCorpus);
    await native.app.service.submitPrompt(native.chatId, "corpus", []);
    await standalone.app.service.submitPrompt(standalone.chatId, "corpus", []);

    const nativeSnapshot = native.app.registry.get(native.chatId)!.chat.snapshot();
    const webSnapshot = standalone.app.registry.get(standalone.chatId)!.chat.snapshot();
    assert.deepEqual(canonical(webSnapshot.items), canonical(nativeSnapshot.items));
    assert.deepEqual(
      { phase: chatOf(standalone).state().turn.phase, lifecycle: chatOf(standalone).state().lifecycle.phase },
      { phase: chatOf(native).state().turn.phase, lifecycle: chatOf(native).state().lifecycle.phase },
    );
    // The shared reducer produced real semantic rows, not an empty match.
    assert.ok(nativeSnapshot.items.some((item) => item.type === "thought"), "corpus must contain a thought row");
    assert.ok(nativeSnapshot.items.some((item) => item.type === "tool"), "corpus must contain a tool row");
  });

  it("maps the same stop reason to the same host notice in both adapters", async () => {
    const native = await started("native", refusalCorpus);
    const standalone = await started("standalone", refusalCorpus);
    await native.app.service.submitPrompt(native.chatId, "refuse", []);
    await standalone.app.service.submitPrompt(standalone.chatId, "refuse", []);

    const nativeItems = canonical(native.app.registry.get(native.chatId)!.chat.snapshot().items);
    const webItems = canonical(standalone.app.registry.get(standalone.chatId)!.chat.snapshot().items);
    assert.deepEqual(webItems, nativeItems);
    const notices = (nativeItems as { kind?: string; type?: string; text?: string }[]).filter((item) => item.kind === "notice" || item.type === "notice");
    assert.ok(notices.length > 0, "a refusal must settle with a shared host notice");
  });
});
