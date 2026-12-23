// V6 E: display terminals and item cancel over the real v2 SDK. The fake agent
// (test/support/v2Agent.ts) streams a command as an agent-owned terminal, then
// a cancellable terminal and tool call; the aggregate resolves a row's live
// cancel target from the entity state and refuses once it was withdrawn.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import {
  client as v2Client,
  type ClientApp as V2ClientApp,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import { createV2Peer } from "../src/protocol/v2/peer.js";
import { registerV2ClientHandlers } from "../src/protocol/v2/handlers.js";
import { v2ClientProfile } from "../src/protocol/v2/initialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import { createV2Agent, type V2Agent } from "./support/v2Agent.js";
import type { TimelineItem, ToolItem } from "../src/timeline/types.js";
import type { BackgroundItemView } from "../src/wire/protocol.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { settle, until } from "./support/ticks.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


type Fixture = {
  chat: ChatAggregate;
  agent: V2Agent;
  envelopes: OutEnvelope[];
  logs: string[];
  /** The background work of every published state. */
  published: (readonly BackgroundItemView[])[];
};

function makeFixture(): Fixture {
  const envelopes: OutEnvelope[] = [];
  const logs: string[] = [];
  const published: Fixture["published"] = [];
  const agent = createV2Agent();
  const definition: AgentDefinition = { command: "fake", protocol: "v2" };
  const deps = {
    spawnAgent: () => fakeSpawned(),
    createConnection: (_child: ChildProcess, hooks: ChatHooks): { peer: AcpPeer; close(error?: Error): void } => {
      const app: V2ClientApp = registerV2ClientHandlers(v2Client({ name: "test" }), hooks, { log: noopLog });
      const conn = app.connect(agent.app);
      const peer = createV2Peer(conn, v2ClientProfile("test", "1"), { clientVersion: "1", logLine: () => {} });
      return { peer, close: (error) => conn.close(error) };
    },
    initialize: (peer: AcpPeer): Promise<InitializeResult> => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    log: collectLog((line) => logs.push(line)),
    emit: (envelope: OutEnvelope) => envelopes.push(envelope),
    onStateChange: (state: { background?: readonly BackgroundItemView[] }) => { published.push(state.background ?? []); },
  };
  const chat = createChatAggregate({ agentDefinition: definition, cwd: "/ws", chatId: "chat-v2-term", deps });
  return { chat, agent, envelopes, logs, published };
}

const rows = (fixture: Fixture): TimelineItem[] => fixture.chat.snapshot().items;
const tools = (fixture: Fixture): ToolItem[] =>
  rows(fixture).filter((item): item is ToolItem => item.type === "tool");
const toolByTitle = (fixture: Fixture, title: string): ToolItem | undefined =>
  tools(fixture).find((item) => item.title === title);
const notices = (fixture: Fixture) =>
  rows(fixture).filter((item) => item.type === "notice") as Array<{ text: string; tone?: string }>;
const idle = (fixture: Fixture) => fixture.chat.state().turn.phase === "idle";

describe("v2 display terminals and item cancel (V6)", () => {
  it("streams a command as a display terminal and reports its exit", async () => {
    const f = makeFixture();
    await f.chat.start();
    await f.chat.prompt("please terminal");
    await until(() => idle(f) && toolByTitle(f, "Run tests") !== undefined);
    const item = toolByTitle(f, "Run tests")!;
    assert.equal(item.status, "done");
    assert.equal(item.terminals?.length, 1);
    const view = item.terminals![0]!;
    assert.equal(view.terminalId, "term-1");
    assert.equal(view.command, "cargo test");
    assert.equal(view.cwd, "/workspace/project");
    // ANSI colours, the OSC title and the CR progress rewrite never reach the
    // transcript; the live chunks and the exit state do.
    assert.equal(view.text, "running 2 tests\ntest one ok\nprogress 100%\n");
    assert.equal(view.status, "exited");
    assert.equal(view.statusLabel, "Exited with code 0");
    assert.equal(view.canCancel, false);
    assert.ok(
      f.envelopes.some((envelope) => envelope.op.kind === "patch" && (envelope.op as { id?: string }).id === item.id),
      "terminal chunks patched the referencing tool row",
    );
    await f.chat.dispose();
  });

  it("stops a cancellable terminal and waits for the agent's signal report", async () => {
    const f = makeFixture();
    await f.chat.start();
    await f.chat.prompt("please terminal-cancel");
    const active = (): ToolItem | undefined => {
      const item = toolByTitle(f, "Run a long command");
      return item !== undefined && item.terminals?.[0]?.canCancel === true ? item : undefined;
    };
    await until(() => active() !== undefined);
    const item = active()!;
    const result = await f.chat.cancelItem(item.id);
    assert.deepEqual(result, { ok: true });
    await until(() => f.agent.received.terminalCancel.length === 1);
    assert.deepEqual(
      { sessionId: f.agent.received.terminalCancel[0]!.sessionId, terminalId: f.agent.received.terminalCancel[0]!.terminalId },
      { sessionId: "v2-session-1", terminalId: "term-cancel" },
    );
    await until(() => toolByTitle(f, "Run a long command")?.terminals?.[0]?.status === "exited");
    const view = toolByTitle(f, "Run a long command")!.terminals![0]!;
    assert.equal(view.statusLabel, "Exited with signal SIGTERM");
    assert.equal(view.signal, "SIGTERM");
    assert.equal(view.canCancel, false);
    assert.equal(view.text, "working...\n", "the snapshot survived cancellation");

    // The marker was withdrawn: the same click is now refused without a
    // second wire request, and the refusal is visible.
    const refused = await f.chat.cancelItem(item.id);
    assert.equal(refused.ok, false);
    assert.equal(f.agent.received.terminalCancel.length, 1, "nothing was sent");
    assert.ok(notices(f).some((notice) => notice.text === "This item can no longer be stopped."));
    await f.chat.dispose();
  });

  it("stops one advertised tool call without touching the turn", async () => {
    const f = makeFixture();
    await f.chat.start();
    await f.chat.prompt("please tool-cancel");
    const active = (): ToolItem | undefined => {
      const item = toolByTitle(f, "Hold a tool call");
      return item !== undefined && item.canCancel === true ? item : undefined;
    };
    await until(() => active() !== undefined);
    const item = active()!;
    assert.equal(toolByTitle(f, "Hold a tool call")!.terminals, undefined);
    assert.deepEqual(await f.chat.cancelItem(item.id), { ok: true });
    await until(() => f.agent.received.toolCancel.length === 1);
    assert.deepEqual(
      { sessionId: f.agent.received.toolCancel[0]!.sessionId, toolCallId: f.agent.received.toolCancel[0]!.toolCallId },
      { sessionId: "v2-session-1", toolCallId: "tool-held" },
    );
    await until(() => toolByTitle(f, "Hold a tool call")?.status === "cancel-requested");
    assert.equal(toolByTitle(f, "Hold a tool call")!.canCancel, undefined);

    const refused = await f.chat.cancelItem(item.id);
    assert.equal(refused.ok, false);
    assert.equal(f.agent.received.toolCancel.length, 1, "a final tool call is never cancelled twice");
    await f.chat.dispose();
  });

  it("refuses an unknown row without sending anything", async () => {
    const f = makeFixture();
    await f.chat.start();
    await f.chat.prompt("please terminal");
    await until(() => idle(f) && toolByTitle(f, "Run tests") !== undefined);
    const before = f.agent.received.terminalCancel.length;
    const result = await f.chat.cancelItem("tool-does-not-exist");
    assert.equal(result.ok, false);
    assert.equal(f.agent.received.terminalCancel.length, before);
    assert.ok(notices(f).some((notice) => notice.tone === "warning"));
    assert.ok(f.logs.every((line) => !line.includes("item cancel failed")), "no wire attempt was logged");
    await f.chat.dispose();
  });

  it("lists background work with names, stops one item at a time, and ends empty", async () => {
    const f = makeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("please background-list");
      await until(() => idle(f) && f.chat.state().background.length === 2);
      const [server, watch] = f.chat.state().background;
      assert.deepEqual([server!.label, server!.status, server!.detail, server!.canStop], ["npm run dev", "Running", "/workspace/project", true]);
      assert.deepEqual([watch!.label, watch!.status, watch!.canStop], ["Watch deploy logs", "Waiting", true]);
      assert.deepEqual(f.published.at(-1), f.chat.state().background, "the published state carries the same rows");
      assert.deepEqual(await f.chat.cancelItem(server!.rowId!), { ok: true });
      await until(() => f.chat.state().background.length === 1);
      assert.deepEqual(await f.chat.cancelItem(watch!.rowId!), { ok: true });
      await until(() => f.chat.state().background.length === 0);
      assert.deepEqual(f.published.at(-1), []);
      assert.equal(f.agent.received.terminalCancel.length, 1);
      assert.equal(f.agent.received.toolCancel.length, 1);
    } finally {
      await f.chat.dispose();
    }
  });

  it("clears the background list when a reconnect starts a new process", async () => {
    const f = makeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("please background-list");
      await until(() => idle(f) && f.chat.state().background.length === 2);
      const release = f.agent.holdResume();
      const reconnecting = f.chat.reconnect();
      try {
        await until(() => f.agent.received.resume.length === 1);
        assert.deepEqual(f.chat.state().background, []);
        assert.deepEqual(f.published.at(-1), []);
      } finally {
        release();
      }
      await reconnecting;
    } finally {
      await f.chat.dispose();
    }
  });
});
