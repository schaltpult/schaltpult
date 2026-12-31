import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { startStandalone } from "../src/server/server.js";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { createViewChannel } from "../src/server/channel.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import { createTabContextStore } from "../src/server/tabContext.js";
import { createSharedReadStates } from "../src/server/sharedReadStates.js";
import { createByteOwnership } from "../src/application/byteOwnership.js";
import { connectClient, type WsClient } from "./support/wsClient.js";
import { noopLog } from "../src/util/log.js";
import { loginCookie, selectProjectId } from "./support/standaloneApi.js";
import { tempDirs } from "./support/tempDir.js";

const dirs = tempDirs();

afterEach(() => dirs.cleanup());

// 44-03 (SET-01/SET-02/SET-04): settings commands answer the requester and
// broadcast a scoped snapshot; the temporary toggle reaches the owning
// aggregate. Real composition root for the broadcast matrix.
describe("standalone channel: settings surface (SET-01/04)", () => {
  async function twoProjectFixture(): Promise<{
    origin: string;
    cookie: string;
    projectA: string;
    projectB: string;
    stateDir: string;
    dispose(): Promise<void>;
  }> {
    const stateDir = await dirs.dir("acp-settings-state-");
    const projectDirA = await realpath(await dirs.dir("acp-settings-a-"));
    const projectDirB = await realpath(await dirs.dir("acp-settings-b-"));
    let runtime: Awaited<ReturnType<typeof startStandalone>> | undefined;
    try {
      runtime = await startStandalone({ port: 0, config: { kind: "path", path: join(stateDir, "agents.json") }, stateDir });
      const origin = new URL(runtime.url).origin;
      const cookie = await loginCookie(origin, runtime.url);
      return {
        origin,
        cookie,
        projectA: await selectProjectId(origin, cookie, projectDirA),
        projectB: await selectProjectId(origin, cookie, projectDirB),
        stateDir,
        dispose: () => runtime!.dispose(),
      };
    } catch (error) {
      await runtime?.dispose().catch(() => {});
      throw error;
    }
  }

  it("a project save broadcasts settings/effective only to that project", async () => {
    const fx = await twoProjectFixture();
    const viewA = await connectClient(fx.origin, fx.cookie);
    const viewB = await connectClient(fx.origin, fx.cookie);
    try {
      viewA.send({ command: "settings/read", projectId: fx.projectA });
      await viewA.waitFor(frame => frame.t === "settings/management", "frame");
      viewB.send({ command: "settings/read", projectId: fx.projectB });
      await viewB.waitFor(frame => frame.t === "settings/management", "frame");

      viewA.send({
        command: "settings/save",
        projectId: fx.projectA,
        scope: "project",
        key: "inactivityWarningSeconds",
        value: 600,
        expectedRevision: null,
      });
      await viewA.waitFor(frame => frame.t === "settings/saved", "frame");
      const effective = await viewA.waitFor(frame => frame.t === "settings/effective", "frame");
      assert.deepEqual(effective.changed, ["inactivityWarningSeconds"]);
      assert.equal(effective.projectId, fx.projectA);
      const settings = effective.settings as { inactivityWarningSeconds: { value: number; scope: string } };
      assert.equal(settings.inactivityWarningSeconds.value, 600);
      assert.equal(settings.inactivityWarningSeconds.scope, "project");
      assert.equal(typeof effective.revision, "string");

      await viewB.sync();
      assert.equal(viewB.frames.some(frame => frame.t === "settings/effective"), false, "project B must not receive project A's settings");
    } finally {
      viewA.terminate();
      viewB.terminate();
      await fx.dispose();
    }
  });

  it("a global save reaches only projects whose defining scope is global", async () => {
    const fx = await twoProjectFixture();
    const viewA = await connectClient(fx.origin, fx.cookie);
    const viewB = await connectClient(fx.origin, fx.cookie);
    try {
      viewA.send({ command: "settings/read", projectId: fx.projectA });
      await viewA.waitFor(frame => frame.t === "settings/management", "frame");
      viewA.send({
        command: "settings/save",
        projectId: fx.projectA,
        scope: "project",
        key: "inactivityWarningSeconds",
        value: 600,
        expectedRevision: null,
      });
      await viewA.waitFor(frame => frame.t === "settings/saved", "frame");
      await viewA.waitFor(frame => frame.t === "settings/effective", "frame");

      viewB.send({ command: "settings/read", projectId: fx.projectB });
      await viewB.waitFor(frame => frame.t === "settings/management", "frame");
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
      await viewB.waitFor(frame => frame.t === "settings/saved", "frame");
      const effective = await viewB.waitFor(frame => frame.t === "settings/effective", "frame");
      const settings = effective.settings as { inactivityWarningSeconds: { value: number; scope: string } };
      assert.equal(settings.inactivityWarningSeconds.value, 900);
      assert.equal(settings.inactivityWarningSeconds.scope, "global");

      await viewA.sync();
      assert.equal(
        viewA.frames.slice(seenByA).some(frame => frame.t === "settings/effective"),
        false,
        "a project override shields project A from a global settings change",
      );
      assert.equal(viewB.frames.slice(seenByB).some(frame => frame.t === "settings/effective"), true);
    } finally {
      viewA.terminate();
      viewB.terminate();
      await fx.dispose();
    }
  });

  it("a stale settings write returns the rejected response and no broadcast", async () => {
    const fx = await twoProjectFixture();
    const viewA = await connectClient(fx.origin, fx.cookie);
    try {
      viewA.send({ command: "settings/read", projectId: fx.projectA });
      await viewA.waitFor(frame => frame.t === "settings/management", "frame");
      const save = {
        command: "settings/save",
        projectId: fx.projectA,
        scope: "project",
        key: "autoApprovePermissions",
        value: "allowAll",
        expectedRevision: null,
      };
      viewA.send(save);
      await viewA.waitFor(frame => frame.t === "settings/saved", "frame");
      await viewA.waitFor(frame => frame.t === "settings/effective", "frame");
      const seen = viewA.frames.length;

      viewA.send(save);
      const rejected = await viewA.waitFor(frame => frame.t === "settings/rejected", "frame");
      assert.equal(rejected.reason, "stale");
      assert.equal(rejected.key, "autoApprovePermissions");
      assert.equal(rejected.current, "allowAll");
      await viewA.sync();
      assert.equal(viewA.frames.slice(seen).some(frame => frame.t === "settings/effective"), false, "a rejected write broadcasts nothing");
    } finally {
      viewA.terminate();
      await fx.dispose();
    }
  });

  it("a project settings removal broadcasts the restored inheritance only to that project", async () => {
    const fx = await twoProjectFixture();
    const viewA = await connectClient(fx.origin, fx.cookie);
    const viewB = await connectClient(fx.origin, fx.cookie);
    try {
      viewA.send({ command: "settings/read", projectId: fx.projectA });
      await viewA.waitFor(frame => frame.t === "settings/management", "frame");
      viewA.send({
        command: "settings/save",
        projectId: fx.projectA,
        scope: "project",
        key: "inactivityWarningSeconds",
        value: 600,
        expectedRevision: null,
      });
      const saved = await viewA.waitFor(frame => frame.t === "settings/saved", "frame");
      await viewA.waitFor(frame => frame.t === "settings/effective", "frame");
      const seenByA = viewA.frames.length;

      viewB.send({ command: "settings/read", projectId: fx.projectB });
      await viewB.waitFor(frame => frame.t === "settings/management", "frame");
      const seenByB = viewB.frames.length;

      viewA.send({
        command: "settings/remove",
        projectId: fx.projectA,
        scope: "project",
        key: "inactivityWarningSeconds",
        expectedRevision: saved.entryRevision,
      });
      const removed = await viewA.waitFor(frame => frame.t === "settings/removed", "frame");
      assert.equal(removed.key, "inactivityWarningSeconds");
      await viewA.sync();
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

      await viewB.sync();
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
      viewA.terminate();
      viewB.terminate();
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
      sharedReadStates: () => createSharedReadStates(),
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
    const view = await connectClient(origin, cookie);
    try {
      view.send({ command: "chat/auto-approve-toggle", projectId: "p1", chatId: "c1", enabled: true });
      await view.waitFor(frame => frame.t === "chat/auto-approve", "frame");
      view.send({ command: "chat/auto-approve-toggle", projectId: "p1", chatId: "c1", enabled: false });
      await view.waitFor(frame => frame.t === "chat/auto-approve" && frame.enabled === false, "frame");
      assert.deepEqual(calls, [true, false]);
    } finally {
      view.terminate();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
