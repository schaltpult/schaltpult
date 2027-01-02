// Focused tests for the shared real-server bootstrap helpers: the isolated
// server/client/fixture, the HTTP session helpers, the launch/ready/prompt/tab
// flows and the HTTP-only server probe layer.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  startIsolatedClient,
  startIsolatedStandalone,
  startStandaloneFixture,
} from "./support/isolatedServer.js";
import {
  bindFresh,
  launchAndAwaitReady,
  launchViaConsent,
  loginCookie,
  markerCount,
  openHostSession,
  promptOnce,
  resumeWith,
  selectProject,
  selectProjectId,
  startConversationHost,
} from "./support/standaloneApi.js";
import { disposeHttpServer, redeemCookie, request, startHttpServer } from "./support/httpServer.js";
import { createFakeProject, createFakeProjects, startFakeChannel } from "./support/fakeRootChannel.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import { waitFor } from "./support/waitFor.js";
import { smokeAgentDefinition } from "./support/smokeAgents.js";

describe("support/isolatedServer", () => {
  it("removes a private root when setup throws and keeps a caller-owned root", async function () {
    this.timeout(30_000);
    let failedRoot = "";
    await assert.rejects(startIsolatedStandalone({
      port: 0,
      prepare: async ({ root }) => {
        failedRoot = root;
        throw new Error("setup failed");
      },
    }), /setup failed/);
    assert.equal(existsSync(failedRoot), false, "the private root is removed on a failed setup");

    const owned = await mkdtemp(join(tmpdir(), "acp-support-owned-"));
    const runtime = await startIsolatedStandalone({
      port: 0,
      root: owned,
      prepare: async ({ root }) => { await writeFile(join(root, "agents.json"), "{}"); },
    });
    try {
      assert.equal(runtime.root, owned);
      assert.equal(runtime.stateDir, join(owned, "state"));
    } finally {
      await runtime.dispose();
      assert.equal(existsSync(owned), true, "a caller-owned root is left in place");
      await rm(owned, { recursive: true, force: true });
    }
  });

  it("startIsolatedStandalone exposes a fresh canonical project directory inside the private root", async function () {
    this.timeout(30_000);
    const runtime = await startIsolatedStandalone({ port: 0, prepare: async ({ root }) => { await writeFile(join(root, "agents.json"), "{}"); } });
    try {
      const project = await runtime.projectDir();
      assert.equal(existsSync(project), true);
      assert.equal(project.startsWith(runtime.root), true, "the project directory lives inside the private root");
      const second = await runtime.projectDir("other-");
      assert.notEqual(second, project);
      assert.equal(second.startsWith(runtime.root), true);
    } finally {
      await runtime.dispose();
    }
  });

  it("startIsolatedClient redeems a cookie, selects a project and disposes its private root", async function () {
    this.timeout(30_000);
    const client = await startIsolatedClient({ port: 0, agents: () => ({}), projectDir: true });
    const root = client.runtime.root;
    try {
      assert.match(client.cookie, /^schaltpult_session_[0-9a-f]{12}=/);
      assert.ok(client.projectId);
      assert.equal(client.project?.projectId, client.projectId);
      const socket = await client.connect();
      try {
        assert.match(socket.tabId, /^[0-9a-f]{16}$/);
      } finally {
        socket.close();
      }
      const second = await client.selectProject();
      assert.notEqual(second.projectId, client.projectId, "a later fresh selection does not replace the first");
    } finally {
      await client.dispose();
    }
    assert.equal(existsSync(root), false, "the private root is removed on dispose");
  });

  it("startIsolatedClient disposes the runtime when a later boot step throws", async function () {
    this.timeout(30_000);
    let captured = "";
    await assert.rejects(startIsolatedClient({
      port: 0,
      prepare: async ({ root }) => {
        captured = root;
        await writeFile(join(root, "agents.json"), "{}");
        throw new Error("after state dir");
      },
    }), /after state dir/);
    assert.equal(existsSync(captured), false);
  });

  it("startStandaloneFixture writes agents, reads markers and serves the selected project", async function () {
    this.timeout(30_000);
    const fixture = await startStandaloneFixture({
      port: 0,
      agents: (_paths, markerPath) => ({ one: smokeAgentDefinition({ displayName: "Agent One", env: { SMOKE_MARKER: markerPath } }) }),
    });
    const root = fixture.runtime.root;
    try {
      assert.equal(fixture.markerPath, join(root, "smoke-marker.log"));
      assert.deepEqual(await fixture.markerLines(), []);
      assert.deepEqual(fixture.chats(), []);
      assert.ok(fixture.projectId.length > 0);

      await writeFile(fixture.markerPath, "initialize\nprocessor\n");
      await fixture.waitForMarker(lines => lines.includes("processor"), "processor marker", 1_000);
      assert.equal((await fixture.markerLines()).filter(line => line === "initialize").length, 1);
      await assert.rejects(fixture.waitForMarker(() => false, "never marker", 30), /timed out waiting for never marker/);

      const second = await fixture.selectProject();
      assert.notEqual(second.projectId, fixture.projectId, "the fixture project stays the first selection");
    } finally {
      await fixture.dispose();
    }
    assert.equal(existsSync(root), false);
  });
});

describe("support/standaloneApi", () => {
  it("loginCookie, selectProject and openHostSession share one HTTP bootstrap", async function () {
    this.timeout(30_000);
    let projectDir = "";
    const first = await startIsolatedStandalone({
      port: 0,
      prepare: async paths => {
        projectDir = await paths.projectDir("project-");
        await writeFile(join(paths.root, "agents.json"), "{}");
      },
    });
    try {
      const origin = new URL(first.url).origin;
      const cookie = await loginCookie(origin, first.url);
      assert.match(cookie, /^schaltpult_session_[0-9a-f]{12}=/);
      const session = await fetch(`${origin}/api/session`, { headers: { cookie } });
      assert.equal(session.status, 200);

      const selected = await selectProject(origin, cookie, projectDir);
      assert.equal(selected.canonicalDir, projectDir);
      assert.equal(await selectProjectId(origin, cookie, projectDir), selected.projectId);
    } finally {
      await first.dispose();
    }

    const second = await startIsolatedStandalone({
      port: 0,
      prepare: async paths => { await writeFile(join(paths.root, "agents.json"), "{}"); },
    });
    try {
      const host = await openHostSession(second);
      assert.equal(host.origin, new URL(second.url).origin);
      assert.match(host.cookie, /^schaltpult_session_[0-9a-f]{12}=/);
      const socket = await host.connect();
      try {
        assert.match(socket.tabId, /^[0-9a-f]{16}$/, "connect waits for the authorized session/status frame");
      } finally {
        socket.close();
      }
      const directory = await mkdtemp(join(second.root, "chosen-"));
      const selected = await host.selectProject(directory);
      assert.equal(selected.canonicalDir, directory);
      const fresh = await host.selectFreshProject();
      assert.notEqual(fresh.projectId, selected.projectId);
    } finally {
      await second.dispose();
    }
  });

  it("startConversationHost grants on request and answers the started chat id", async () => {
    const grants: Array<{ name: string; definition: unknown }> = [];
    const started: unknown[] = [];
    const host = {
      server: {
        projects: {
          get: (projectId: string) => projectId === "p1" ? {
            canonicalDir: "/work/p1",
            consent: { grant: (name: string, definition: unknown) => { grants.push({ name, definition }); } },
            application: () => ({
              service: {
                startConversation: async (entry: unknown, options: unknown) => {
                  started.push([entry, options]);
                  return { status: "started", chatId: "chat-1" };
                },
              },
            }),
          } : undefined,
        },
      },
    } as unknown as Parameters<typeof startConversationHost>[0];
    const definition = { command: "demo" };
    assert.equal(await startConversationHost(host, "p1", "demo", definition, { grant: true }), "chat-1");
    assert.deepEqual(grants, [{ name: "demo", definition }]);
    assert.deepEqual(started, [[{ name: "demo", agentDefinition: definition }, { cwdDir: "/work/p1" }]]);
    await assert.rejects(startConversationHost(host, "missing", "demo", definition), /runtime is live/);
  });

  it("markerCount counts matching marker lines", async () => {
    const server = { markerLines: async () => ["initialize", "initialize", "prompt-start:hi"] };
    assert.equal(await markerCount(server, "initialize"), 2);
    assert.equal(await markerCount(server, "prompt-start:"), 1);
    assert.equal(await markerCount(server, "absent"), 0);
  });

  it("launchAndAwaitReady, acceptGranted launch, promptOnce and tab bind/resume work over one socket", async function () {
    this.timeout(60_000);
    const fixture = await startStandaloneFixture({
      port: 0,
      markerTimeoutMs: 20_000,
      agents: (_paths, markerPath) => ({
        one: smokeAgentDefinition({ displayName: "Agent One", env: { SMOKE_MARKER: markerPath } }),
      }),
    });
    const client = await fixture.connect();
    const other = await fixture.connect();
    try {
      const first = await launchAndAwaitReady(client, fixture, "one");
      assert.equal(first.chatId.length > 0, true);
      assert.equal((await fixture.markerLines()).filter(line => line === "initialize").length, 1);
      assert.equal(fixture.chats().length, 1);

      await promptOnce(client, fixture, first.chatId, "hello", { actionId: "support-prompt-1" });
      assert.equal((await fixture.markerLines()).filter(line => line === "prompt-done").length >= 1, true);

      // The same agent is already granted here: acceptGranted skips consent.
      const launchFrom = client.frames.length;
      const second = await launchViaConsent(client, fixture.projectId, "one", { acceptGranted: true, fromPresentedChat: true, timeoutMs: 20_000 });
      assert.equal(
        client.frames.slice(launchFrom).some(frame => frame.t === "view" && frame.view === "consent"),
        false,
        "no consent card for a granted launch",
      );
      assert.notEqual(second.chatId, first.chatId);

      const token = await bindFresh(other, fixture.projectId);
      assert.equal(typeof token, "string");
      other.close();
      await new Promise(resolve => setTimeout(resolve, 100));
      const resumed = await fixture.connect();
      try {
        const reply = await resumeWith(resumed, fixture.projectId, token, { mountedChatId: second.chatId });
        assert.equal(reply.status, "resumed");
        assert.equal(reply.token, token);
      } finally {
        resumed.close();
      }
    } finally {
      client.close();
      await fixture.dispose();
    }
  });
});

describe("support/httpServer", () => {
  it("starts a bare server, redeems a cookie, answers HTTP requests and disposes", async function () {
    this.timeout(30_000);
    const root = await mkdtemp(join(tmpdir(), "acp-support-http-"));
    await writeFile(join(root, "agents.json"), "{}");
    try {
      const handle = await startHttpServer({ root });
      try {
        assert.equal(handle.origin, `http://127.0.0.1:${handle.port}`);
        const cookie = await redeemCookie(handle.port, handle.server.bootstrapToken);
        assert.match(cookie, /^schaltpult_session_[0-9a-f]{12}=/);
        const shell = await request(handle.port, { path: "/" });
        assert.equal(shell.status, 200);
        const anonymous = await request(handle.port, { method: "POST", path: "/api/projects/select", headers: { origin: handle.origin, "content-type": "application/json" }, body: JSON.stringify({ directory: root }) });
        assert.equal(anonymous.status, 401);
        const selected = await request(handle.port, {
          method: "POST",
          path: "/api/projects/select",
          headers: { origin: handle.origin, cookie, "content-type": "application/json" },
          body: JSON.stringify({ directory: root }),
        });
        assert.equal(selected.status, 200);
        assert.equal(typeof (JSON.parse(selected.body) as { projectId?: unknown }).projectId, "string");
      } finally {
        await handle.dispose();
      }
      await assert.rejects(request(handle.port, { path: "/" }), "the closed server refuses connections");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("disposeHttpServer stops channel work and closes the listener", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-support-http2-"));
    await writeFile(join(root, "agents.json"), "{}");
    try {
      const handle = await startHttpServer({ root });
      await disposeHttpServer(handle.server);
      await assert.rejects(redeemCookie(handle.port, handle.server.bootstrapToken));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("support/fakeRootChannel projectEvents injection", () => {
  it("forwards subscribe and unsubscribe through the injected event bus", async function () {
    this.timeout(10_000);
    const project = createFakeProject("p1", [{ chatId: "chat-1" }], { auth: { state: "waiting-pick", methodIds: [] } });
    const base = createProjectEvents();
    const calls: string[] = [];
    const observed: ReturnType<typeof createProjectEvents> = {
      subscribe: (projectId, listener) => {
        calls.push(`subscribe:${projectId}`);
        const off = base.subscribe(projectId, listener);
        return () => {
          off();
          calls.push(`unsubscribe:${projectId}`);
        };
      },
      publish: (projectId, event) => base.publish(projectId, event),
      projectIds: () => base.projectIds(),
    };
    const channel = await startFakeChannel(createFakeProjects(project), { projectEvents: observed });
    const client = await channel.connect();
    try {
      client.send({ command: "webview/ready", projectId: "p1" });
      await client.waitFor(frame => frame.t === "tab/resume", "bind");
      assert.deepEqual(calls, ["subscribe:p1"]);
    } finally {
      client.close();
      await waitFor(() => calls.includes("unsubscribe:p1"), "unsubscribe on close", 2_000);
      await channel.close();
    }
  });
});
