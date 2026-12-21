// V7 E: subagents on v2 over the real SDK pair. The fake agent
// (test/support/v2Agent.ts) announces a child on the parent's stream, streams
// the child's own session, asks a child permission and replays a child on
// resume — every frame is the real v2 wire.
//
// Invariants asserted: a child's work state comes from its own state_update;
// a parent cancel is not turned into speculative child cancels and the child's
// idle(cancelled) settles its requests; a direct child cancel sends exactly one
// session/cancel; replayed child state/capabilities are discarded until that
// child's replay_complete, then the post-replay snapshot applies.

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import {
  client as v2Client,
  type ClientApp as V2ClientApp,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatConnection, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import { createV2Peer } from "../src/protocol/v2/peer.js";
import { registerV2ClientHandlers } from "../src/protocol/v2/handlers.js";
import { v2ClientProfile } from "../src/protocol/v2/initialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import { createV2Agent, type V2Agent } from "./support/v2Agent.js";
import type { ChildNode } from "../src/subagents/childNode.js";
import type { TimelineItem } from "../src/timeline/types.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { settle, until } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";


type Fixture = {
  chat: ChatAggregate;
  agent: V2Agent;
  envelopes: OutEnvelope[];
  spawned: ReturnType<typeof fakeSpawned>;
};

function makeFixture(): Fixture {
  const envelopes: OutEnvelope[] = [];
  const spawned = fakeSpawned();
  const agent = createV2Agent();
  const definition: AgentDefinition = { command: "fake", protocol: "v2" };
  const deps = {
    spawnAgent: () => spawned,
    createConnection: (_child: ChildProcess, hooks: ChatHooks): ChatConnection => {
      const app: V2ClientApp = registerV2ClientHandlers(v2Client({ name: "test" }), hooks, { log: noopLog });
      const conn = app.connect(agent.app);
      const peer = createV2Peer(conn, v2ClientProfile("test", "1"), { clientVersion: "1", logLine: () => {} });
      return { peer, close: (error) => conn.close(error) };
    },
    initialize: (peer: AcpPeer): Promise<InitializeResult> => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    log: noopLog,
    emit: (envelope: OutEnvelope) => envelopes.push(envelope),
    onStateChange: () => {},
  };
  const chat = createChatAggregate({ agentDefinition: definition, cwd: "/ws", chatId: "chat-subagents-v2", deps });
  return { chat, agent, envelopes, spawned };
}

const idle = (f: Fixture): boolean => f.chat.state().turn.phase === "idle";
const running = (f: Fixture): boolean => f.chat.state().turn.phase === "running";
const childOf = (f: Fixture): ChildNode => {
  const node = f.chat.childNodes()[0];
  assert.ok(node !== undefined, "one child node");
  return node;
};
const rows = (f: Fixture) => f.chat.subagentTree().groups.flatMap((group) => [
  ...group.rows,
  ...(group.idleRows ?? []),
]);
const childRowsOf = (f: Fixture, sessionId: string) => rows(f).filter((row) => row.sessionId === sessionId);
const childAgentText = (node: ChildNode): string =>
  node.snapshot().items.filter((item) => item.type === "agent").map((item) => item.text).join("");
const childMessages = (node: ChildNode): TimelineItem[] =>
  node.snapshot().items.filter((item) => item.type === "sessionMessage");

/** Answer the single child permission so the "subagents" turn can finish. */
async function allowChildPermission(f: Fixture): Promise<void> {
  await until(() => f.chat.pendingInteractions().length === 1, "child permission card");
  const card = f.chat.pendingInteractions()[0]!;
  assert.equal(card.kind, "permission");
  assert.ok(card.child !== undefined, "the card carries the child owner");
  assert.equal(
    f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }),
    true,
  );
}

describe("subagents on ACP v2 (V7)", () => {
  it("routes an announced child's stream, permission and idle into its own transcript", async () => {
    const f = makeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("subagents");
      await until(() => f.chat.childNodes().length === 1, "child announcement");
      const rootSessionId = f.chat.state().sessionId;
      assert.ok(rootSessionId !== undefined);
      const child = f.agent.childOf(rootSessionId);
      assert.ok(child !== undefined);
      const node = childOf(f);
      assert.equal(node.childSessionId, child.childSessionId);

      await until(() => childAgentText(node).includes("child research"), "child stream");
      assert.equal(
        f.chat.snapshot().items.some((item) => "text" in item && item.text === "child research"),
        false,
        "child content never enters the root transcript",
      );
      await until(() => node.lastWorkState()?.kind === "requires_action", "child requires_action");
      await allowChildPermission(f);
      await until(() => idle(f), "root idle");
      await until(() => node.lastWorkState()?.kind === "idle", "child idle");
      assert.equal(childAgentText(node).includes("child permission answered"), true);

      const row = childRowsOf(f, child.childSessionId)[0];
      assert.ok(row !== undefined, "child row");
      assert.equal(row.workStateTag, "idle");
      assert.match(row.stateLabel ?? "", /finished/);
      assert.equal(row.cancelPermitted, false, "an idle child offers no cancel");
    } finally {
      await f.chat.dispose();
    }
  });

  it("reduces a session_message in both transcripts, labelled by direction", async () => {
    const f = makeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("subagents");
      await until(() => f.chat.childNodes().length === 1, "child");
      const node = childOf(f);
      await until(() => f.chat.snapshot().items.some((item) => item.type === "sessionMessage"), "root directed row");
      const rootRow = f.chat.snapshot().items.find((item) => item.type === "sessionMessage");
      assert.ok(rootRow !== undefined && rootRow.type === "sessionMessage");
      assert.equal(rootRow.label, "To Researcher");
      assert.equal(rootRow.content, "Please investigate");
      await until(() => childMessages(node).length > 0, "child directed row");
      const childRow = childMessages(node)[0]!;
      assert.equal(childRow.type === "sessionMessage" ? childRow.label : undefined, "From Root conversation");
      // The directed message is its own kind: never a user/agent prompt row.
      assert.equal(
        f.chat.snapshot().items.some((item) => item.type === "user" && "text" in item && item.text === "Please investigate"),
        false,
      );
      await allowChildPermission(f);
      await until(() => idle(f), "root idle");
    } finally {
      await f.chat.dispose();
    }
  });

  it("a parent cancel is not fanned out; the child's idle cancelled settles its request", async () => {
    const f = makeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("subagents-parent-cancel");
      await until(() => f.chat.childNodes().length === 1 && f.chat.pendingInteractions().length === 1, "child + request");
      const rootSessionId = f.chat.state().sessionId;
      const child = rootSessionId === undefined ? undefined : f.agent.childOf(rootSessionId);
      assert.ok(child !== undefined);
      const identity = f.chat.turnIdentity();
      assert.equal(identity.status, "active");
      if (identity.status !== "active") return;
      assert.equal(await f.chat.cancelTurn(identity), true);
      await until(() => idle(f), "root idle");
      const node = childOf(f);
      const childState = node.lastWorkState();
      assert.equal(childState?.kind, "idle");
      assert.equal(childState?.kind === "idle" ? childState.stopReason : undefined, "cancelled");
      assert.equal(f.chat.pendingInteractions().length, 0, "the child's request is settled exactly once");
      assert.deepEqual(f.agent.received.cancel, [{ sessionId: rootSessionId }], "no speculative child cancel");
    } finally {
      await f.chat.dispose();
    }
  });

  it("a direct child cancel sends one session/cancel for the child and confirms from its idle", async () => {
    const f = makeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("subagents-hold");
      await until(() => running(f) && f.chat.childNodes().length === 1, "running child");
      const node = childOf(f);
      await until(() => node.lastWorkState()?.kind === "running", "child running");
      const activation = f.chat.cancelChildWork(node.childId);
      assert.equal(activation.kind, "sent");
      await until(() => node.lastWorkState()?.kind === "idle", "child idle");
      const childState = node.lastWorkState();
      assert.equal(childState?.kind === "idle" ? childState.stopReason : undefined, "cancelled");
      assert.equal(childAgentText(node).includes("child stopped"), true);
      await until(() => idle(f), "root idle");
      assert.deepEqual(f.agent.received.cancel, [{ sessionId: node.childSessionId }], "one child-scoped cancel");
    } finally {
      await f.chat.dispose();
    }
  });

  it("discards replayed child state and capabilities until the child's replay_complete, then refreshes them", async () => {
    const f = makeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("subagents");
      await until(() => f.chat.childNodes().length === 1, "child");
      const rootSessionId = f.chat.state().sessionId;
      const child = rootSessionId === undefined ? undefined : f.agent.childOf(rootSessionId);
      assert.ok(child !== undefined);
      await allowChildPermission(f);
      await until(() => idle(f), "first turn idle");
      const node = childOf(f);
      assert.equal(node.lastWorkState()?.kind, "idle");

      // Hold the resume response so the replayed child replay_complete and the
      // current snapshot are both pre-response observations.
      const release = f.agent.holdResume();
      f.spawned.emitCrash({ code: 1, signal: null, stderr: "boom" });
      await until(() => f.chat.state().lifecycle.phase === "crashed", "crash");
      const reconnecting = f.chat.reconnect();
      await until(() => node.snapshot().items.some((item) =>
        item.type === "agent" && item.text === "Replayed child answer"), "replayed child history");
      // The replayed association carried `state: running`; it is historical and
      // must not overwrite the retained work state.
      assert.equal(node.lastWorkState()?.kind, "idle", "replayed child state was discarded");

      release();
      await reconnecting;
      assert.equal(f.chat.state().binding.state, "established");
      await until(() => node.lastWorkState()?.kind === "running", "current child state applied");
      assert.equal(childRowsOf(f, child.childSessionId)[0]?.workStateTag, "running");
      // The current association's capability arrived after the child's own
      // replay_complete; after the successful resume it authorizes a cancel.
      assert.equal(f.chat.cancelChildWork(node.childId).kind, "sent");
    } finally {
      await f.chat.dispose();
    }
  });

});
