// A subagent's request takes the same path as the chat's own: same rules, with
// the subagent's working directory.

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client as v2Client } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatHooks } from "../src/chat/chatTypes.js";
import { createPermissionRules } from "../src/chat/permissionRules.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { ScopeRequest } from "../src/chat/permissionScope.js";
import { registerV2ClientHandlers } from "../src/protocol/v2/handlers.js";
import { v2ClientProfile } from "../src/protocol/v2/initialize.js";
import { createV2Peer } from "../src/protocol/v2/peer.js";
import { isAuthRequired } from "../src/util/errors.js";
import { noopLog } from "../src/util/log.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { until } from "./support/ticks.js";
import { createV2Agent } from "./support/v2Agent.js";

describe("always-allow rules for subagents", () => {
  let project = "";
  beforeEach(() => { project = realpathSync(mkdtempSync(join(tmpdir(), "permission-child-"))); });
  afterEach(() => rmSync(project, { recursive: true, force: true }));

  async function childAsks(command: string, setting: "ask" | "allowAll" = "ask") {
    const agent = createV2Agent();
    const definition: AgentDefinition = { command: "fake", protocol: "v2" };
    let document: unknown;
    const rules = createPermissionRules({ load: () => document, save: async next => { document = next; } }, noopLog);
    const inner = rules.forChat("p", "fake");
    const facts = { kind: "execute", tool: undefined, rawInput: { command: "make" }, locations: undefined };
    await rules.add("p", inner.draft(definition, { facts, directory: project, cwd: project })!);
    const requests: ScopeRequest[] = [];
    const chat = createChatAggregate({
      agentDefinition: definition, cwd: project, chatId: "chat-child-rule",
      deps: {
        spawnAgent: () => fakeSpawned(),
        createConnection: (_child: ChildProcess, hooks: ChatHooks) => {
          // The frame as the agent sent it; the fake agent is in this process.
          const app = registerV2ClientHandlers(v2Client({ name: "test" }), hooks, { log: noopLog }, {}, () => ({ subject: { type: "command", command, toolCallId: "t" } }));
          const conn = app.connect(agent.app);
          return { peer: createV2Peer(conn, v2ClientProfile("test", "1"), { clientVersion: "1", logLine: () => {} }), close: (error?: Error) => conn.close(error) };
        },
        initialize: peer => peer.initialize(),
        isAuthIntent: isAuthRequired, isAuthRequired, log: noopLog,
        emit: () => {}, onStateChange: () => {},
        autoApproveSetting: () => setting === "ask" ? { mode: "ask" } : { mode: "allowAll", layer: "global" },
        permissionRules: { draft: (agentDefinition, request) => { requests.push(request); return inner.draft(agentDefinition, request); }, allows: inner.allows },
      },
    });
    await chat.start();
    await chat.prompt("please subagents");
    return { chat, requests };
  }

  it("answers a request a rule covers and asks for another", async () => {
    const covered = await childAsks("make");
    try {
      await until(() => covered.chat.state().turn.phase === "idle" && covered.requests.length === 1);
      assert.deepEqual({ directory: covered.requests[0]!.directory, cwd: covered.requests[0]!.cwd }, { directory: project, cwd: project });
      assert.equal(covered.chat.pendingInteractions().length, 0);
    } finally { await covered.chat.dispose(); }
    const other = await childAsks("make install");
    try {
      await until(() => other.chat.pendingInteractions().length === 1);
      const [card] = other.chat.pendingInteractions();
      assert.ok(card?.kind === "permission" && card.child !== undefined);
      assert.ok(card.rule?.offer.lines.includes("Command: make install"));
      assert.ok(!("facts" in card), "the raw frame does not stay on the card");
    } finally { await other.chat.dispose(); }
  });
});
