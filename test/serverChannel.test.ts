import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStandaloneServer, startStandalone } from "../src/server/server.js";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { createViewChannel } from "../src/server/channel.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createProjectRuntimes } from "../src/server/projects.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import { createTabContextStore } from "../src/server/tabContext.js";
import { createByteOwnership } from "../src/application/byteOwnership.js";
import WebSocket from "ws";
import { waitForFrame } from "./support/wsClient.js";
import { noopLog } from "../src/util/log.js";
import { settingsEntryRevision } from "../src/server/settings.js";

/** Admit one authorized socket, collect its first frame, and stop the server. */
async function firstFrame(): Promise<Record<string, unknown>> {
  const server = createStandaloneServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    const response = await fetch(`${origin}/api/session`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ token: server.bootstrapToken }) });
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers: { origin, cookie } });
    try {
      const message = await new Promise<string>((resolve, reject) => {
        ws.once("message", data => resolve(data.toString()));
        ws.once("error", reject);
      });
      return JSON.parse(message) as Record<string, unknown>;
    } finally {
      ws.terminate();
    }
  } finally {
    server.disposeChannels();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe("standalone channel", () => {
  it("a second welcome click refuses to launch when the consent write still fails (WR-10)", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-channel-state-"));
    const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-channel-project-")));
    const agentDefinition = { command: "/bin/agent", args: ["--x"] };
    const projects = createProjectRuntimes(createProjectCatalog({ stateDir, log: noopLog }), {
      catalogFor: () => [{ name: "agent", agentDefinition }],
    });
    const auth = createRuntimeAuthorization();
    const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
    const server = createServer();
    createViewChannel(server, auth, {
      projects,
      ports: createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" }),
      runtimeId: "consent-flush-runtime",
      catalogFor: () => [{ name: "agent", agentDefinition }],
      saveAgentDefinition: async () => { throw new Error("unused"); },
      removeAgentDefinition: async () => { throw new Error("unused"); },
      snapshotFor: async () => [],
      projectEvents: createProjectEvents(),
      log: noopLog,
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const selected = await projects.select(projectDir);
      assert.equal(selected.ok, true);
      if (!selected.ok) return;
      const runtime = projects.get(selected.projectId)!;
      runtime.consent.grant("agent", agentDefinition);
      runtime.consent.flush = () => Promise.reject(new Error("disk full"));

      const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers: { origin, cookie } });
      const frames: Array<Record<string, unknown>> = [];
      ws.on("message", data => { frames.push(JSON.parse(data.toString()) as Record<string, unknown>); });
      const waitFor = (predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> =>
        waitForFrame(ws, frames, predicate);
      try {
        await waitFor(frame => frame.type === "session/status");
        // The grant is in memory but its durable write fails: a second click
        // sees has() true and must still refuse the launch.
        ws.send(JSON.stringify({ command: "welcome/click", projectId: selected.projectId, name: "agent" }));
        const notice = await waitFor(frame => frame.t === "notice");
        assert.match(String(notice.text), /Consent could not be saved/);
        assert.match(String(notice.text), /disk full/);
        assert.match(String(notice.text), /launch was refused/);
        assert.equal(runtime.application(), undefined, "nothing may be constructed or spawned");
        assert.equal(frames.some(frame => frame.t === "view" && frame.view === "show-chat"), false);
      } finally {
        ws.terminate();
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it("refuses unauthorized upgrades and closes a channel after logout", async () => {
    const server = createStandaloneServer();
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address(); assert.ok(address && typeof address !== "string");
      const origin = `http://127.0.0.1:${address.port}`;
      const response = await fetch(`${origin}/api/session`, { method: "POST", headers: { origin }, body: JSON.stringify({ token: server.bootstrapToken }) });
      const cookie = response.headers.get("set-cookie")!.split(";")[0];
      const url = `${origin.replace("http:", "ws:")}/api/stream`;
      for (const headers of [{ cookie }, { origin: "http://evil.example", cookie }, { origin }, { origin, cookie, "sec-fetch-site": "none" }]) {
        const status = await new Promise<number>((resolve, reject) => {
          const ws = new WebSocket(url, { headers });
          ws.once("unexpected-response", (_req, res) => { res.resume(); resolve(res.statusCode!); });
          ws.once("open", () => { ws.terminate(); reject(new Error("unauthorized socket admitted")); });
          ws.once("error", reject);
        });
        assert.ok(status === 401 || status === 403);
      }
      const ws = new WebSocket(url, { headers: { origin, cookie } });
      try {
        await new Promise<void>((resolve, reject) => { ws.once("message", () => resolve()); ws.once("error", reject); });
        const closed = new Promise<number>(resolve => ws.once("close", resolve));
        assert.equal((await fetch(`${origin}/api/logout`, { method: "POST", headers: { origin, cookie } })).status, 200);
        assert.equal(await closed, 1008);
      } finally { ws.terminate(); }
    } finally { server.disposeChannels(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("a bound browser connection receives a t:\"agents\" snapshot built from the catalog", async function () {
    this.timeout(15000);
    const stateDir = await mkdtemp(join(tmpdir(), "acp-agents-state-"));
    const configDir = await mkdtemp(join(tmpdir(), "acp-agents-config-"));
    const configPath = join(configDir, "agents.json");
    await writeFile(configPath, JSON.stringify({ "demo-agent": { command: "demo-agent", args: ["--acp"] } }));
    const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-agents-project-")));
    const server = createStandaloneServer({ config: { kind: "path", path: configPath }, stateDir });
    await Promise.all([server.agentDefinitions.load(), server.consent.load()]);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const origin = `http://127.0.0.1:${address.port}`;
      const session = await fetch(`${origin}/api/session`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ token: server.bootstrapToken }) });
      const cookie = session.headers.get("set-cookie")!.split(";")[0];
      const selected = await fetch(`${origin}/api/projects/select`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify({ directory: projectDir }) });
      assert.equal(selected.status, 200);
      const { projectId } = await selected.json() as { projectId: string };

      const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers: { origin, cookie } });
      const frames: Array<Record<string, unknown>> = [];
      const waitFor = (predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> =>
        waitForFrame(ws, frames, predicate);
      ws.on("message", data => { frames.push(JSON.parse(data.toString()) as Record<string, unknown>); });
      try {
        await waitFor(frame => frame.type === "session/status");
        await waitFor(value => value.t === "agents");
        // A project-targeting command binds the connection and republishes.
        ws.send(JSON.stringify({ command: "settings/read", projectId }));
        const frame = await waitFor(value => value.t === "agents" && typeof value.snapshot === "object"
          && (value.snapshot as { rev?: number }).rev !== 1);
        const snapshot = frame.snapshot as { rev: number; rows: Array<Record<string, unknown>>; permittedActions: string[] };
        assert.equal(typeof snapshot.rev, "number");
        assert.deepEqual(snapshot.permittedActions, ["toggle-expand", "refresh", "copy-session-id", "forget-session", "load-more", "open-session", "consent", "authenticate", "retry", "add"]);
        assert.ok(snapshot.rows.length >= 1, "the configured catalog contributes at least one agent row");
        assert.deepEqual(snapshot.rows.map(row => row.id), ["agent:demo-agent"]);
        assert.equal(snapshot.rows[0].type, "agent");
      } finally {
        ws.terminate();
      }
    } finally {
      server.disposeChannels();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it("admits an authorized socket and acknowledges status", async () => {
    const frame = await firstFrame();
    // 48-01 (TAB-02): the frame now names this connection's tabId — the origin
    // stamp for cross-tab notices and the identity the browser compares against.
    assert.deepEqual(Object.keys(frame).sort(), ["features", "runtimeId", "status", "tabId", "type"]);
    assert.equal(frame.type, "session/status");
    assert.equal(frame.status, "authorized");
    assert.match(String(frame.runtimeId), /^[A-Za-z0-9_-]{22}$/);
    assert.match(String(frame.tabId), /^[0-9a-f]{16}$/);
  });
  it("mints a distinct runtimeId for each server start", async () => {
    const first = await firstFrame();
    const second = await firstFrame();
    assert.notEqual(first.runtimeId, second.runtimeId);
  });

  // 42-02 (CONF-03): a click naming an agent definition absent from the current effective
  // catalog is an actionable refusal — never a consent card, never a capture.
  it("emits configuration/missing-agent-definition for an absent welcome/click entry", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-channel-state-"));
    const projectDir = await mkdtemp(join(tmpdir(), "acp-channel-project-"));
    const runtime = await startStandalone({ port: 0, config: { kind: "path", path: join(stateDir, "agents.json") }, stateDir });
    try {
      const url = new URL(runtime.url);
      const origin = url.origin;
      const session = await fetch(`${origin}/api/session`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ token: url.hash.slice(1) }),
      });
      const cookie = session.headers.get("set-cookie")!.split(";")[0];
      const selected = await fetch(`${origin}/api/projects/select`, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify({ directory: projectDir }),
      });
      const { projectId } = await selected.json() as { projectId: string };

      const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers: { origin, cookie } });
      const frames: Array<Record<string, unknown>> = [];
      const waitFor = (predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> =>
        waitForFrame(ws, frames, predicate);
      ws.on("message", (data) => { frames.push(JSON.parse(data.toString()) as Record<string, unknown>); });
      try {
        await waitFor(frame => frame.type === "session/status");
        ws.send(JSON.stringify({ command: "welcome/click", projectId, name: "missing-agent-definition" }));
        const message = await waitFor(frame => frame.t === "configuration/missing-agent-definition");
        assert.equal(message.projectId, projectId);
        assert.equal(message.name, "missing-agent-definition");
        assert.match(String(message.reason), /not in the current effective catalog/);
        assert.match(String(message.hint), /management surface/);
        assert.equal(frames.some(frame => frame.t === "view" && frame.view === "consent"), false, "no consent card");
      } finally {
        ws.terminate();
      }
    } finally {
      await runtime.dispose();
    }
  });
});

// 44-03 (SET-01/SET-02/SET-04): settings commands answer the requester and
// broadcast a scoped snapshot; the temporary toggle reaches the owning
// aggregate. Real composition root for the broadcast matrix.
describe("standalone channel: settings surface (SET-01/04)", () => {
  type Socket = {
    ws: WebSocket;
    frames: Array<Record<string, unknown>>;
    send(message: Record<string, unknown>): void;
    waitFor(predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>;
    settle(): Promise<void>;
    close(): void;
  };

  function openSocket(origin: string, cookie: string): Promise<Socket> {
    const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers: { origin, cookie } });
    const frames: Array<Record<string, unknown>> = [];
    const waitFor = (predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> =>
      waitForFrame(ws, frames, predicate);
    ws.on("message", data => { frames.push(JSON.parse(data.toString()) as Record<string, unknown>); });
    return new Promise((resolve, reject) => {
      ws.once("error", reject);
      ws.once("message", () => {
        resolve({
          ws,
          frames,
          send: message => ws.send(JSON.stringify(message)),
          waitFor,
          settle: () => new Promise(done => setTimeout(done, 200)),
          close: () => ws.terminate(),
        });
      });
    });
  }

  async function twoProjectFixture(): Promise<{
    origin: string;
    cookie: string;
    projectA: string;
    projectB: string;
    stateDir: string;
    dispose(): Promise<void>;
  }> {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-settings-state-"));
    const projectA = await realpath(await mkdtemp(join(tmpdir(), "acp-settings-a-")));
    const projectB = await realpath(await mkdtemp(join(tmpdir(), "acp-settings-b-")));
    const runtime = await startStandalone({ port: 0, config: { kind: "path", path: join(stateDir, "agents.json") }, stateDir });
    const url = new URL(runtime.url);
    const origin = url.origin;
    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ token: url.hash.slice(1) }),
    });
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const select = async (directory: string): Promise<string> => {
      const response = await fetch(`${origin}/api/projects/select`, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify({ directory }),
      });
      return ((await response.json()) as { projectId: string }).projectId;
    };
    return {
      origin,
      cookie,
      projectA: await select(projectA),
      projectB: await select(projectB),
      stateDir,
      dispose: () => runtime.dispose(),
    };
  }

  it("a project save broadcasts settings/effective only to that project", async () => {
    const fx = await twoProjectFixture();
    const viewA = await openSocket(fx.origin, fx.cookie);
    const viewB = await openSocket(fx.origin, fx.cookie);
    try {
      viewA.send({ command: "settings/read", projectId: fx.projectA });
      await viewA.waitFor(frame => frame.t === "settings/management");
      viewB.send({ command: "settings/read", projectId: fx.projectB });
      await viewB.waitFor(frame => frame.t === "settings/management");

      viewA.send({
        command: "settings/save",
        projectId: fx.projectA,
        scope: "project",
        key: "inactivityWarningSeconds",
        value: 600,
        expectedRevision: null,
      });
      await viewA.waitFor(frame => frame.t === "settings/saved");
      const effective = await viewA.waitFor(frame => frame.t === "settings/effective");
      assert.deepEqual(effective.changed, ["inactivityWarningSeconds"]);
      assert.equal(effective.projectId, fx.projectA);
      const settings = effective.settings as { inactivityWarningSeconds: { value: number; scope: string } };
      assert.equal(settings.inactivityWarningSeconds.value, 600);
      assert.equal(settings.inactivityWarningSeconds.scope, "project");
      assert.equal(typeof effective.revision, "string");

      await viewB.settle();
      assert.equal(viewB.frames.some(frame => frame.t === "settings/effective"), false, "project B must not receive project A's settings");
    } finally {
      viewA.close();
      viewB.close();
      await fx.dispose();
    }
  });

  it("a global save reaches only projects whose defining scope is global", async () => {
    const fx = await twoProjectFixture();
    const viewA = await openSocket(fx.origin, fx.cookie);
    const viewB = await openSocket(fx.origin, fx.cookie);
    try {
      viewA.send({ command: "settings/read", projectId: fx.projectA });
      await viewA.waitFor(frame => frame.t === "settings/management");
      viewA.send({
        command: "settings/save",
        projectId: fx.projectA,
        scope: "project",
        key: "inactivityWarningSeconds",
        value: 600,
        expectedRevision: null,
      });
      await viewA.waitFor(frame => frame.t === "settings/saved");
      await viewA.waitFor(frame => frame.t === "settings/effective");

      viewB.send({ command: "settings/read", projectId: fx.projectB });
      await viewB.waitFor(frame => frame.t === "settings/management");
      const seenByA = viewA.frames.length;
      const seenByB = viewB.frames.length;

      viewB.send({
        command: "settings/save",
        projectId: fx.projectB,
        scope: "global",
        key: "inactivityWarningSeconds",
        value: 900,
        expectedRevision: null,
      });
      await viewB.waitFor(frame => frame.t === "settings/saved");
      const effective = await viewB.waitFor(frame => frame.t === "settings/effective");
      const settings = effective.settings as { inactivityWarningSeconds: { value: number; scope: string } };
      assert.equal(settings.inactivityWarningSeconds.value, 900);
      assert.equal(settings.inactivityWarningSeconds.scope, "global");

      await viewA.settle();
      assert.equal(
        viewA.frames.slice(seenByA).some(frame => frame.t === "settings/effective"),
        false,
        "a project override shields project A from a global settings change",
      );
      assert.equal(viewB.frames.slice(seenByB).some(frame => frame.t === "settings/effective"), true);
    } finally {
      viewA.close();
      viewB.close();
      await fx.dispose();
    }
  });

  it("a stale settings write returns the rejected response and no broadcast", async () => {
    const fx = await twoProjectFixture();
    const viewA = await openSocket(fx.origin, fx.cookie);
    try {
      viewA.send({ command: "settings/read", projectId: fx.projectA });
      await viewA.waitFor(frame => frame.t === "settings/management");
      const save = {
        command: "settings/save",
        projectId: fx.projectA,
        scope: "project",
        key: "autoApprovePermissions",
        value: "allowAll",
        expectedRevision: null,
      };
      viewA.send(save);
      await viewA.waitFor(frame => frame.t === "settings/saved");
      await viewA.waitFor(frame => frame.t === "settings/effective");
      const seen = viewA.frames.length;

      viewA.send(save);
      const rejected = await viewA.waitFor(frame => frame.t === "settings/rejected");
      assert.equal(rejected.reason, "stale");
      assert.equal(rejected.key, "autoApprovePermissions");
      assert.equal(rejected.current, "allowAll");
      await viewA.settle();
      assert.equal(viewA.frames.slice(seen).some(frame => frame.t === "settings/effective"), false, "a rejected write broadcasts nothing");
    } finally {
      viewA.close();
      await fx.dispose();
    }
  });

  it("a project settings removal broadcasts the restored inheritance only to that project", async () => {
    const fx = await twoProjectFixture();
    const viewA = await openSocket(fx.origin, fx.cookie);
    const viewB = await openSocket(fx.origin, fx.cookie);
    try {
      viewA.send({ command: "settings/read", projectId: fx.projectA });
      await viewA.waitFor(frame => frame.t === "settings/management");
      viewA.send({
        command: "settings/save",
        projectId: fx.projectA,
        scope: "project",
        key: "inactivityWarningSeconds",
        value: 600,
        expectedRevision: null,
      });
      const saved = await viewA.waitFor(frame => frame.t === "settings/saved");
      await viewA.waitFor(frame => frame.t === "settings/effective");
      const seenByA = viewA.frames.length;

      viewB.send({ command: "settings/read", projectId: fx.projectB });
      await viewB.waitFor(frame => frame.t === "settings/management");
      const seenByB = viewB.frames.length;

      viewA.send({
        command: "settings/remove",
        projectId: fx.projectA,
        scope: "project",
        key: "inactivityWarningSeconds",
        expectedRevision: saved.entryRevision,
      });
      const removed = await viewA.waitFor(frame => frame.t === "settings/removed");
      assert.equal(removed.key, "inactivityWarningSeconds");
      await viewA.settle();
      // Inspect only frames after the save's own broadcast, so this cannot
      // match the pre-removal 600 s snapshot.
      const effective = viewA.frames.slice(seenByA).find(
        frame => frame.t === "settings/effective" && Array.isArray(frame.changed) && frame.changed.includes("inactivityWarningSeconds"),
      );
      assert.ok(effective, `no removal broadcast; saw ${JSON.stringify(viewA.frames.slice(seenByA))}`);
      assert.equal(effective.projectId, fx.projectA);
      const settings = effective.settings as { inactivityWarningSeconds: { value: number; scope: string } };
      // The project entry is gone: resolution falls back to the shipped default,
      // never to a written 0.
      assert.equal(settings.inactivityWarningSeconds.value, 300);
      assert.equal(settings.inactivityWarningSeconds.scope, "default");

      await viewB.settle();
      assert.equal(
        viewB.frames.slice(seenByB).some(frame => frame.t === "settings/effective"),
        false,
        "a removal in project A must not reach project B",
      );

      const configuration = JSON.parse(await readFile(join(fx.stateDir, "configuration.json"), "utf8")) as {
        records: Array<{ projectId: string; settings: Record<string, unknown> }>;
      };
      assert.equal(
        configuration.records.find(record => record.projectId === fx.projectA)?.settings.inactivityWarningSeconds,
        undefined,
      );
    } finally {
      viewA.close();
      viewB.close();
      await fx.dispose();
    }
  });

  it("the root-chat toggle calls setAutoApprove on the owning aggregate", async () => {
    const calls: boolean[] = [];
    // 57-12: the live roots the shared validator and the host-state projection
    // read now include the chat's binding state (57-07 reads it for the load
    // overlay), so the fake chat reports one established binding.
    const chat = {
      setAutoApprove: (enabled: boolean) => { calls.push(enabled); },
      state: () => ({ binding: { state: "established" }, sessionId: "s1" }),
      subagentTree: () => undefined,
    };
    const fakeRuntime = {
      projectId: "p1",
      application: () => ({
        registry: {
          get: (chatId: string) => chatId === "c1" ? { chat } : undefined,
          // 57-12: the host state and the open-in-chat projection read the
          // live root set from registry.all(); it must list the chat the
          // toggle addresses.
          all: () => [{ chatId: "c1", chat }],
        },
        // 47-04: the roots presentation reads only facts membership. 48-01: a
        // bound connection also subscribes to that membership.
        facts: { all: () => [], subscribe: () => () => {} },
      }),
      titles: () => ({ titleOf: () => undefined, setTitle: () => {} }),
      onTitleChange: () => () => {},
      // 51-04: chat-owned failed work and queued receipts are runtime seams.
      failedWorkRows: () => [],
      onFailedWorkChange: () => () => {},
      onQueuedReceipt: () => () => {},
      // 49-07: the connection resolves one tab context on its first bind.
      hold: () => () => {},
      tabContexts: () => createTabContextStore({ projectId: "p1" }),
      // 55-07: the channel subscribes the context to the runtime byte store.
      bytes: () => createByteOwnership({ runtimeTag: "fa4e0000" }),
      // 57-12: a project bind projects the Agents tree from the history and
      // capability stores and the consent facts (57-05); the empty catalog
      // below means no row ever reads them, so empty stores are exact.
      stores: () => ({
        onChange: () => () => {},
        capabilities: { snapshot: () => ({}), get: () => undefined },
        history: { snapshot: () => [] },
        options: { get: () => undefined, update: () => {}, flush: async () => {} },
        commands: { get: () => undefined, update: () => {}, flush: async () => {} },
      }),
      consent: { has: () => false },
    };
    const projects = {
      get: (projectId: string) => projectId === "p1" ? fakeRuntime : undefined,
      all: () => [fakeRuntime],
    } as unknown as import("../src/server/projects.js").ProjectRuntimes;
    const auth = createRuntimeAuthorization();
    const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
    const server = createServer();
    createViewChannel(server, auth, {
      projects,
      ports: createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" }),
      runtimeId: "chat-toggle-runtime",
      catalogFor: () => [],
      saveAgentDefinition: async () => { throw new Error("unused"); },
      removeAgentDefinition: async () => { throw new Error("unused"); },
      snapshotFor: async () => [],
      projectEvents: createProjectEvents(),
      log: noopLog,
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const view = await openSocket(origin, cookie);
    try {
      view.send({ command: "chat/auto-approve-toggle", projectId: "p1", chatId: "c1", enabled: true });
      await view.waitFor(frame => frame.t === "chat/auto-approve");
      view.send({ command: "chat/auto-approve-toggle", projectId: "p1", chatId: "c1", enabled: false });
      await view.waitFor(frame => frame.t === "chat/auto-approve" && frame.enabled === false);
      assert.deepEqual(calls, [true, false]);
    } finally {
      view.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

// Levelled server log: the stored global setting applies after load and after
// any successful global write, once per server regardless of connected tabs.
describe("standalone channel: server log level", () => {
  type View = {
    ws: WebSocket;
    frames: Array<Record<string, unknown>>;
    send(message: Record<string, unknown>): void;
    waitFor(predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>;
    close(): void;
  };

  function openView(origin: string, cookie: string): Promise<View> {
    const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers: { origin, cookie } });
    const frames: Array<Record<string, unknown>> = [];
    const waitFor = (predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> =>
      waitForFrame(ws, frames, predicate);
    ws.on("message", data => { frames.push(JSON.parse(data.toString()) as Record<string, unknown>); });
    return new Promise((resolve, reject) => {
      ws.once("error", reject);
      ws.once("message", () => {
        resolve({
          ws,
          frames,
          send: message => ws.send(JSON.stringify(message)),
          waitFor,
          close: () => ws.terminate(),
        });
      });
    });
  }

  function captureConsoleError(): { lines: string[]; restore(): void } {
    const lines: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { lines.push(args.map(value => String(value)).join(" ")); };
    return { lines, restore: () => { console.error = original; } };
  }

  async function boot(configDir: string, stateDir: string) {
    const runtime = await startStandalone({ port: 0, config: { kind: "path", path: join(configDir, "agents.json") }, stateDir });
    const url = new URL(runtime.url);
    const origin = url.origin;
    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ token: url.hash.slice(1) }),
    });
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const selectProject = async (directory: string): Promise<string> => {
      const response = await fetch(`${origin}/api/projects/select`, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify({ directory }),
      });
      return ((await response.json()) as { projectId: string }).projectId;
    };
    return { runtime, origin, cookie, selectProject };
  }

  const changeLines = (lines: string[]): string[] => lines.filter(line => line.includes("log level set to"));

  it("a saved global logLevel applies silently after load and filters warnings", async function () {
    this.timeout(15000);
    const configDir = await mkdtemp(join(tmpdir(), "acp-level-config-"));
    const stateDir = await mkdtemp(join(tmpdir(), "acp-level-state-"));
    await writeFile(join(configDir, "settings.json"), JSON.stringify({
      version: 1,
      settings: { logLevel: "error" },
    }), "utf8");
    const captured = captureConsoleError();
    const server = await boot(configDir, stateDir);
    let view: View | undefined;
    try {
      await new Promise(resolve => setTimeout(resolve, 50));
      view = await openView(server.origin, server.cookie);
      view.send({ command: "settings/save", scope: "global", key: "future", value: true, expectedRevision: null });
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(changeLines(captured.lines).length, 0, "the initial apply writes no change line");
      assert.equal(captured.lines.some(line => line.includes("channel: refused command")), false, "warn is filtered at saved level error");

      view.send({
        command: "settings/save",
        scope: "global",
        key: "logLevel",
        value: "info",
        expectedRevision: settingsEntryRevision("logLevel", "error"),
      });
      await view.waitFor(frame => frame.t === "settings/saved");
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(changeLines(captured.lines).length, 1);
      assert.match(changeLines(captured.lines)[0]!, /^\S+ \[info\] log level set to info$/);
      view.send({ command: "settings/save", scope: "global", key: "future", value: true, expectedRevision: null });
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(captured.lines.some(line => line.includes("channel: refused command")), true, "warn is visible at info");
    } finally {
      view?.close();
      await server.runtime.dispose();
      captured.restore();
    }
  });

  it("applies global logLevel saves and removes live with one change line across tabs", async function () {
    this.timeout(15000);
    const configDir = await mkdtemp(join(tmpdir(), "acp-level-config-"));
    const stateDir = await mkdtemp(join(tmpdir(), "acp-level-state-"));
    const captured = captureConsoleError();
    const server = await boot(configDir, stateDir);
    let first: View | undefined;
    let second: View | undefined;
    try {
      const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-level-project-")));
      const projectId = await server.selectProject(projectDir);
      first = await openView(server.origin, server.cookie);
      second = await openView(server.origin, server.cookie);
      for (const view of [first, second]) {
        view.send({ command: "settings/read", projectId });
        await view.waitFor(frame => frame.t === "settings/management");
      }
      first.send({ command: "settings/save", scope: "global", key: "logLevel", value: "debug", expectedRevision: null });
      const savedDebug = await first.waitFor(frame => frame.t === "settings/saved" && frame.key === "logLevel");
      await second.waitFor(frame => frame.t === "settings/effective" && Array.isArray(frame.changed) && frame.changed.includes("logLevel"));
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(changeLines(captured.lines).length, 1, "one change line regardless of tabs");
      assert.match(changeLines(captured.lines)[0]!, /^\S+ \[info\] log level set to debug$/);

      first.send({
        command: "settings/save",
        scope: "global",
        key: "logLevel",
        value: "debug",
        expectedRevision: savedDebug.entryRevision,
      });
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(changeLines(captured.lines).length, 1, "saving the same effective level writes no change line");

      first.send({
        command: "settings/remove",
        scope: "global",
        key: "logLevel",
        expectedRevision: savedDebug.entryRevision,
      });
      await first.waitFor(frame => frame.t === "settings/removed" && frame.key === "logLevel");
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(changeLines(captured.lines).length, 2);
      assert.match(changeLines(captured.lines)[1]!, /^\S+ \[info\] log level set to info$/);
    } finally {
      first?.close();
      second?.close();
      await server.runtime.dispose();
      captured.restore();
    }
  });

  it("applies a hand-edited logLevel after any successful global write", async function () {
    this.timeout(15000);
    const configDir = await mkdtemp(join(tmpdir(), "acp-level-config-"));
    const stateDir = await mkdtemp(join(tmpdir(), "acp-level-state-"));
    const captured = captureConsoleError();
    const server = await boot(configDir, stateDir);
    let view: View | undefined;
    try {
      view = await openView(server.origin, server.cookie);
      const path = join(configDir, "settings.json");
      await writeFile(path, JSON.stringify({ version: 1, settings: { logLevel: "error" } }), "utf8");
      view.send({ command: "settings/save", scope: "global", key: "inactivityWarningSeconds", value: 60, expectedRevision: null });
      await view.waitFor(frame => frame.t === "settings/saved");
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(changeLines(captured.lines).length, 1);
      assert.match(changeLines(captured.lines)[0]!, /^\S+ \[info\] log level set to error$/);
      const stored = JSON.parse(await readFile(path, "utf8")) as { settings: Record<string, unknown> };
      assert.deepEqual(stored.settings, { logLevel: "error", inactivityWarningSeconds: 60 });

      view.send({ command: "settings/save", scope: "global", key: "future", value: true, expectedRevision: null });
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(captured.lines.some(line => line.includes("channel: refused command")), false, "the hand-edited error level is active");
    } finally {
      view?.close();
      await server.runtime.dispose();
      captured.restore();
    }
  });

  it("applies a hand-edited logLevel even when the global write itself is refused as stale", async function () {
    this.timeout(15000);
    const configDir = await mkdtemp(join(tmpdir(), "acp-level-config-"));
    const stateDir = await mkdtemp(join(tmpdir(), "acp-level-state-"));
    const captured = captureConsoleError();
    const server = await boot(configDir, stateDir);
    let view: View | undefined;
    try {
      view = await openView(server.origin, server.cookie);
      await writeFile(join(configDir, "settings.json"), JSON.stringify({ version: 1, settings: { logLevel: "error" } }), "utf8");
      view.send({ command: "settings/save", scope: "global", key: "inactivityWarningSeconds", value: 60, expectedRevision: "stale-revision" });
      await view.waitFor(frame => typeof frame.t === "string" && frame.t.startsWith("settings/") && frame.t !== "settings/effective" && frame.t !== "settings/saved");
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(view.frames.some(frame => frame.t === "settings/saved"), false, "the write was refused");
      assert.equal(changeLines(captured.lines).length, 1, "the refreshed level applies despite the refusal");
      assert.match(changeLines(captured.lines)[0]!, /^\S+ \[info\] log level set to error$/);
    } finally {
      view?.close();
      await server.runtime.dispose();
      captured.restore();
    }
  });

  it("refuses project-scoped logLevel save and remove", async function () {
    this.timeout(15000);
    const configDir = await mkdtemp(join(tmpdir(), "acp-level-config-"));
    const stateDir = await mkdtemp(join(tmpdir(), "acp-level-state-"));
    const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-level-project-")));
    const captured = captureConsoleError();
    const server = await boot(configDir, stateDir);
    let view: View | undefined;
    try {
      const projectId = await server.selectProject(projectDir);
      view = await openView(server.origin, server.cookie);
      view.send({ command: "settings/read", projectId });
      await view.waitFor(frame => frame.t === "settings/management");

      view.send({ command: "settings/save", projectId, scope: "project", key: "logLevel", value: "debug", expectedRevision: null });
      view.send({ command: "settings/remove", projectId, scope: "project", key: "logLevel", expectedRevision: null });
      await new Promise(resolve => setTimeout(resolve, 250));
      assert.equal(view.frames.some(frame => frame.t === "settings/saved" || frame.t === "settings/removed"), false);
      const refusals = captured.lines.filter(line => line.includes("channel: refused command"));
      assert.equal(refusals.length, 2, JSON.stringify(captured.lines));
      assert.equal(refusals.every(line => line.includes("does not allow logLevel in the project scope")), true);
      await assert.rejects(readFile(join(stateDir, "configuration.json"), "utf8"), { code: "ENOENT" });
      await assert.rejects(readFile(join(configDir, "settings.json"), "utf8"), { code: "ENOENT" });
    } finally {
      view?.close();
      await server.runtime.dispose();
      captured.restore();
    }
  });

  it("a hand-edited invalid logLevel warns after the fallback level applies, once across saves", async function () {
    this.timeout(15000);
    const configDir = await mkdtemp(join(tmpdir(), "acp-level-config-"));
    const stateDir = await mkdtemp(join(tmpdir(), "acp-level-state-"));
    await writeFile(join(configDir, "settings.json"), JSON.stringify({
      version: 1,
      settings: { logLevel: "error" },
    }), "utf8");
    const captured = captureConsoleError();
    const server = await boot(configDir, stateDir);
    let view: View | undefined;
    try {
      await new Promise(resolve => setTimeout(resolve, 50));
      view = await openView(server.origin, server.cookie);
      await writeFile(join(configDir, "settings.json"), JSON.stringify({
        version: 1,
        settings: { logLevel: "verbose" },
      }), "utf8");

      view.send({ command: "settings/save", scope: "global", key: "inactivityWarningSeconds", value: 60, expectedRevision: null });
      await view.waitFor(frame => frame.t === "settings/saved");
      await new Promise(resolve => setTimeout(resolve, 150));
      const warnings = captured.lines.filter(line => line.includes("settings.logLevel must be one of"));
      assert.equal(warnings.length, 1, JSON.stringify(captured.lines));
      assert.match(warnings[0]!, /^\S+ \[warn\] .*settings\.logLevel must be one of/);
      const changes = changeLines(captured.lines);
      assert.equal(changes.length, 1, JSON.stringify(captured.lines));
      assert.match(changes[0]!, /^\S+ \[info\] log level set to info$/);
      assert.ok(captured.lines.indexOf(warnings[0]!) < captured.lines.indexOf(changes[0]!), "diagnostic precedes the change line");

      view.send({ command: "settings/save", scope: "global", key: "autoApprovePermissions", value: "ask", expectedRevision: null });
      await view.waitFor(frame => frame.t === "settings/saved");
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(captured.lines.filter(line => line.includes("settings.logLevel must be one of")).length, 1, "diagnostic is not repeated");
      assert.equal(changeLines(captured.lines).length, 1, "no second change line");
    } finally {
      view?.close();
      await server.runtime.dispose();
      captured.restore();
    }
  });
});
