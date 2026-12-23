// N-6 (server host): a reconnect whose initialize fails keeps the chat in the
// project registry in the crashed/Reconnect state and the next reconnect
// restores the original session.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { createProjectRuntimes } from "../src/server/projects.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import type { ActivationPorts, ProjectRuntime } from "../src/server/projectTypes.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { settle, until } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";

async function makeRuntime() {
  const root = await mkdtemp(join(tmpdir(), "acp-server-reconnect-"));
  const stateDir = join(root, "state");
  const projectDir = await realpath(await mkdtemp(join(root, "project-")));
  const projects = createProjectRuntimes(createProjectCatalog({ stateDir, log: noopLog }));
  let runtime: ProjectRuntime | undefined;
  try {
    const selected = await projects.select(projectDir);
    if (!selected.ok) throw new Error(`project selection: ${selected.reason}`);
    runtime = projects.get(selected.projectId)!;
    const entry: CatalogEntry = { name: "mock", agentDefinition: { command: "mock" } } as unknown as CatalogEntry;
    runtime.consent.grant(entry.name, entry.agentDefinition);
    let initializes = 0;
    const ok = { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } };
    const mock = createMockAgent({
      initializeFn: async () => {
        initializes += 1;
        if (initializes === 2) throw new RequestError(-32603, "initialize boom");
        return ok;
      },
    });
    const spawns: ReturnType<typeof fakeSpawned>[] = [];
    const ports: ActivationPorts = {
      catalog: () => [entry],
      createHostDeps: () => ({
        spawnAgent: () => {
          const spawned = fakeSpawned();
          spawns.push(spawned);
          return spawned;
        },
        createConnection: connectMockAgent(mock),
        initialize: (peer: AcpPeer) => peer.initialize(),
        isAuthIntent,
        isAuthRequired,
        log: noopLog,
      }),
      log: noopLog,
    };
    const { application } = runtime.activate(ports);
    return {
      runtime,
      application,
      entry,
      mock,
      spawns,
      dispose: async () => {
        try {
          await runtime!.shutdown();
        } finally {
          runtime!.dispose();
        }
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    try {
      await runtime?.shutdown();
    } finally {
      runtime?.dispose();
    }
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

describe("N-6 server reconnect failure keeps the chat in the registry", () => {
  it("stays recoverable and the next reconnect restores the same session", async () => {
    const f = await makeRuntime();
    try {
      const started = await f.application.service.startConversation(f.entry, { cwdDir: f.runtime.canonicalDir });
      assert.equal(started.status, "started");
      if (started.status !== "started") return;
      const chatId = started.chatId;
      const chat = f.application.registry.get(chatId)!.chat;
      await chat.prompt("one");
      await until(() => chat.state().binding.state === "established", "session established");
      assert.equal(f.mock.received.sessionNew.length, 1);

      f.spawns[0]!.emitCrash({ code: 1, signal: null, stderr: "boom" });
      await until(() => chat.state().lifecycle.phase === "crashed", "chat crashed");

      await assert.rejects(f.application.service.reconnect(chatId), /initialize boom/);
      await settle();
      const kept = f.application.registry.get(chatId);
      assert.ok(kept !== undefined, "the server keeps the chat in the registry");
      assert.equal(kept.chat.state().lifecycle.phase, "crashed", "the chat rests in the Reconnect state");
      assert.equal(kept.chat.state().binding.state, "established");
      const users = kept.chat.snapshot().items
        .filter((item) => item.type === "user")
        .map((item) => (item as { text: string }).text);
      assert.deepEqual(users, ["one"], "the transcript is kept");
      assert.ok(
        kept.chat.snapshot().items.some((item) => item.type === "crash" && item.text === "initialize boom"),
        "the failed reconnect lands on the crash/Reconnect row",
      );
      assert.equal(f.spawns.length, 2);
      assert.equal(f.spawns[1]!.killCount, 1, "the failed generation's process is ended");

      await f.application.service.reconnect(chatId);
      assert.equal(chat.state().lifecycle.phase, "ready");
      assert.equal(chat.state().binding.state, "established");
      assert.equal(chat.state().sessionId, "s1", "the original session was restored");
      assert.deepEqual(f.mock.received.load.map((params) => params.sessionId), ["s1"]);
      assert.equal(f.mock.received.sessionNew.length, 1, "no new session was created");
    } finally {
      await f.dispose();
    }
  });
});
