// 54-02 Task 2: real-WebSocket dispatch of captured bodies. Every frame is
// derived from a live ToolItem; text leaves the store only through an
// owner-bound handle resolve over the owning connection.

import assert from "node:assert/strict";
import * as fsp from "node:fs/promises";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";

import { registerAgentRequestHandlers } from "../src/connection/connection.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import type { ActivationPorts } from "../src/server/projectTypes.js";
import { createCapturedBodyStore, type CapturedBodyStore } from "../src/host/capturedBodyStore.js";
import type { ProjectFilesIo } from "../src/files/projectFiles.js";
import type { HostAggregateDeps } from "../src/application/chatService.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { registerSessionUpdateListener } from "../src/protocol/sessionUpdateListener.js";
import { testV1Connection } from "./support/testInitialize.js";
import { createMockAgent, type MockAgent } from "./mocks/agent.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { mockSpawnedAgent, catalogEntry } from "./support/agentFixtures.js";
import { noopLog } from "../src/util/log.js";
import { delay, settleTicks } from "./support/ticks.js";
import { connectClient, type WsClient } from "./support/wsClient.js";
import { startInProcessChannel } from "./support/inProcessChannel.js";


const ENTRY = catalogEntry("captured-agent");
const CAPTURED_OLD = "const old = 1;";
const CAPTURED_NEW = "const changed = 2;";
const CAPTURED_INPUT = '{"path":"src/a.ts"}';
const CAPTURED_OUTPUT = "captured output";

type Frame = Record<string, unknown>;

type Fixture = {
  projectId: string;
  chatId: string;
  frames: Frame[];
  mintCount(): number;
  fileOpens(): number;
  waitFor(predicate: (frame: Frame) => boolean): Promise<Frame>;
  send(envelope: Record<string, unknown>): void;
  connect(): Promise<{ send(envelope: Record<string, unknown>): void; frames: Frame[]; tabId: string; close(): void }>;
  coalesceStore(): CapturedBodyStore;
  manifest(): Promise<unknown>;
  close(): Promise<void>;
};

async function startCapturedServer(captured: { oldText?: string | null; newText?: string } = {}): Promise<Fixture> {
  let opens = 0;
  const filesIo: ProjectFilesIo = {
    open: async (candidate, flags) => { opens += 1; return fsp.open(candidate, flags); },
    lstat: fsp.lstat,
    realpath: fsp.realpath,
    stat: fsp.stat,
    readdir: fsp.readdir,
  };
  // Test seam: the real store plus a mint counter. The deadline proves zero
  // mints on every refusal path without inspecting internal state.
  let mints = 0;
  const store: CapturedBodyStore = createCapturedBodyStore({
    randomId: (() => { let n = 0; return () => `handle-${++n}`; })(),
  });
  const counted: CapturedBodyStore = {
    mint: (owner, body) => { mints += 1; return store.mint(owner, body); },
    resolve: (handle, owner) => store.resolve(handle, owner),
    dropConnection: (tabId) => store.dropConnection(tabId),
  };
  let current: MockAgent | undefined;
  const channel = await startInProcessChannel({
    runtimeId: "captured-runtime",
    entries: [ENTRY],
    projectCatalogFor: () => [],
    channelCatalogFor: () => [ENTRY],
    filesIo,
    capturedBodyStore: counted,
    createHostDeps: (): HostAggregateDeps => ({
      spawnAgent: () => mockSpawnedAgent(),
      createConnection: (_child: unknown, hooks: Parameters<typeof registerAgentRequestHandlers>[1]) => {
        const agent = createMockAgent({
          prompt: async (params) => {
            agent.emitSessionUpdate(params.sessionId, {
              sessionUpdate: "tool_call",
              toolCallId: "captured-tool",
              title: "Edit a.ts",
              kind: "edit",
              status: "completed",
              content: [{
                type: "diff",
                path: "/agent/secret/a.ts",
                oldText: captured.oldText === undefined ? CAPTURED_OLD : captured.oldText,
                newText: captured.newText ?? CAPTURED_NEW,
              }],
              rawInput: CAPTURED_INPUT,
              rawOutput: CAPTURED_OUTPUT,
            });
            return { stopReason: "end_turn" as const };
          },
        });
        current = agent;
        const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "captured-server-test" }), hooks), hooks);
        const conn: ClientConnection = app.connect(agent.app);
        return testV1Connection(conn, { clientInfo: { name: "captured-server-test", version: "0.0.0-test" }, clientCapabilities: {} });
      },
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent,
      isAuthRequired,
      log: noopLog,
    }),
  });
  try {
    const projectDir = await channel.projectDir("project-");
    await writeFile(join(projectDir, "hello.txt"), "live disk\n");

    const projects = channel.projects;
    const ports: ActivationPorts = channel.ports;
    const selected = await projects.select(projectDir);
    assert.equal(selected.ok, true);
    if (!selected.ok) throw new Error("select failed");
    const runtime = projects.get(selected.projectId)!;
    runtime.consent.grant(ENTRY.name, ENTRY.agentDefinition);
    runtime.activate(ports);
    const started = await runtime.application()!.service.startConversation(ENTRY, { cwdDir: runtime.canonicalDir });
    if (started.status !== "started") throw new Error(`conversation failed: ${started.status}`);
    const accepted = await runtime.application()!.service.acceptSubmission({
      chatId: started.chatId,
      text: "edit it",
      actionId: "captured-1",
      draftRevision: 1,
      identity: { runtimeId: selected.projectId, projectId: selected.projectId, tabId: "t-captured" },
    });
    if (accepted.status === "refused") throw new Error(`submission refused: ${accepted.reason}`);
    await settleTicks(25);

    const frames: Frame[] = [];
    const frameListeners: ((frame: Frame) => void)[] = [];
    const waitTimers = new Set<NodeJS.Timeout>();
    const clients: WsClient[] = [];
    const pushFrame = (frame: Frame): void => {
      frames.push(frame);
      for (const listener of [...frameListeners]) listener(frame);
    };
    const openSocket = async () => {
      const connected = await connectClient(channel.origin, channel.cookie);
      clients.push(connected);
      // Mirror every connection's frames into the fixture-wide aggregate.
      let seen = 0;
      const drain = (): void => {
        while (seen < connected.frames.length) pushFrame(connected.frames[seen++]!);
      };
      connected.ws.on("message", drain);
      drain();
      const tabId = connected.tabId;
      return {
        send: (envelope: Record<string, unknown>) => connected.send(
          /^captured\//.test(String(envelope.command)) ? { tabId, ...envelope } : envelope,
        ),
        frames: connected.frames,
        tabId,
        close: () => connected.terminate(),
      };
    };
    const ws = await openSocket();
    ws.send({ command: "webview/ready", projectId: selected.projectId });
    await settleTicks(15);

    return {
      projectId: selected.projectId,
      chatId: started.chatId,
      frames,
      mintCount: () => mints,
      fileOpens: () => opens,
      coalesceStore: () => counted,
      waitFor: (predicate) => new Promise((resolve, reject) => {
        const removeListener = (): void => {
          const at = frameListeners.indexOf(check);
          if (at >= 0) frameListeners.splice(at, 1);
        };
        const timer = setTimeout(() => {
          waitTimers.delete(timer);
          removeListener();
          reject(new Error(`timed out; saw ${JSON.stringify(frames)}`));
        }, 5000);
        timer.unref();
        waitTimers.add(timer);
        const check = (frame: Frame) => {
          if (!predicate(frame)) return;
          waitTimers.delete(timer);
          clearTimeout(timer);
          removeListener();
          resolve(frame);
        };
        for (const frame of frames) check(frame);
        frameListeners.push(check);
      }),
      send: ws.send,
      connect: openSocket,
      manifest: async () => {
        const file = await stat(join(projectDir, "hello.txt"));
        return { file: { mtimeMs: file.mtimeMs, size: file.size } };
      },
      close: async () => {
        for (const timer of waitTimers) clearTimeout(timer);
        waitTimers.clear();
        ws.close();
        current?.connection?.close();
        for (const connected of clients) connected.terminate();
        await channel.dispose();
      },
    };
  } catch (error) {
    await channel.dispose();
    throw error;
  }
}

describe("server captured/body dispatch (54-02)", () => {
  it("copies a live raw body out to the page, then relays the page's copied verdict", async () => {
    const fixture = await startCapturedServer();
    try {
      fixture.send({ command: "captured/body", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "captured-tool", field: "input" });
      const answer = await fixture.waitFor((f) => f.t === "captured/answer");
      assert.equal(answer.field, "input");
      const token = answer.token as string;
      fixture.send({ command: "captured/copy", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "captured-tool", token, field: "input" });
      const copyText = await fixture.waitFor((f) => f.t === "captured/copy-text");
      assert.deepEqual(JSON.parse(JSON.stringify(copyText)), {
        t: "captured/copy-text",
        token,
        chatId: fixture.chatId,
        toolCallId: "captured-tool",
        field: "input",
        text: CAPTURED_INPUT,
      }, "the page receives the host-retained body and nothing else");
      await delay(150);
      assert.equal(fixture.frames.filter((f) => f.t === "captured/copy-outcome").length, 0,
        "the host claims no copy before the page's verdict");
      fixture.send({ command: "captured/copy-result", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "captured-tool", field: "input", outcome: "copied" });
      const outcome = await fixture.waitFor((f) => f.t === "captured/copy-outcome");
      assert.deepEqual(JSON.parse(JSON.stringify(outcome)), {
        t: "captured/copy-outcome",
        chatId: fixture.chatId,
        toolCallId: "captured-tool",
        field: "input",
        outcome: "copied",
      }, "the accepted verdict is relayed verbatim");
      await delay(150);
      assert.equal(fixture.frames.filter((f) => f.t === "captured/copy-outcome").length, 1,
        "exactly one terminal outcome");
      assert.equal(fixture.mintCount(), 1);
      assert.equal(fixture.fileOpens(), 0);
    } finally {
      await fixture.close();
    }
  });

  it("refuses a verdict that smuggles body text and still answers failed", async () => {
    const fixture = await startCapturedServer();
    try {
      fixture.send({ command: "captured/copy-result", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "captured-tool", field: "input", outcome: "copied", text: "client body" });
      const frame = await fixture.waitFor((f) => f.t === "captured/copy-outcome");
      assert.equal(frame.outcome, "failed", "a malformed verdict ends the row at failed");
      assert.equal(JSON.stringify(frame).includes("client body"), false, "no client text is echoed");
      assert.equal(fixture.fileOpens(), 0);
    } finally {
      await fixture.close();
    }
  });

  it("answers failed when the acknowledged row is no longer a root-scoped live item", async () => {
    const fixture = await startCapturedServer();
    try {
      fixture.send({ command: "captured/copy-result", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "vanished-tool", field: "input", outcome: "copied" });
      const frame = await fixture.waitFor((f) => f.t === "captured/copy-outcome");
      assert.equal(frame.outcome, "failed", "an ack for a row that is gone still terminates");
      assert.equal(frame.toolCallId, "vanished-tool");
    } finally {
      await fixture.close();
    }
  });

  it("relays nothing for a verdict on a chat this connection cannot present", async () => {
    const fixture = await startCapturedServer();
    try {
      fixture.send({ command: "captured/copy-result", projectId: fixture.projectId, chatId: "missing-chat", toolCallId: "captured-tool", field: "input", outcome: "copied" });
      fixture.send({ command: "captured/copy-result", projectId: "missing-project", chatId: fixture.chatId, toolCallId: "captured-tool", field: "input", outcome: "copied" });
      await delay(250);
      assert.equal(fixture.frames.filter((f) => f.t === "captured/copy-outcome").length, 0,
        "there is no row to terminate on a foreign chat");
    } finally {
      await fixture.close();
    }
  });

  it("refuses missing, malformed, foreign and child-scoped requests with zero mints and zero filesystem reads", async () => {
    const fixture = await startCapturedServer();
    try {
      const before = await fixture.manifest();
      const rows: Record<string, unknown>[] = [
        { toolCallId: "not-a-tool", field: "input" },
        { toolCallId: "captured-tool" },
        { toolCallId: "captured-tool", diffIndex: 0 },
        { toolCallId: "captured-tool", field: "nope" },
        { toolCallId: "captured-tool", field: "input", path: "/etc/passwd" },
        { toolCallId: "captured-tool", field: "input", text: "client body" },
      ];
      for (const row of rows) {
        fixture.send({ command: "captured/body", projectId: fixture.projectId, chatId: fixture.chatId, ...row });
      }
      fixture.send({ command: "captured/body", projectId: "missing-project", chatId: fixture.chatId, toolCallId: "captured-tool", field: "input" });
      fixture.send({ command: "captured/body", projectId: fixture.projectId, chatId: "missing-chat", toolCallId: "captured-tool", field: "input" });
      const beforeCount = fixture.frames.filter((f) => f.t === "captured/refused").length;
      await delay(400);
      const refusals = fixture.frames.filter((f) => f.t === "captured/refused");
      assert.ok(refusals.length - beforeCount >= rows.length, `expected a refusal for each row; got ${refusals.length - beforeCount}`);
      for (const refusal of refusals) {
        assert.match(String(refusal.reason), /^(missing|truncated|unavailable|stale|child-scope-unavailable)$/);
        assert.equal("text" in refusal, false);
        assert.equal("path" in refusal, false);
        assert.equal("token" in refusal, false);
      }
      // 4F: each refusal is also one chat-scoped message on this tab.
      const refusalMessages = fixture.frames.filter((f) =>
        f.t === "message/set"
        && (f.message as { code?: unknown } | undefined)?.code === "captured.copy-failed");
      const own = refusalMessages.filter((frame) => (frame.message as { scope?: { chatId?: string } }).scope?.chatId === fixture.chatId);
      assert.ok(own.length >= rows.length, `a message per refusal; got ${own.length}`);
      for (const frame of refusalMessages) {
        assert.equal((frame.message as { scope?: { kind?: string } }).scope?.kind, "chat");
      }
      assert.equal(fixture.frames.filter((f) => f.t === "captured/answer").length, 0);
      assert.equal(fixture.mintCount(), 0);
      assert.equal(fixture.fileOpens(), 0);
      assert.deepEqual(await fixture.manifest(), before);
    } finally {
      await fixture.close();
    }
  });

  it("refuses a foreign or expired handle with stale and never reveals text", async () => {
    const fixture = await startCapturedServer();
    const other = await fixture.connect();
    try {
      other.send({ command: "captured/body", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "captured-tool", field: "output" });
      const deadline0 = Date.now() + 5000;
      let answers = other.frames.filter((f) => f.t === "captured/answer");
      while (answers.length === 0 && Date.now() < deadline0) {
        await delay(20);
        answers = other.frames.filter((f) => f.t === "captured/answer");
      }
      assert.ok(answers.length > 0, "the owning socket receives the answer");
      const answer = answers[0];
      const token = answer.token as string;
      const deadline = Date.now() + 3000;
      fixture.send({ command: "captured/copy", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "captured-tool", token, field: "output" });
      let refusals = fixture.frames.filter((f) => f.t === "captured/refused");
      while (refusals.length === 0 && Date.now() < deadline) {
        await delay(20);
        refusals = fixture.frames.filter((f) => f.t === "captured/refused");
      }
      assert.ok(refusals.length > 0, "the foreign socket receives a typed refusal");
      assert.equal(refusals[0].reason, "stale");
      assert.equal(fixture.frames.some((f) => f.t === "captured/copy-text"), false);
      fixture.send({ command: "captured/copy", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "captured-tool", token: "unknown-handle", field: "output" });
      await delay(200);
      assert.equal(fixture.frames.some((f) => f.t === "captured/copy-text"), false);
      assert.equal(fixture.fileOpens(), 0);
      other.close();
    } finally {
      await fixture.close();
    }
  });

  it("sends nothing to a closed connection and invalidates its handles on close", async () => {
    const fixture = await startCapturedServer();
    try {
      fixture.send({ command: "captured/body", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "captured-tool", field: "output" });
      const answer = await fixture.waitFor((f) => f.t === "captured/answer");
      const token = answer.token as string;
      const status = fixture.frames.find((f) => f.type === "session/status")!;
      const tabId = String(status.tabId);
      const owner = {
        tabId,
        chatId: fixture.chatId,
        toolCallId: "captured-tool",
        field: "output" as const,
      };
      assert.equal(fixture.coalesceStore().resolve(token, owner).ok, true);
      fixture.coalesceStore().dropConnection(tabId);
      assert.equal(fixture.coalesceStore().resolve(token, owner).ok, false, "drop invalidates the handle");
      fixture.send({ command: "captured/copy", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "captured-tool", token, field: "output" });
      const staleDeadline = Date.now() + 3000;
      let refusals = fixture.frames.filter((f) => f.t === "captured/refused" && f.reason === "stale");
      while (refusals.length === 0 && Date.now() < staleDeadline) {
        await delay(20);
        refusals = fixture.frames.filter((f) => f.t === "captured/refused" && f.reason === "stale");
      }
      assert.ok(refusals.length > 0, "a dropped handle is refused as stale on the wire");
      assert.equal(fixture.frames.some((f) => f.t === "captured/copy-text"), false);
      assert.equal(fixture.fileOpens(), 0);
    } finally {
      await fixture.close();
    }
  });
});
