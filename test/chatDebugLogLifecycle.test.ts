// Debug lifecycle logging, the turn-reset and settle edge cases: a turn in flight at
// close, reconnect or crash logs exactly one "turn ended" line (also after the late
// response), the crash logs the phase transition, an answered elicitation logs one
// settled line, and no submitted value ever reaches a log line.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import type { PromptResponse } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatConnection, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createMockAgent } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { createRecordingLog } from "./support/recordingLog.js";
import { settle, until } from "./support/ticks.js";

function fixture() {
  const rec = createRecordingLog();
  const releases: Array<(response: PromptResponse) => void> = [];
  const mock = createMockAgent({
    prompt: () => new Promise<PromptResponse>((resolve) => { releases.push(resolve); }),
  });
  const connect = connectMockAgent(mock);
  let hooks: ChatHooks | undefined;
  const spawns: ReturnType<typeof fakeSpawned>[] = [];
  const chat = createChatAggregate({
    agentDefinition: { command: "mock", args: [] },
    cwd: "/ws",
    chatId: "chat-e",
    deps: {
      spawnAgent: () => { const spawned = fakeSpawned(); spawns.push(spawned); return spawned; },
      createConnection: (child: ChildProcess, h: ChatHooks): ChatConnection => { hooks = h; return connect(child, h); },
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: isAuthRequired,
      isAuthRequired,
      log: rec.log,
      emit: (_envelope: OutEnvelope) => {},
      onStateChange: () => {},
    },
  });
  const debug = (): string[] => rec.entries.filter((entry) => entry.level === "debug").map((entry) => entry.line);
  const ended = (): string[] => debug().filter((line) => line.includes("turn ended"));
  return { chat, rec, releases, spawns, debug, ended, hooks: () => hooks! };
}

async function startTurn(f: ReturnType<typeof fixture>): Promise<{ turn: Promise<unknown> }> {
  await f.chat.start();
  const turn = f.chat.prompt("mid-turn text").catch(() => undefined);
  await until(() => f.releases.length > 0, "prompt on the wire");
  return { turn };
}

describe("chat debug logging: turn resets and settles", () => {
  it("close mid-turn logs one turn ended (outcome=chat-closed), also after the late response", async () => {
    const f = fixture();
    const { turn } = await startTurn(f);
    await f.chat.close();
    f.releases[0]!({ stopReason: "end_turn" });
    await turn;
    for (let i = 0; i < 5; i += 1) await settle();
    assert.equal(f.ended().length, 1, f.debug().join("\n"));
    assert.match(f.ended()[0]!, /generation=1\].*outcome=chat-closed\) after \d+ms/);
  });

  it("reconnect mid-turn logs one turn ended under the old generation, also after the late response", async () => {
    const f = fixture();
    const { turn } = await startTurn(f);
    await f.chat.reconnect();
    f.releases[0]!({ stopReason: "end_turn" });
    await turn;
    for (let i = 0; i < 5; i += 1) await settle();
    assert.equal(f.ended().length, 1, f.debug().join("\n"));
    assert.match(f.ended()[0]!, /generation=1\].*outcome=reconnect\)/);
    await f.chat.close();
  });

  it("a crash logs ready -> crashed and exactly one turn ended", async () => {
    const f = fixture();
    const { turn } = await startTurn(f);
    f.spawns[0]!.emitCrash({ code: 1, signal: null, stderr: "boom" });
    for (let i = 0; i < 10; i += 1) await settle();
    f.releases[0]!({ stopReason: "end_turn" });
    await turn;
    for (let i = 0; i < 5; i += 1) await settle();
    assert.ok(f.debug().some((line) => /lifecycle \S+ -> crashed/.test(line)), f.debug().join("\n"));
    assert.equal(f.ended().length, 1, f.debug().join("\n"));
    assert.match(f.ended()[0]!, /outcome=process-exited/);
    await f.chat.close();
  });

  it("an answered elicitation logs requested and one settled line, never the submitted values", async () => {
    const f = fixture();
    await f.chat.start();
    const hooks = f.hooks();
    const responses: unknown[] = [];
    hooks.trackAgentRequest("elicit-1", {
      responder: { respond: (r: unknown) => { responses.push(r); }, respondWithError: () => {} },
      cancelledResult: { action: "cancel" },
    });
    hooks.registerInteraction({ kind: "elicitation", requestId: "elicit-1", mode: "form", message: "pick", fields: [], required: [] });
    const card = f.chat.pendingInteractions().find((c) => c.kind === "elicitation");
    assert.ok(card !== undefined);
    assert.equal(f.chat.resolveInteraction(card.interactionId, { action: "accept", content: { name: "DISTINCTIVE-SUBMITTED-VALUE" } }), true);
    assert.equal(f.debug().filter((line) => line.includes("interaction requested (kind=elicitation")).length, 1);
    const settled = f.debug().filter((line) => line.includes("interaction settled"));
    assert.equal(settled.length, 1, settled.join("\n"));
    assert.match(settled[0]!, /kind=elicitation, interactionId=\S+, outcome=accept\)/);
    await f.chat.close();
    assert.equal(f.debug().filter((line) => line.includes("interaction settled")).length, 1, "retirement does not settle it again");
    for (const line of f.rec.lines()) assert.ok(!line.includes("DISTINCTIVE-SUBMITTED-VALUE"), line);
  });

  it("a card still pending at retirement is settled once with outcome=retired", async () => {
    const f = fixture();
    await f.chat.start();
    const hooks = f.hooks();
    hooks.trackAgentRequest("elicit-2", {
      responder: { respond: () => {}, respondWithError: () => {} },
      cancelledResult: { action: "cancel" },
    });
    hooks.registerInteraction({ kind: "elicitation", requestId: "elicit-2", mode: "form", message: "pick", fields: [], required: [] });
    await f.chat.close();
    const settled = f.debug().filter((line) => line.includes("interaction settled"));
    assert.equal(settled.length, 1, settled.join("\n"));
    assert.match(settled[0]!, /outcome=retired/);
  });
});
