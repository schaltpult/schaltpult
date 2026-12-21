// Extracted from ./serverCapturedBodies.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 54-02 Task 2: real-WebSocket dispatch of captured bodies. Every frame is
// derived from a live ToolItem; text leaves the store only through an
// owner-bound handle resolve over the owning connection.

import assert from "node:assert/strict";
import * as fsp from "node:fs/promises";
import { mkdtemp, realpath, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import WebSocket from "ws";

import { registerAgentRequestHandlers } from "../src/connection/connection.js";
import { isAuthIntent } from "../src/util/errors.js";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { createViewChannel } from "../src/server/channel.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import { createProjectMessageCenters } from "../src/server/messageCenters.js";
import { createMemoryDismissalStore } from "../src/messages/dismissals.js";
import { createProjectRuntimes, type ActivationPorts } from "../src/server/projects.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import { createCapturedBodyStore, type CapturedBodyStore } from "../src/host/capturedBodyStore.js";
import type { ProjectFilesIo } from "../src/server/projectFiles.js";
import type { HostAggregateDeps } from "../src/application/chatService.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { registerSessionUpdateListener } from "../src/protocol/sessionUpdateListener.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import { createMockAgent, type MockAgent } from "./mocks/agent.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { mockSpawnedAgent } from "./support/agentFixtures.js";

const ENTRY = { name: "captured-agent", agentDefinition: { command: "mock" } } as unknown as CatalogEntry;
const CAPTURED_OLD = "const old = 1;";
const CAPTURED_NEW = "const changed = 2;";
const CAPTURED_INPUT = '{"path":"src/a.ts"}';
const CAPTURED_OUTPUT = "captured output";

function settle(ticks = 15): Promise<void> {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i++) p = p.then(() => new Promise<void>((resolve) => setImmediate(resolve)));
  return p;
}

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
  const stateDir = await mkdtemp(join(tmpdir(), "acp-captured-state-"));
  const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-captured-project-")));
  await writeFile(join(projectDir, "hello.txt"), "live disk\n");

  const projects = createProjectRuntimes(createProjectCatalog({ stateDir, log: () => {} }), {
    catalogFor: () => [],
  });
  let current: MockAgent | undefined;
  const createHostDeps = (): HostAggregateDeps => ({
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
            }] as never,
            rawInput: CAPTURED_INPUT,
            rawOutput: CAPTURED_OUTPUT,
          } as never);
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
    log: () => {},
  });

  let opens = 0;
  const filesIo: ProjectFilesIo = {
    open: async (candidate, flags) => { opens += 1; return fsp.open(candidate, flags); },
    lstat: fsp.lstat,
    realpath: fsp.realpath,
    stat: fsp.stat,
    readdir: fsp.readdir,
  };
  const basePorts = createStandalonePorts({ log: () => {}, clientVersion: "0.0.0-test" });
  const ports: ActivationPorts = { catalog: () => [ENTRY], createHostDeps: () => createHostDeps(), log: () => {} };
  const auth = createRuntimeAuthorization();
  const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
  const server = createServer();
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
  const projectEvents = createProjectEvents();
  const messages = createProjectMessageCenters({ projectEvents, dismissals: createMemoryDismissalStore() });
  createViewChannel(server, auth, {
    capturedBodyStore: counted,
    projects,
    messages,
    ports: { ...basePorts, createHostDeps: () => createHostDeps() },
    runtimeId: "captured-runtime",
    catalogFor: () => [ENTRY],
    saveAgentDefinition: async () => { throw new Error("unused"); },
    removeAgentDefinition: async () => { throw new Error("unused"); },
    snapshotFor: async () => [],
    projectEvents,
    filesIo,
    log: () => {},
  } as unknown as Parameters<typeof createViewChannel>[2]);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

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
  await settle(25);

  const frames: Frame[] = [];
  const frameListeners: ((frame: Frame) => void)[] = [];
  const sockets: WebSocket[] = [];
  const pushFrame = (frame: Frame): void => {
    frames.push(frame);
    for (const listener of [...frameListeners]) listener(frame);
  };
  const openSocket = async () => {
    const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers: { origin, cookie } });
    sockets.push(ws);
    const ownFrames: Frame[] = [];
    ws.on("message", (data) => {
      const frame = JSON.parse(data.toString()) as Frame;
      ownFrames.push(frame);
      pushFrame(frame);
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no session/status")), 5000);
      ws.on("message", (data) => {
        if (JSON.parse(data.toString()).type === "session/status") { clearTimeout(timer); resolve(); }
      });
    });
    const status = ownFrames.find((f) => f.type === "session/status")!;
    const tabId = String(status.tabId);
    return {
      send: (envelope: Record<string, unknown>) => ws.send(JSON.stringify(
        /^captured\//.test(String(envelope.command)) ? { tabId, ...envelope } : envelope,
      )),
      frames: ownFrames,
      tabId,
      close: () => ws.terminate(),
    };
  };
  const ws = await openSocket();
  ws.send({ command: "webview/ready", projectId: selected.projectId });
  await settle(15);

  return {
    projectId: selected.projectId,
    chatId: started.chatId,
    frames,
    mintCount: () => mints,
    fileOpens: () => opens,
    coalesceStore: () => counted,
    waitFor: (predicate) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out; saw ${JSON.stringify(frames)}`)), 5000);
      const check = (frame: Frame) => {
        if (!predicate(frame)) return;
        clearTimeout(timer);
        const at = frameListeners.indexOf(check);
        if (at >= 0) frameListeners.splice(at, 1);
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
      ws.close();
      current?.connection?.close();
      for (const socket of sockets) socket.terminate();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("server captured/body dispatch (54-02)", () => {

  it("relays the page's failed and no-adapter verdicts unchanged", async () => {
    for (const outcome of ["failed", "no-adapter"] as const) {
      const fixture = await startCapturedServer();
      try {
        fixture.send({ command: "captured/copy-result", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "captured-tool", field: "output", outcome });
        const frame = await fixture.waitFor((f) => f.t === "captured/copy-outcome");
        assert.equal(frame.outcome, outcome, `${outcome} is relayed as itself`);
        assert.equal(frame.field, "output");
        assert.equal(frame.toolCallId, "captured-tool");
        assert.equal(frame.chatId, fixture.chatId);
      } finally {
        await fixture.close();
      }
    }
  });
});
