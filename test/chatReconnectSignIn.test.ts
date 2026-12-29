// A reconnect whose `initialize` is refused until the user signs in keeps the
// chat, in both hosts: it rests at the sign-in card with its transcript and
// held queue, and the launch after the sign-in restores the original session.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuthController, type AuthController } from "../src/connection/authController.js";
import type { AuthTerminal } from "../src/connection/authFlow.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createProjectRuntimes } from "../src/server/projects.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";
import { createStandaloneAuthFlow, type StandaloneAuthFlow } from "../src/server/standaloneAuth.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import { noopLog } from "../src/util/log.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { connectMockAgent, catalogEntry } from "./support/agentFixtures.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { settle, until } from "./support/ticks.js";
import { projectDirIn } from "./support/tempDir.js";

type Host = "vscode" | "web";
const TERMINAL = { type: "terminal", id: "cli-login", name: "CLI login", args: ["login"] };
const AGENT = { id: "agent-login", name: "Agent login" };

async function makeFixture(host: Host, methods: unknown[]) {
  const root = await mkdtemp(join(tmpdir(), "acp-reconnect-sign-in-"));
  let runtime: ProjectRuntime | undefined;
  try {
    const projectDir = await projectDirIn(root);
    const terminals: Array<{ exitStatus: { code: number } | undefined; dispose(): void }> = [];
    const closeCallbacks: Array<(terminal: AuthTerminal) => void> = [];
    const vscode: AuthController = createAuthController({
      isAuthIntent,
      log: noopLog,
      createTerminal: () => {
        const terminal = { exitStatus: undefined, dispose() {} };
        terminals.push(terminal);
        return terminal;
      },
      onDidCloseTerminal: (callback) => { closeCallbacks.push(callback); },
      captureShellEnv: () => ({}),
    });
    const web = createStandaloneAuthFlow({ isAuthIntent, log: noopLog });
    const projects = createProjectRuntimes(
      createProjectCatalog({ stateDir: join(root, "state"), log: noopLog }),
      { authFor: () => (host === "web" ? web : vscode as unknown as StandaloneAuthFlow) },
    );
    const selected = await projects.select(projectDir);
    if (!selected.ok) throw new Error(`project selection: ${selected.reason}`);
    runtime = projects.get(selected.projectId)!;
    const entry = catalogEntry("mock");
    runtime.consent.grant(entry.name, entry.agentDefinition);
    let refuse = false;
    const mock = createMockAgent({
      initializeFn: () => {
        if (refuse) throw new RequestError(-32000, "Authentication required");
        return { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } }, authMethods: methods as never };
      },
    });
    const spawns: ReturnType<typeof fakeSpawned>[] = [];
    const { application } = runtime.activate({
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
        ...(host === "web" ? { signInWithoutMethods: true } : {}),
        log: noopLog,
      }),
      log: noopLog,
    });
    const started = await application.service.startConversation(entry, { cwdDir: runtime.canonicalDir });
    if (started.status !== "started") throw new Error(`start: ${started.status}`);
    const chatId = started.chatId;
    const startedRuntime = runtime;
    return {
      application, runtime: startedRuntime, entry, chatId, mock, spawns, terminals, vscode, web,
      chat: application.registry.get(chatId)!.chat,
      refuse(on: boolean) { refuse = on; },
      closeTerminal(code: number) {
        const terminal = terminals.at(-1)!;
        terminal.exitStatus = { code };
        for (const callback of closeCallbacks) callback(terminal as AuthTerminal);
      },
      async dispose() {
        try { await startedRuntime.shutdown(); } finally { startedRuntime.dispose(); }
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    try { await runtime?.shutdown(); } finally { runtime?.dispose(); }
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
type Fixture = Awaited<ReturnType<typeof makeFixture>>;

const withFixture = (host: Host, methods: unknown[], body: (f: Fixture) => Promise<void>) => async () => {
  const f = await makeFixture(host, methods);
  try { await body(f); } finally { await f.dispose(); }
};

/** One settled turn, a crash, then a reconnect that the agent refuses. */
async function refusedReconnect(f: Fixture, prompted = true): Promise<void> {
  if (prompted) {
    await f.chat.prompt("one");
    await until(() => f.chat.state().binding.state === "established", "session established");
  }
  f.spawns.at(-1)!.emitCrash({ code: 1, signal: null, stderr: "boom" });
  await until(() => f.chat.state().lifecycle.phase === "crashed", "chat crashed");
  f.refuse(true);
  await f.application.service.reconnect(f.chatId);
  await settle();
}

function assertKept(f: Fixture): void {
  assert.equal(f.application.registry.get(f.chatId)?.chat, f.chat, "the chat stays in the registry");
  assert.ok(
    f.chat.snapshot().items.some((item) => item.type === "user" && item.text === "one"),
    "the transcript is kept",
  );
  assert.equal(f.mock.received.sessionNew.length, 1, "no new session");
}

async function assertRestored(f: Fixture): Promise<void> {
  await until(() => f.chat.state().lifecycle.phase === "ready" && f.chat.state().binding.state === "established", "session restored");
  assert.equal(f.chat.state().sessionId, "s1");
  assert.deepEqual(f.mock.received.resume.map((params) => params.sessionId), ["s1"]);
  assertKept(f);
}

describe("a reconnect that needs sign-in keeps the chat", () => {
  it("VS Code: the terminal sign-in leads to a new launch that restores the session", withFixture("vscode", [TERMINAL], async (f) => {
    await refusedReconnect(f);
    assertKept(f);
    assert.equal(f.chat.state().binding.state, "auth-required");
    assert.equal(f.vscode.describe(f.chatId)?.state, "terminal-waiting", "the only method starts");
    assert.equal(f.spawns.at(-1)!.killCount, 1, "the refused process is ended");
    f.refuse(false);
    f.closeTerminal(0);
    await assertRestored(f);
    assert.equal(f.vscode.describe(f.chatId), undefined, "the card is gone");
  }));

  it("VS Code: a failed terminal sign-in keeps the chat, and Retry launches again", withFixture("vscode", [TERMINAL], async (f) => {
    await refusedReconnect(f);
    f.closeTerminal(1);
    await settle();
    assertKept(f);
    assert.equal(f.chat.state().binding.state, "failed-open", "the recovery card offers Retry");
    assert.equal(f.chat.retainedEstablishment(), true);
    f.refuse(false);
    await f.chat.retryEstablishment();
    await assertRestored(f);
  }));

  it("VS Code: cancelling the running sign-in keeps the chat", withFixture("vscode", [TERMINAL], async (f) => {
    await refusedReconnect(f);
    f.vscode.cancel(f.chatId);
    await settle();
    assertKept(f);
  }));

  it("VS Code: without a terminal method the chat rests at Reconnect", withFixture("vscode", [AGENT], async (f) => {
    await f.chat.prompt("one");
    f.spawns.at(-1)!.emitCrash({ code: 1, signal: null, stderr: "boom" });
    f.refuse(true);
    await assert.rejects(f.application.service.reconnect(f.chatId), /Authentication required/);
    assertKept(f);
    assert.equal(f.chat.state().lifecycle.phase, "crashed");
    f.refuse(false);
    await f.application.service.reconnect(f.chatId);
    await assertRestored(f);
  }));

  for (const methods of [[TERMINAL], [AGENT]]) {
    it(`web app: the card asks to sign in outside and reconnect (${(methods[0] as { id: string }).id})`, withFixture("web", methods, async (f) => {
      await refusedReconnect(f);
      assertKept(f);
      assert.equal(f.web.describe(f.chatId)?.state, "manual-waiting");
      assert.equal(f.mock.received.authenticate.length, 0, "nothing runs on the refused connection");
      await f.application.service.reconnect(f.chatId);
      await settle();
      assertKept(f);
      assert.equal(f.web.describe(f.chatId)?.state, "manual-waiting", "still refused: the card is back");
      f.refuse(false);
      await f.application.service.reconnect(f.chatId);
      await assertRestored(f);
      assert.equal(f.web.describe(f.chatId), undefined, "the card is gone");
    }));
  }

  it("web app: Retry on the card reports a repeated refusal, then restores", withFixture("web", [TERMINAL], async (f) => {
    await refusedReconnect(f);
    assert.equal(f.web.retry(f.chatId), "retried");
    await until(() => f.web.describe(f.chatId)?.state !== "agent-running", "retry settled");
    assert.equal(f.web.describe(f.chatId)?.failure, "establishment-failed");
    f.refuse(false);
    assert.equal(f.web.retry(f.chatId), "retried");
    await assertRestored(f);
  }));

  it("a held prompt is delivered to the restored session", withFixture("web", [TERMINAL], async (f) => {
    await f.chat.prompt("one");
    f.spawns.at(-1)!.emitCrash({ code: 1, signal: null, stderr: "boom" });
    f.chat.enqueuePrompt({ text: "held" });
    f.refuse(true);
    await f.application.service.reconnect(f.chatId);
    await settle();
    assert.equal(f.mock.received.prompt.length, 1, "nothing is sent at the gate");
    f.refuse(false);
    await f.application.service.reconnect(f.chatId);
    await until(() => f.mock.received.prompt.length === 2, "the held prompt was delivered");
    assert.equal(f.mock.received.prompt[1]!.sessionId, "s1");
  }));

  it("a chat without a session can send again after the sign-in", withFixture("vscode", [TERMINAL], async (f) => {
    await refusedReconnect(f, false);
    f.refuse(false);
    f.closeTerminal(0);
    await until(() => f.chat.state().lifecycle.phase === "ready", "reconnected");
    await f.chat.prompt("first");
    assert.equal(f.mock.received.sessionNew.length, 1);
  }));

  it("Retry at the gate goes through the consent check", withFixture("web", [TERMINAL], async (f) => {
    await refusedReconnect(f);
    f.entry.agentDefinition = { command: "changed" };
    const launches = f.spawns.length;
    await assert.rejects(f.chat.retryEstablishment(), /has not been consented/);
    assert.equal(f.spawns.length, launches, "nothing was launched");
    assertKept(f);
  }));
});
