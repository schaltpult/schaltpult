// V9 E: v2 prompt delivery over a real child agent. The fake (test/support/
// v2Agent.ts) holds prompts sent during work, rejects them with -32800 on
// cancel, persists idempotency keys across process restarts and can drop a
// response. The ProjectRuntime + ChatService + failed-work store run unchanged,
// so every row here is the production one.

import assert from "node:assert/strict";
import { deliverV1 } from "./support/v1Updates.js";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { createProjectRuntimes } from "../src/server/projects.js";
import type { ActivationPorts, ProjectRuntime } from "../src/server/projectTypes.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { spawnAgent } from "../src/connection/spawn.js";
import { connectV2Agent } from "../src/protocol/v2/connect.js";
import { v2ClientProfile } from "../src/protocol/v2/initialize.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import { NOT_SENT_CANCELLED_REASON, MAY_HAVE_RUN_REASON } from "../src/domain/failedWorkReasons.js";
import type { ChatAggregate } from "../src/chat/chatTypes.js";
import { createChatService } from "../src/application/chatService.js";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import { client as v1Client, methods as v1Methods } from "@agentclientprotocol/sdk/unstable";
import { createMockAgent } from "./mocks/agent.js";
import { testV1Connection } from "./support/testInitialize.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import { settle, untilTime } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";

const V2_AGENT = join(process.cwd(), "test/support/v2Agent.ts");
const ENTRY: CatalogEntry = { name: "v1", agentDefinition: { command: "mock" } } as unknown as CatalogEntry;

async function until(ready: () => boolean, maxTicks = 400, label = "condition"): Promise<void> {
  for (let i = 0; i < maxTicks && !ready(); i += 1) await settle();
  assert.ok(ready(), `${label} not reached`);
}

type Fixture = {
  runtime: ProjectRuntime;
  chat: ChatAggregate;
  chatId: string;
  entry: CatalogEntry;
  keyFile: string;
  insertionLog: string;
  submit(text: string, mode?: "queue" | "send-now"): Promise<string>;
  users(): string[];
  dispose(): Promise<void>;
};

async function v2Fixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "acp-v9-"));
  const stateDir = join(root, "state");
  const projectDir = await realpath(await mkdtemp(join(root, "project-")));
  const keyFile = join(root, "keys.json");
  const insertionLog = join(root, "insertions.log");
  const projects = createProjectRuntimes(createProjectCatalog({ stateDir, log: noopLog }));
  let runtime: ProjectRuntime | undefined;
  try {
    const selected = await projects.select(projectDir);
    if (!selected.ok) throw new Error(`project selection: ${selected.reason}`);
    runtime = projects.get(selected.projectId)!;
    const entry: CatalogEntry = {
      name: "v2",
      agentDefinition: {
        command: process.execPath,
        args: ["--no-warnings", V2_AGENT],
        displayName: "V2 Agent",
        protocol: "v2",
        env: {
          ACP_V2_AGENT_CHILD: "1",
          V2_KEY_FILE: keyFile,
          V2_INSERTION_LOG: insertionLog,
        },
      },
    } as unknown as CatalogEntry;
    runtime.consent.grant(entry.name, entry.agentDefinition);
    const ports: ActivationPorts = {
      catalog: () => [entry],
      createHostDeps: () => ({
        spawnAgent: (definition, cwd) => spawnAgent(definition, cwd),
        createConnection: (child: ChildProcess, hooks) => connectV2Agent({
          child,
          hooks,
          clientName: "v9-delivery",
          clientVersion: "0.0.0-test",
          profile: v2ClientProfile("v9-delivery", "0.0.0-test"),
          log: noopLog,
          logLine: noopLog.info,
        }),
        initialize: (peer) => peer.initialize(),
        isAuthIntent,
        isAuthRequired,
        log: noopLog,
      }),
      log: noopLog,
    };
    const { application } = runtime.activate(ports);
    const started = await application.service.startConversation(entry, { cwdDir: runtime.canonicalDir });
    if (started.status !== "started") throw new Error(`conversation start: ${started.status}`);
    const chatId = started.chatId;
    const chat = application.registry.get(chatId)!.chat;
    let action = 0;
    const submit = async (text: string, mode?: "queue" | "send-now"): Promise<string> => {
      action += 1;
      const outcome = await application.service.acceptSubmission({
        chatId,
        text,
        ...(mode !== undefined ? { mode } : {}),
        actionId: `v9-action-${action}`,
        draftRevision: 1,
        identity: { runtimeId: "v9-runtime", projectId: runtime!.projectId, tabId: "tab-1" },
      });
      if (outcome.status === "refused") throw new Error(`submission refused: ${outcome.reason}`);
      if (outcome.status === "unknown-chat") throw new Error("unknown chat");
      return outcome.status;
    };
    return {
      runtime,
      chat,
      chatId,
      entry,
      keyFile,
      insertionLog,
      submit,
      users: () => chat.snapshot().items
        .filter((item) => item.type === "user")
        .map((item) => (item as { text: string }).text),
      dispose: async () => {
        try { await runtime!.shutdown(); } finally { runtime!.dispose(); }
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    try { await runtime?.shutdown(); } finally { runtime?.dispose(); }
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

const rows = (f: Fixture) => f.runtime.failedWorkRows(f.chatId);
const insertionLines = async (f: Fixture): Promise<string[]> => {
  try {
    return (await readFile(f.insertionLog, "utf8")).split("\n").filter((line) => line.length > 0);
  } catch {
    return [];
  }
};

describe("v2 prompt delivery (V9)", function () {
  this.timeout(60_000);

  it("queues a prompt sent during a running turn and delivers it after settlement", async () => {
    const f = await v2Fixture();
    try {
      assert.equal(await f.submit("slow first"), "accepted-and-sent");
      await untilTime(() => f.chat.state().turn.phase === "running", 10_000, "first turn running");
      assert.equal(await f.submit("held second"), "queued");
      // The queue waits for settlement: the row is a queued row, not a handoff.
      const queued = f.chat.queuedProjection();
      assert.equal(queued.count, 1, "one waiting row");
      assert.deepEqual(queued.items.map((item) => item.state), [undefined], "no handoff row while the turn runs");
      assert.deepEqual(f.users(), ["slow first"], "the queued prompt is not a bubble yet");
      // The child-mode slow work releases itself after 1.5 s.
      await untilTime(() => f.users().length === 2, 8000, "queued prompt inserted after settlement");
      assert.deepEqual(f.users(), ["slow first", "held second"]);
      await untilTime(() => f.chat.state().turn.phase === "idle", 5000, "turn idle");
    } finally {
      await f.dispose();
    }
  });

  it("Stop keeps queued prompts paused with nothing failed", async () => {
    const f = await v2Fixture();
    try {
      assert.equal(await f.submit("slow first"), "accepted-and-sent");
      await untilTime(() => f.chat.state().turn.phase === "running", 10_000, "turn running");
      assert.equal(await f.submit("held one"), "queued");
      assert.equal(f.chat.queuedProjection().items.some((item) => item.state !== undefined), false,
        "the queued prompt waits without a handoff row");
      assert.equal(await f.submit("held two"), "queued");
      const identity = f.chat.turnIdentity();
      assert.equal(identity.status, "active");
      if (identity.status !== "active") return;
      assert.equal(await f.chat.cancelTurn(identity), true);
      await untilTime(() => f.chat.state().turn.phase === "idle", 5000, "cancelled turn settled");
      const projection = f.chat.queuedProjection();
      assert.equal(projection.count, 2, "both queued prompts stay");
      assert.equal(projection.paused, true, "Stop pauses the queue");
      assert.deepEqual(projection.items.map((item) => item.preview), ["held one", "held two"]);
      assert.deepEqual(rows(f), [], "nothing becomes failed work");
      assert.deepEqual(f.users(), ["slow first"], "nothing drains after settlement");
    } finally {
      await f.dispose();
    }
  });

  it("turns a lost response into an uncertain row that Retry releases with the same key", async () => {
    const f = await v2Fixture();
    try {
      assert.equal(await f.submit("drop-response"), "uncertain");
      await untilTime(() => rows(f).length === 1, 10_000, "uncertain row");
      const row = rows(f)[0]!;
      assert.equal(row.outcome, "uncertain");
      assert.equal(row.reason, MAY_HAVE_RUN_REASON);
      const item = f.runtime.failedWork().itemOf(f.chatId, row.itemId);
      assert.ok(item?.idempotencyKey, "the submission key is stored on the failed item");
      const key = item!.idempotencyKey!;

      // The child exited with its response in flight. Reconnect (same launch
      // definition, same key file) and retry explicitly.
      await f.chat.reconnect();
      await untilTime(
        () => f.chat.state().binding.state === "established" && f.chat.state().lifecycle.phase === "ready",
        10_000,
        "reconnected chat",
      );
      const outcome = await f.runtime.retryFailed({
        tabId: "tab-1",
        chatId: f.chatId,
        itemId: row.itemId,
        recoveryId: "retry-1",
      });
      assert.equal(outcome.kind, "retried");
      assert.equal(rows(f).length, 0, "the row is released only after insertion");
      assert.ok(f.users().includes("drop-response"), "the retried bubble appears at insertion");
      assert.equal(f.users().filter((text) => text === "drop-response").length, 1, "one bubble");
      // The restarted agent recognized the key: exactly one insertion ever.
      const insertions = (await insertionLines(f)).filter((line) => line.includes("\tdrop-response"));
      assert.equal(insertions.length, 1, "the agent inserted the submission once");
      const persisted: unknown = JSON.parse(await readFile(f.keyFile, "utf8"));
      assert.equal((persisted as Record<string, string>)[key] !== undefined, true, "the key survived the restart");
    } finally {
      await f.dispose();
    }
  });
});


  it("send-now during a running turn shows a handoff row; a second becomes a next row before queued work", async () => {
    const f = await v2Fixture();
    try {
      assert.equal(await f.submit("slow first"), "accepted-and-sent");
      await untilTime(() => f.chat.state().turn.phase === "running", 10_000, "first turn running");
      const sendNow = f.submit("insert now", "send-now");
      await untilTime(
        () => f.chat.queuedProjection().items.some((item) => item.preview === "insert now" && item.state === "sent"),
        10_000,
        "handoff row sent",
      );
      assert.equal(f.chat.queuedProjection().count, 0, "the handoff row is not counted");
      assert.equal(await f.submit("next now", "send-now"), "next",
        "a send-now with a request in flight becomes a next row");
      assert.equal(await f.submit("queued wait", "queue"), "queued");
      const during = f.chat.queuedProjection();
      assert.equal(during.count, 1, "only the queued row counts");
      assert.deepEqual(during.items.map((item) => [item.preview, item.state]), [
        ["insert now", "sent"],
        ["next now", "next"],
        ["queued wait", undefined],
      ]);
      assert.equal(await sendNow, "accepted-and-sent");
      await untilTime(() => f.users().length === 4, 12_000, "held, next and queued prompts inserted in order");
      assert.deepEqual(f.users(), ["slow first", "insert now", "next now", "queued wait"]);
      await untilTime(
        () => f.chat.queuedProjection().count === 0 && f.chat.queuedProjection().items.length === 0,
        5_000,
        "queue projection empty",
      );
      assert.deepEqual(rows(f), [], "no failed work");
    } finally {
      await f.dispose();
    }
  });

  it("a failed or uncertain send-now becomes failed work with full text and is never requeued", async () => {
    const f = await v2Fixture();
    try {
      assert.equal(await f.submit("reject now", "send-now"), "failed");
      let failedRows = rows(f);
      assert.equal(failedRows.length, 1);
      assert.equal(failedRows[0]!.text, "reject now");
      assert.equal(failedRows[0]!.outcome, "failed");
      assert.equal(f.runtime.failedWork().itemOf(f.chatId, failedRows[0]!.itemId)?.via, "direct");
      assert.equal(f.chat.queuedProjection().count, 0);
      assert.equal(f.chat.queuedProjection().items.length, 0, "never requeued");

      assert.equal(await f.submit("bad-response", "send-now"), "uncertain");
      failedRows = rows(f);
      assert.equal(failedRows.length, 2);
      const uncertain = failedRows.find((row) => row.text === "bad-response")!;
      assert.equal(uncertain.outcome, "uncertain");
      assert.equal(uncertain.reason, MAY_HAVE_RUN_REASON);
      assert.equal(f.runtime.failedWork().itemOf(f.chatId, uncertain.itemId)?.via, "direct");
      assert.equal(f.chat.queuedProjection().count, 0);
      assert.equal(f.chat.queuedProjection().items.length, 0, "uncertain is not auto-retried");
    } finally {
      await f.dispose();
    }
  });

  it("a failing next-row send-now settles failed work and never requeues", async () => {
    const f = await v2Fixture();
    try {
      assert.equal(await f.submit("slow first"), "accepted-and-sent");
      await untilTime(() => f.chat.state().turn.phase === "running", 10_000, "first turn running");
      const held = f.submit("insert now", "send-now");
      await untilTime(
        () => f.chat.queuedProjection().items.some((item) => item.preview === "insert now" && item.state === "sent"),
        10_000,
        "handoff row sent",
      );
      assert.equal(await f.submit("reject next", "send-now"), "next");
      await held;
      await untilTime(
        () => rows(f).some((row) => row.text === "reject next"),
        12_000,
        "next row failure row",
      );
      const row = rows(f).find((candidate) => candidate.text === "reject next")!;
      assert.equal(row.outcome, "failed");
      assert.equal(f.runtime.failedWork().itemOf(f.chatId, row.itemId)?.via, "direct");
      assert.equal(f.chat.queuedProjection().count, 0);
      assert.equal(f.chat.queuedProjection().items.some((item) => item.preview === "reject next"), false);
      assert.deepEqual(f.users(), ["slow first", "insert now"], "the rejected next row never becomes a bubble");
    } finally {
      await f.dispose();
    }
  });

  it("Retry while a send-now request is in flight becomes a next row and releases only at insertion", async () => {
    const f = await v2Fixture();
    try {
      const added = f.runtime.failedWork().add({
        projectId: f.runtime.projectId,
        chatId: f.chatId,
        actionId: "failed-retry-action",
        agentName: "v2",
        text: "retry me",
        attachments: [],
        outcome: "uncertain",
        via: "direct",
        idempotencyKey: "retry-key-1",
        reason: MAY_HAVE_RUN_REASON,
      });
      assert.equal(added.kind, "added");
      if (added.kind !== "added") return;
      const itemId = added.item.itemId;
      assert.equal(await f.submit("slow first"), "accepted-and-sent");
      await untilTime(() => f.chat.state().turn.phase === "running", 10_000, "first turn running");
      const held = f.submit("insert now", "send-now");
      await untilTime(
        () => f.chat.queuedProjection().items.some((item) => item.preview === "insert now" && item.state === "sent"),
        10_000,
        "handoff row sent",
      );
      const outcome = await f.runtime.retryFailed({
        tabId: "tab-1",
        chatId: f.chatId,
        itemId,
        recoveryId: "retry-next-1",
      });
      assert.equal(outcome.kind, "pending");
      assert.equal(rows(f).length, 1, "the failed row is not released before insertion");
      assert.ok(f.chat.queuedProjection().items.some((item) => item.preview === "retry me" && item.state === "next"),
        "the retry waits as a next row");
      await held;
      await untilTime(() => rows(f).length === 0, 12_000, "retry next row inserted and row released");
      assert.equal(f.users().filter((text) => text === "retry me").length, 1);
      assert.equal(f.chat.queuedProjection().count, 0);
    } finally {
      await f.dispose();
    }
  });

describe("v1 prompt delivery stays as shipped (V9)", function () {
  this.timeout(20_000);

  it("queues a busy submission until idle and echoes at send, with no key on the wire", async () => {
    const registry = createChatRegistry();
    const pending: Array<{ params: { idempotencyKey?: string }; resolve(result: { stopReason: "end_turn" }): void }> = [];
    const service = createChatService({
      registry,
      catalog: () => [ENTRY],
      consent: { has: () => true },
      resolveCwd: async () => ({ dir: "/w" }),
      onSubmissionSettled: () => {},
      createHostDeps: () => ({
        spawnAgent: () => ({
          child: {} as ChildProcess,
          mechanism: "posix" as const,
          exited: new Promise<never>(() => {}),
          async kill() {},
          forceKill() {},
          onStderrLine() {},
          onCrash() {},
        } satisfies SpawnedAgent),
        createConnection: (_child, hooks) => {
          const agent = createMockAgent({
            prompt: (params) => new Promise<{ stopReason: "end_turn" }>((resolve) => {
              pending.push({ params: params as { idempotencyKey?: string }, resolve });
            }),
          });
          const app = v1Client({ name: "v9-v1" })
            .onNotification(v1Methods.client.session.update, (ctx) => deliverV1(hooks, ctx.params));
          return testV1Connection(app.connect(agent.app));
        },
        initialize: (peer) => peer.initialize(),
        isAuthIntent,
        isAuthRequired,
        log: noopLog,
      }),
      log: noopLog,
    });
    service.attach({
      makeView: () => ({
        emit: () => {},
        onStateChange: () => {},
        onSessionInfo: () => {},
        onInteractionsChange: () => {},
        onQueuedChange: () => {},
        onQueuedDeliveryFailure: () => {},
      }),
      events: { chatRegistered: () => {}, loadOverlay: () => {} },
    });
    const started = await service.startConversation(ENTRY, { cwdDir: "/w" });
    assert.equal(started.status, "started");
    if (started.status !== "started") return;
    const chatId = started.chatId;
    const submit = (text: string, actionId: string) => service.acceptSubmission({
      chatId,
      text,
      actionId,
      draftRevision: 1,
      identity: { runtimeId: "v1-runtime", projectId: "p", tabId: "tab-v1" },
    });

    const first = submit("first", "v1-a1");
    await until(() => pending.length === 1, 200, "first v1 prompt");
    const chat = registry.get(chatId)!.chat;
    assert.deepEqual(
      chat.snapshot().items.filter((item) => item.type === "user").map((item) => (item as { text: string }).text),
      ["first"],
      "v1 echoes the submitted text at send",
    );
    // V9: a busy v1 submission still waits for the turn; no `sent` row exists.
    const second = await submit("second", "v1-a2");
    assert.equal(second.status, "queued");
    assert.equal(chat.queuedProjection().items.some((item) => item.state !== undefined), false);
    for (let i = 0; i < 20; i += 1) await settle();
    assert.equal(pending.length, 1, "the v1 queue holds until the turn settles");
    pending[0]!.resolve({ stopReason: "end_turn" });
    assert.equal((await first).status, "accepted-and-sent");
    await until(() => pending.length === 2, 200, "second v1 prompt");
    assert.equal(pending[1]!.params.idempotencyKey, undefined, "v1 never sees the v2 key");
    pending[1]!.resolve({ stopReason: "end_turn" });
    await second;
    assert.deepEqual(
      chat.snapshot().items.filter((item) => item.type === "user").map((item) => (item as { text: string }).text),
      ["first", "second"],
    );
    await service.closeConversation(chatId);
  });
});
