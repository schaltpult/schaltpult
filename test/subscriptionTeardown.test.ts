// Characterisation of the three subscription-teardown paths in attachView:
// tab supersede, socket close and project unbind. The order of the unsubscribe
// calls is pinned before the shared teardown helper is introduced.

import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import WebSocket from "ws";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { createViewChannel } from "../src/server/channel.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import type { ProjectRuntimes } from "../src/server/projects.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";
import { noopLog } from "../src/util/log.js";
import { createFakeProject, createFakeProjects, type FakeProject } from "./support/fakeRootChannel.js";

type ObserveExtras = {
  capabilities?: Record<string, { sessionList: boolean; loadSession: boolean; sessionResume: boolean }>;
  discovery?: unknown;
  onStoreChange?: () => void;
  onStoreListenerChange?: (delta: 1 | -1) => void;
};

function observeProject(fake: FakeProject, log: string[], extras: ObserveExtras = {}): FakeProject {
  const base = fake.runtime;
  const baseBytes = base.bytes();
  const baseStores = base.stores();
  const observed = {
    ...base,
    ...(extras.discovery === undefined ? {} : { discovery: extras.discovery }),
    bytes: () => ({
      ...baseBytes,
      onChange: (listener: Parameters<typeof baseBytes.onChange>[0]) => {
        const off = baseBytes.onChange(listener);
        return () => { log.push("bytes"); off(); };
      },
    }),
    stores: () => ({
      ...baseStores,
      ...(extras.capabilities === undefined
        ? {}
        : {
            capabilities: {
              get: (agentName: string) => extras.capabilities?.[agentName],
              snapshot: () => ({ ...extras.capabilities }),
              update: () => undefined,
            },
          }),
      onChange: (listener: () => void) => {
        extras.onStoreListenerChange?.(1);
        const off = baseStores.onChange(() => {
          extras.onStoreChange?.();
          listener();
        });
        return () => {
          extras.onStoreListenerChange?.(-1);
          log.push("stores");
          off();
        };
      },
    }),
    onTitleChange: (listener: (chatId: string) => void) => {
      const off = base.onTitleChange(listener);
      return () => { log.push("title"); off(); };
    },
    onFailedWorkChange: (listener: Parameters<typeof base.onFailedWorkChange>[0]) => {
      const off = base.onFailedWorkChange(listener);
      return () => { log.push("failedWork"); off(); };
    },
    onQueuedReceipt: (listener: Parameters<typeof base.onQueuedReceipt>[0]) => {
      const off = base.onQueuedReceipt(listener);
      return () => { log.push("receipt"); off(); };
    },
    application: () => {
      const application = base.application();
      if (application === undefined) return undefined;
      return {
        ...application,
        facts: {
          ...application.facts,
          subscribe: (listener: Parameters<typeof application.facts.subscribe>[0]) => {
            const off = application.facts.subscribe(listener);
            return () => { log.push("facts"); off(); };
          },
        },
      };
    },
    auth: () => {
      const flow = base.auth();
      if (flow === undefined) return undefined;
      return {
        ...flow,
        subscribe: (listener: Parameters<typeof flow.subscribe>[0]) => {
          const off = flow.subscribe(listener);
          return () => { log.push("auth"); off(); };
        },
      };
    },
  } as unknown as ProjectRuntime;
  return { ...fake, runtime: observed };
}

async function startObservedChannel(
  projects: ProjectRuntimes,
  projectEvents: ReturnType<typeof createProjectEvents>,
  catalogFor: () => Array<{ name: string; agentDefinition: { command: string; args: string[] } }> = () => [],
) {
  const auth = createRuntimeAuthorization();
  const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
  const server = createServer();
  createViewChannel(server, auth, {
    projects,
    ports: createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" }),
    runtimeId: "teardown-runtime",
    catalogFor,
    saveAgentDefinition: async () => { throw new Error("unused"); },
    removeAgentDefinition: async () => { throw new Error("unused"); },
    snapshotFor: async () => [],
    projectEvents,
    log: noopLog,
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${port}`;
  const connect = async (): Promise<{ ws: WebSocket; frames: Array<Record<string, unknown>> }> => {
    const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers: { origin, cookie } });
    const frames: Array<Record<string, unknown>> = [];
    ws.on("message", data => { frames.push(JSON.parse(data.toString()) as Record<string, unknown>); });
    await new Promise<void>((resolve, reject) => {
      ws.once("error", reject);
      ws.on("message", function onMessage() {
        ws.off("message", onMessage);
        resolve();
      });
    });
    return { ws, frames };
  };
  const close = async (): Promise<void> => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  };
  return { port, origin, connect, close };
}

async function waitForFrames(frames: Array<Record<string, unknown>>, predicate: (frame: Record<string, unknown>) => boolean, label: string): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 3000) {
    if (frames.some(predicate)) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${label}; frames=${JSON.stringify(frames)}`);
}

async function waitForLog(log: string[], count: number): Promise<void> {
  const started = Date.now();
  while (log.length < count && Date.now() - started < 3000) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(log.length >= count, `expected ${count} teardown entries, got ${JSON.stringify(log)}`);
}

function observedEvents(log: string[]): ReturnType<typeof createProjectEvents> {
  const base = createProjectEvents();
  return {
    subscribe: (projectId, listener) => {
      const off = base.subscribe(projectId, listener);
      return () => { log.push("project"); off(); };
    },
    publish: (projectId, event) => base.publish(projectId, event),
    projectIds: () => base.projectIds(),
  };
}

describe("attachView subscription teardown characterisation", () => {
  it("pins the order on socket close", async function () {
    this.timeout(10_000);
    const log: string[] = [];
    const project = observeProject(createFakeProject("p1", [{ chatId: "chat-1" }], { auth: { state: "waiting-pick", methodIds: [] } }), log);
    const projects = createFakeProjects(project);
    const channel = await startObservedChannel(projects, observedEvents(log));
    const client = await channel.connect();
    try {
      client.ws.send(JSON.stringify({ command: "webview/ready", projectId: "p1" }));
      await waitForFrames(client.frames, frame => frame.t === "tab/resume", "bind");
      client.ws.terminate();
      await waitForLog(log, 8);
      assert.deepEqual(log, ["stores", "facts", "failedWork", "bytes", "receipt", "auth", "title", "project"]);
    } finally {
      client.ws.terminate();
      await channel.close();
    }
  });

  it("pins the order when a resumed context supersedes the owner", async function () {
    this.timeout(10_000);
    const log: string[] = [];
    const project = observeProject(createFakeProject("p1", [{ chatId: "chat-1" }], { auth: { state: "waiting-pick", methodIds: [] } }), log);
    const projects = createFakeProjects(project);
    const channel = await startObservedChannel(projects, observedEvents(log));
    const first = await channel.connect();
    const second = await channel.connect();
    try {
      first.ws.send(JSON.stringify({ command: "webview/ready", projectId: "p1" }));
      await waitForFrames(first.frames, frame => frame.t === "tab/resume", "first bind");
      const resumeToken = first.frames.find(frame => frame.t === "tab/resume")?.token;
      assert.equal(typeof resumeToken, "string");
      assert.equal(project.markPagehide(resumeToken as string), true);
      second.ws.send(JSON.stringify({ command: "webview/ready", projectId: "p1", resumeToken }));
      await waitForFrames(first.frames, frame => frame.t === "tab/superseded", "superseded frame");
      await waitForLog(log, 8);
      assert.deepEqual(log, ["stores", "facts", "failedWork", "bytes", "receipt", "auth", "title", "project"]);
    } finally {
      first.ws.terminate();
      second.ws.terminate();
      await channel.close();
    }
  });

  it("pins the order when a connection unbinds its project", async function () {
    this.timeout(10_000);
    const log: string[] = [];
    const p1 = observeProject(createFakeProject("p1", [], { auth: { state: "waiting-pick", methodIds: [] } }), log);
    const p2 = observeProject(createFakeProject("p2", [], { auth: { state: "waiting-pick", methodIds: [] } }), log);
    const projects = createFakeProjects(p1, p2);
    const channel = await startObservedChannel(projects, observedEvents(log));
    const client = await channel.connect();
    try {
      client.ws.send(JSON.stringify({ command: "webview/ready", projectId: "p1" }));
      await waitForFrames(client.frames, frame => frame.t === "tab/resume" && frame.token !== undefined, "first bind");
      client.ws.send(JSON.stringify({ command: "webview/ready", projectId: "p2" }));
      await waitForLog(log, 7);
      assert.deepEqual(log, ["project", "stores", "title", "facts", "failedWork", "bytes", "receipt"]);
    } finally {
      client.ws.terminate();
      await channel.close();
    }
  });

  it("supersede releases the discovery session and its stores subscription", async function () {
    this.timeout(10_000);
    const log: string[] = [];
    const releases: string[] = [];
    const starts: string[] = [];
    let storeChanges = 0;
    let storeListeners = 0;
    let opSeq = 0;
    const catalog = [{ name: "agent", agentDefinition: { command: "agent", args: [] } }];
    const discovery = {
      start: (_agentName: string, hooks: { onChange: (state: unknown) => void }) => {
        starts.push(_agentName);
        const operationId = `op-${++opSeq}`;
        hooks.onChange({
          operationId,
          generation: 1,
          agentName: _agentName,
          cwd: "/work/p1",
          listing: undefined,
          authMethods: [],
          retired: false,
          outcome: undefined,
        });
        return Promise.resolve();
      },
      release: async (operationId: string) => { releases.push(operationId); },
    };
    const project = observeProject(
      createFakeProject("p1", [{ chatId: "chat-1" }], { catalog, consentGranted: true }),
      log,
      {
        capabilities: { agent: { sessionList: true, loadSession: true, sessionResume: false } },
        discovery,
        onStoreChange: () => { storeChanges += 1; },
        onStoreListenerChange: (delta) => { storeListeners += delta; },
      },
    );
    const projects = createFakeProjects(project);
    const channel = await startObservedChannel(projects, observedEvents(log), () => catalog);
    const first = await channel.connect();
    const second = await channel.connect();
    try {
      first.ws.send(JSON.stringify({ command: "webview/ready", projectId: "p1" }));
      await waitForFrames(first.frames, frame => frame.t === "tab/resume", "first bind");
      await waitForFrames(first.frames, frame => frame.t === "agents", "initial agents snapshot");
      first.ws.send(JSON.stringify({ command: "agents/toggle-expand", projectId: "p1", agentName: "agent" }));
      const startDeadline = Date.now() + 3000;
      while (starts.length === 0 && Date.now() < startDeadline) await new Promise(resolve => setTimeout(resolve, 10));
      assert.deepEqual(starts, ["agent"], "expand started a discovery operation");
      project.emitStoresChange();
      assert.equal(storeChanges, 1, "bound connection subscribes to the project stores");

      const resumeToken = first.frames.find(frame => frame.t === "tab/resume")?.token;
      assert.equal(typeof resumeToken, "string");
      assert.equal(project.markPagehide(resumeToken as string), true);
      second.ws.send(JSON.stringify({ command: "webview/ready", projectId: "p1", resumeToken }));
      await waitForFrames(first.frames, frame => frame.t === "tab/superseded", "superseded frame");
      const releaseDeadline = Date.now() + 3000;
      while (releases.length === 0 && Date.now() < releaseDeadline) await new Promise(resolve => setTimeout(resolve, 10));
      assert.deepEqual(releases, ["op-1"], "supersede disposed the session and released its operation");
      const listenerDeadline = Date.now() + 3000;
      while (storeListeners > 1 && Date.now() < listenerDeadline) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(storeListeners, 1, "the superseded connection's stores listener is gone");
      const before = storeChanges;
      project.emitStoresChange();
      assert.equal(storeChanges - before, 1, "only the new owner's session hears the stores change");
    } finally {
      first.ws.terminate();
      second.ws.terminate();
      await channel.close();
    }
  });
});
