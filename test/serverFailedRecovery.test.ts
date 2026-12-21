// 51-05 (FAIL-02/FAIL-03): explicit recovery and discard over the real
// standalone server. The acting connection recovers a chat-owned failed row
// into its own draft (live) or its own retained unsent work (stopped), with a
// revision-checked conflict, a per-tab outcome memo and one winner per item.
//
// Every spawned server/agent is disposed in finally; a failed setup disposes
// before rethrowing (AGENTS.md: never leak a child).

import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { failedServer } from "./support/failedServer.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";


type Server = Awaited<ReturnType<typeof failedServer>>;

const launch = (client: WsClient, server: Server, name: string): Promise<{ chatId: string }> =>
  launchViaConsent(client, server.project.projectId, name);

const activate = (client: WsClient, server: Server, chatId: string): void =>
  client.send({ command: "overview/activate", projectId: server.project.projectId, chatId });

const send = (client: WsClient, server: Server, chatId: string, text: string, actionId?: string): void =>
  client.send({
    command: "chat/send",
    projectId: server.project.projectId,
    chatId,
    text,
    ...(actionId !== undefined ? { actionId } : {}),
  });

type ResumeReply = { t: "tab/resume"; status: "resumed" | "fresh"; token: string; reason?: string };
const isResume = (frame: Frame): frame is Frame & ResumeReply => frame.t === "tab/resume";

async function bindFresh(client: WsClient, server: Server): Promise<string> {
  const from = client.frames.length;
  client.send({ command: "webview/ready", projectId: server.project.projectId });
  const reply = await client.waitFor(isResume, "fresh tab/resume", from) as Frame & ResumeReply;
  assert.equal(reply.status, "fresh");
  return reply.token;
}

async function resumeWith(client: WsClient, server: Server, token: string): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "webview/ready", projectId: server.project.projectId, resumeToken: token });
  const reply = await client.waitFor(isResume, "resumed tab/resume", from) as Frame & ResumeReply;
  assert.equal(reply.status, "resumed");
  assert.equal(reply.token, token);
}

async function resumePresenting(client: WsClient, server: Server, token: string, chatId: string): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "webview/ready", projectId: server.project.projectId, resumeToken: token, mountedChatId: chatId });
  const reply = await client.waitFor(isResume, "resumed tab/resume", from) as Frame & ResumeReply;
  assert.equal(reply.status, "resumed");
  assert.equal(reply.token, token);
}

const rowsOf = (frame: Frame): Array<Record<string, unknown>> => (frame.rows as Array<Record<string, unknown>>) ?? [];
const promptStarts = async (server: Server): Promise<number> =>
  (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length;

/** Produce one failed queued row in a live chat presented by A and B. */
async function failedRowInTwoTabs(server: Server): Promise<{
  a: WsClient;
  b: WsClient;
  tokenA: string;
  tokenB: string;
  chatId: string;
  itemId: string;
}> {
  const a = await connectClient(server.origin, server.cookie);
  const b = await connectClient(server.origin, server.cookie);
  const tokenA = await bindFresh(a, server);
  const tokenB = await bindFresh(b, server);
  const root = await launch(a, server, "one");
  await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
  await server.waitForChatReady(root.chatId);
  const presentFrom = b.frames.length;
  activate(b, server, root.chatId);
  await b.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId, "B presentation", presentFrom);
  await b.waitFor(frame => frame.t === "failed-work" && frame.chatId === root.chatId, "B tail failed work", presentFrom);

  send(a, server, root.chatId, "hold one");
  await server.waitForMarker(lines => lines.includes("prompt-start:hold one"), "gated prompt delivered");
  const actionId = "submit-refuse-two-1";
  send(a, server, root.chatId, "refuse two", actionId);
  await a.waitFor(frame => frame.t === "receipt" && frame.actionId === actionId && frame.outcome === "accepted", "queued accepted");
  await writeFile(server.releasePath, "");
  await server.waitForMarker(lines => lines.includes("prompt-start:refuse two"), "queued delivery reached the agent");
  const failed = await b.waitFor(
    frame => frame.t === "failed-work" && frame.chatId === root.chatId && rowsOf(frame).length === 1,
    "B failed row",
  );
  return { a, b, tokenA, tokenB, chatId: root.chatId, itemId: rowsOf(failed)[0]!.itemId as string };
}

const runtimeOf = (server: Server) =>
  server.runtime.server.projects.get(server.project.projectId)!;

/** One more queued failure in an already-presented chat. */
async function failAnotherRow(
  server: Server,
  submitter: WsClient,
  chatId: string,
  holdText: string,
  refuseText: string,
  actionId: string,
): Promise<string> {
  await rm(server.releasePath, { force: true });
  send(submitter, server, chatId, holdText);
  await server.waitForMarker(lines => lines.includes(`prompt-start:${holdText}`), "next gated prompt");
  const from = submitter.frames.length;
  send(submitter, server, chatId, refuseText, actionId);
  await submitter.waitFor(
    frame => frame.t === "receipt" && frame.actionId === actionId && frame.outcome === "accepted",
    "next queued accepted",
    from,
  );
  await writeFile(server.releasePath, "");
  await server.waitForMarker(lines => lines.includes(`prompt-start:${refuseText}`), "next queued delivery");
  const failed = await submitter.waitFor(
    frame => frame.t === "failed-work" && frame.chatId === chatId && rowsOf(frame).some(row => row.text === refuseText),
    "next failed row",
    from,
  );
  return rowsOf(failed).find(row => row.text === refuseText)!.itemId as string;
}

describe("51-05 live recovery and memo (FAIL-02, D-03)", () => {
  it("a second tab recovers a disconnected submitter's failed item into its own empty draft exactly once", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-recovery-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    let d: WsClient | undefined;
    try {
      const setup = await failedRowInTwoTabs(server);
      a = setup.a;
      b = setup.b;
      const { tokenB, chatId, itemId } = setup;
      const starts = await promptStarts(server);

      // The submitting tab leaves before recovery.
      a.ws.terminate();
      a = undefined;
      await delay(150);

      const fromB = b.frames.length;
      b.send({ command: "failed/recover", projectId: server.project.projectId, chatId, itemId, recoveryId: "rB1" });
      const outcome = await b.waitFor(frame => frame.t === "failed-work-outcome", "recovery outcome", fromB);
      assert.equal(outcome.kind, "recovered");
      assert.equal(outcome.chatId, chatId);
      assert.equal(outcome.recoveryId, "rB1");
      assert.equal(outcome.itemId, itemId);
      assert.equal(outcome.destination, "draft");
      assert.equal(outcome.text, "refuse two");
      assert.equal(outcome.resolution, "direct");

      const cleared = await b.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === chatId && frame.live === true && rowsOf(frame).length === 0,
        "B row cleared",
        fromB,
      );
      assert.deepEqual(rowsOf(cleared), [], "the live projection omits the recovered row");
      assert.equal(await promptStarts(server), starts, "recovery sends no prompt");

      // The recovered text is now this tab's host draft.
      b.ws.terminate();
      b = undefined;
      c = await connectClient(server.origin, server.cookie);
      const firstFrom = c.frames.length;
      await resumePresenting(c, server, tokenB, chatId);
      const restoreOne = await c.waitFor(frame => frame.t === "tab/restore" && frame.chatId === chatId, "resumed draft", firstFrom);
      assert.equal(restoreOne.draft, "refuse two");
      const revision = restoreOne.draftRevision as number;

      // Repeating the same recovery id on the same tab context is a no-op write.
      const repeatFrom = c.frames.length;
      c.send({ command: "failed/recover", projectId: server.project.projectId, chatId, itemId, recoveryId: "rB1" });
      const repeated = await c.waitFor(frame => frame.t === "failed-work-outcome", "repeated outcome", repeatFrom);
      assert.equal(repeated.kind, "recovered");
      assert.equal(repeated.recoveryId, "rB1");
      assert.equal(repeated.itemId, itemId);
      assert.equal(repeated.destination, "draft");
      assert.equal(repeated.text, "refuse two");

      c.ws.terminate();
      c = undefined;
      d = await connectClient(server.origin, server.cookie);
      const secondFrom = d.frames.length;
      await resumePresenting(d, server, tokenB, chatId);
      const restoreTwo = await d.waitFor(frame => frame.t === "tab/restore" && frame.chatId === chatId, "resumed draft again", secondFrom);
      assert.equal(restoreTwo.draft, "refuse two");
      assert.equal(restoreTwo.draftRevision, revision, "a repeated recovery id never bumps the draft revision");
      assert.equal(await promptStarts(server), starts, "no repeat sends a prompt");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      d?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("51-05 conflicts and stale choices (FAIL-03, D-05)", () => {
  it("needs a current explicit choice, appends once and refuses a stale replace", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-recovery-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    let d: WsClient | undefined;
    try {
      const setup = await failedRowInTwoTabs(server);
      a = setup.a;
      b = setup.b;
      const { tokenB, chatId, itemId } = setup;

      b.send({ command: "chat/draft", projectId: server.project.projectId, chatId, text: "mine" });
      await delay(100);

      const conflictFrom = b.frames.length;
      b.send({ command: "failed/recover", projectId: server.project.projectId, chatId, itemId, recoveryId: "rB1" });
      const conflict = await b.waitFor(frame => frame.t === "failed-work-outcome", "conflict outcome", conflictFrom);
      assert.equal(conflict.kind, "conflict");
      assert.equal(conflict.destination, "draft");
      const inspectedRevision = conflict.destinationRevision as number;
      assert.equal(typeof inspectedRevision, "number");
      assert.equal(runtimeOf(server).failedWorkRows(chatId).length, 1, "a conflict consumes nothing");

      // Resume the same tab context: its draft is unchanged by the conflict.
      b.ws.terminate();
      b = undefined;
      c = await connectClient(server.origin, server.cookie);
      const resumeOne = c.frames.length;
      await resumePresenting(c, server, tokenB, chatId);
      const restoreOne = await c.waitFor(frame => frame.t === "tab/restore" && frame.chatId === chatId, "draft after conflict", resumeOne);
      assert.equal(restoreOne.draft, "mine", "the conflict writes nothing");
      const tail = await c.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === chatId && rowsOf(frame).length === 1,
        "row still listed",
        resumeOne,
      );
      assert.equal(rowsOf(tail)[0]!.itemId, itemId);

      const appendFrom = c.frames.length;
      c.send({
        command: "failed/recover",
        projectId: server.project.projectId,
        chatId,
        itemId,
        recoveryId: "rB2",
        resolution: "append",
        expectedRevision: inspectedRevision,
      });
      const appended = await c.waitFor(frame => frame.t === "failed-work-outcome", "append outcome", appendFrom);
      assert.equal(appended.kind, "recovered");
      assert.equal(appended.resolution, "append");
      assert.equal(appended.destination, "draft");
      await c.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === chatId && frame.live === true && rowsOf(frame).length === 0,
        "append cleared the row",
        appendFrom,
      );

      // The user types again, then a stale Replace arrives for a NEW row.
      c.send({ command: "chat/draft", projectId: server.project.projectId, chatId, text: "newest" });
      await delay(100);
      const itemId2 = await failAnotherRow(server, a, chatId, "hold three", "refuse four", "submit-four-1");

      const staleFrom = c.frames.length;
      c.send({
        command: "failed/recover",
        projectId: server.project.projectId,
        chatId,
        itemId: itemId2,
        recoveryId: "rB3",
        resolution: "replace",
        expectedRevision: inspectedRevision,
      });
      const stale = await c.waitFor(frame => frame.t === "failed-work-outcome", "stale outcome", staleFrom);
      assert.equal(stale.kind, "conflict", "a stale expectedRevision never overwrites");
      assert.notEqual(stale.destinationRevision, inspectedRevision);
      assert.equal(runtimeOf(server).failedWorkRows(chatId).length, 1, "the newer row survives");

      c.ws.terminate();
      c = undefined;
      d = await connectClient(server.origin, server.cookie);
      const resumeTwo = d.frames.length;
      await resumePresenting(d, server, tokenB, chatId);
      const restoreTwo = await d.waitFor(frame => frame.t === "tab/restore" && frame.chatId === chatId, "draft after stale", resumeTwo);
      assert.equal(restoreTwo.draft, "newest", "the newest draft wins");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      d?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("51-05 races, discard and the lost-response lookup (FAIL-03, D-03)", () => {
  it("lets exactly one of two tabs win a recover race and changes exactly one draft", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-recovery-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    let d: WsClient | undefined;
    try {
      const setup = await failedRowInTwoTabs(server);
      a = setup.a;
      b = setup.b;
      const { tokenA, tokenB, chatId, itemId } = setup;

      const fromA = a.frames.length;
      const fromB = b.frames.length;
      a.send({ command: "failed/recover", projectId: server.project.projectId, chatId, itemId, recoveryId: "rA" });
      b.send({ command: "failed/recover", projectId: server.project.projectId, chatId, itemId, recoveryId: "rB" });
      const [outcomeA, outcomeB] = await Promise.all([
        a.waitFor(frame => frame.t === "failed-work-outcome", "A race outcome", fromA),
        b.waitFor(frame => frame.t === "failed-work-outcome", "B race outcome", fromB),
      ]);
      assert.deepEqual([outcomeA.kind, outcomeB.kind].sort(), ["recovered", "unknown"], "exactly one winner");

      for (const [client, from] of [[a, fromA], [b, fromB]] as const) {
        await client.waitFor(
          frame => frame.t === "failed-work" && frame.chatId === chatId && frame.live === true && rowsOf(frame).length === 0,
          "race cleared the row",
          from,
        );
      }

      // Only the winner's own draft holds the failed text.
      a.ws.terminate();
      b.ws.terminate();
      a = undefined;
      b = undefined;
      c = await connectClient(server.origin, server.cookie);
      d = await connectClient(server.origin, server.cookie);
      const fromC = c.frames.length;
      const fromD = d.frames.length;
      await resumePresenting(c, server, tokenA, chatId);
      await resumePresenting(d, server, tokenB, chatId);
      const [restoreA, restoreB] = await Promise.all([
        c.waitFor(frame => frame.t === "tab/restore" && frame.chatId === chatId, "A restored draft", fromC),
        d.waitFor(frame => frame.t === "tab/restore" && frame.chatId === chatId, "B restored draft", fromD),
      ]);
      const changed = [restoreA.draft, restoreB.draft].filter(draft => draft === "refuse two").length;
      assert.equal(changed, 1, "exactly one host draft changed");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      d?.ws.terminate();
      await server.dispose();
    }
  });

  it("discards once, then recover finds unknown and the memo is tab-scoped", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-recovery-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      const setup = await failedRowInTwoTabs(server);
      a = setup.a;
      b = setup.b;
      const { chatId, itemId } = setup;
      const fromA = a.frames.length;
      const fromB = b.frames.length;

      b.send({ command: "failed/discard", projectId: server.project.projectId, chatId, itemId, recoveryId: "rD1" });
      const discarded = await b.waitFor(frame => frame.t === "failed-work-outcome", "discard outcome", fromB);
      assert.equal(discarded.kind, "discarded");
      assert.equal(discarded.itemId, itemId);
      for (const [client, from] of [[a, fromA], [b, fromB]] as const) {
        await client.waitFor(
          frame => frame.t === "failed-work" && frame.chatId === chatId && frame.live === true && rowsOf(frame).length === 0,
          "discard cleared the row",
          from,
        );
      }

      const recoverFrom = b.frames.length;
      b.send({ command: "failed/recover", projectId: server.project.projectId, chatId, itemId, recoveryId: "rD2" });
      const gone = await b.waitFor(frame => frame.t === "failed-work-outcome", "recover after discard", recoverFrom);
      assert.equal(gone.kind, "unknown");

      const memoFrom = b.frames.length;
      b.send({ command: "failed/recovery-state", projectId: server.project.projectId, chatId, recoveryId: "rD1" });
      const memo = await b.waitFor(frame => frame.t === "failed-work-outcome", "B memo lookup", memoFrom);
      assert.equal(memo.kind, "discarded");
      assert.equal(memo.recoveryId, "rD1");

      const foreignFrom = a.frames.length;
      a.send({ command: "failed/recovery-state", projectId: server.project.projectId, chatId, recoveryId: "rD1" });
      const foreign = await a.waitFor(frame => frame.t === "failed-work-outcome", "A foreign lookup", foreignFrom);
      assert.equal(foreign.kind, "unknown", "another tab never reads this tab's memo");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("51-05 destination authority and malformed envelopes (T-51-15/T-51-16)", () => {
  it("refuses a live origin this connection does not present and mutates nothing", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-recovery-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      const setup = await failedRowInTwoTabs(server);
      a = setup.a;
      b = setup.b;
      const { chatId, itemId } = setup;

      // A second live chat in the same project; B presents that one instead.
      const runtime = runtimeOf(server);
      runtime.consent.grant("two", server.agentDefinitionFor("two"));
      const started = await runtime.application()!.service.startConversation(
        { name: "two", agentDefinition: server.agentDefinitionFor("two") },
        { cwdDir: runtime.canonicalDir },
      );
      assert.equal(started.status, "started");
      const c2 = (started as { chatId: string }).chatId;
      const presentFrom = b.frames.length;
      activate(b, server, c2);
      await b.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === c2, "B presents c2", presentFrom);

      const fromB = b.frames.length;
      b.send({ command: "failed/recover", projectId: server.project.projectId, chatId, itemId, recoveryId: "rNP1" });
      const refused = await b.waitFor(frame => frame.t === "failed-work-outcome", "not-presented outcome", fromB);
      assert.equal(refused.kind, "refused");
      assert.equal(refused.reason, "not-presented");
      assert.equal(refused.recoveryId, "rNP1");
      assert.equal(runtimeOf(server).failedWorkRows(chatId).length, 1, "nothing was consumed");
      await delay(200);
      assert.deepEqual(
        b.frames.slice(fromB).filter(frame => frame.t === "failed-work" && frame.chatId === chatId),
        [],
        "a refusal mutates no projection",
      );
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses malformed or unbound failed commands before dispatch with zero outcome frames", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-recovery-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let e: WsClient | undefined;
    try {
      const setup = await failedRowInTwoTabs(server);
      a = setup.a;
      b = setup.b;
      const { chatId, itemId } = setup;
      const projectId = server.project.projectId;

      const fromB = b.frames.length;
      const base = { command: "failed/recover", projectId, chatId, itemId, recoveryId: "rOk" };
      for (const extra of [
        { recoveryId: "x".repeat(129) },
        { recoveryId: "r/1" },
        { itemId: "i/1" },
        { resolution: "overwrite" },
        { expectedRevision: -1 },
        { targetTab: "other" },
      ]) {
        b.send({ ...base, ...extra });
      }

      e = await connectClient(server.origin, server.cookie);
      const fromE = e.frames.length;
      e.send({ command: "failed/recover", projectId: "unknown-project", chatId, itemId, recoveryId: "rX" });
      e.send({ command: "failed/recovery-state", projectId, chatId, recoveryId: "rX", itemId });

      await delay(400);
      assert.deepEqual(
        b.frames.slice(fromB).filter(frame => frame.t === "failed-work-outcome"),
        [],
        "no malformed envelope reaches dispatch",
      );
      assert.deepEqual(
        e.frames.slice(fromE).filter(frame => frame.t === "failed-work-outcome"),
        [],
        "an unbound project and an item-bearing lookup are refused",
      );
      assert.equal(runtimeOf(server).failedWorkRows(chatId).length, 1, "no refusal consumed the row");
      await a.waitFor(frame => frame.t === "failed-work" && frame.chatId === chatId, "A tail still listed");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      e?.ws.terminate();
      await server.dispose();
    }
  });
});

/** Drive the one stop transaction: request, then confirm if a decision is asked. */
async function stopChat(client: WsClient, server: Server, chatId: string): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "chat/stop", projectId: server.project.projectId, chatId });
  const first = await client.waitFor(
    frame => (frame.t === "stop/decision" || frame.t === "stop/stopped") && frame.chatId === chatId,
    "stop request",
    from,
  );
  if (first.t === "stop/decision") {
    const confirmFrom = client.frames.length;
    client.send({ command: "chat/close-stop", projectId: server.project.projectId, chatId });
    await client.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === chatId, "stop confirmed", confirmFrom);
  }
}

const summariesFor = (server: Server, tabId: string, chatId: string) =>
  runtimeOf(server).stoppedChats.stoppedWork(tabId).filter(summary => summary.chatId === chatId);

describe("51-05 recovery after stop (FAIL-01/02, D-06)", () => {
  it("recovers a stopped chat's failed row into this tab's retained work, never a survivor", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-recovery-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      const setup = await failedRowInTwoTabs(server);
      a = setup.a;
      b = setup.b;
      const { tokenA, tokenB, chatId, itemId } = setup;

      // A second live root is the survivor probe: recovery must not touch it
      // and must not create a chat.
      const runtime = runtimeOf(server);
      runtime.consent.grant("two", server.agentDefinitionFor("two"));
      const started = await runtime.application()!.service.startConversation(
        { name: "two", agentDefinition: server.agentDefinitionFor("two") },
        { cwdDir: runtime.canonicalDir },
      );
      assert.equal(started.status, "started");
      await stopChat(a, server, chatId);
      await b.waitFor(frame => frame.t === "stop/ended" && frame.chatId === chatId, "B saw the stop");
      assert.equal(runtime.application()!.registry.get(chatId), undefined, "the origin is stopped");
      const chatIdsBefore = runtime.application()!.registry.all().map(entry => entry.chatId).sort();

      const fromB = b.frames.length;
      b.send({ command: "failed/recover", projectId: server.project.projectId, chatId, itemId, recoveryId: "rS1" });
      const recovered = await b.waitFor(frame => frame.t === "failed-work-outcome", "stopped recovery outcome", fromB);
      assert.equal(recovered.kind, "recovered");
      assert.equal(recovered.destination, "retained");
      assert.equal(recovered.text, "refuse two");
      const recordId = recovered.recordId as string;
      assert.equal(typeof recordId, "string");
      assert.equal(runtime.failedWorkRows(chatId).length, 0, "the failed item was consumed");

      const record = runtime.stoppedChats.stoppedRecord(tokenB, recordId);
      assert.ok(record !== undefined, "B owns the retained destination");
      assert.deepEqual(record!.draft, { kind: "present", text: "refuse two", revision: 1 });
      assert.equal(runtime.stoppedChats.stoppedRecord(tokenA, recordId), undefined, "the record is unknown to A");

      // The inherited stopped-work recovery consumes that same record for B.
      const recoverFrom = b.frames.length;
      b.send({ command: "stop/recover", projectId: server.project.projectId, recordId });
      const retained = await b.waitFor(frame => frame.t === "stop/recovered", "stop/recover after failed recovery", recoverFrom);
      assert.equal(retained.text, "refuse two");
      assert.equal(runtime.stoppedChats.stoppedRecord(tokenB, recordId), undefined, "the inherited recovery consumed it");

      assert.deepEqual(
        runtime.application()!.registry.all().map(entry => entry.chatId).sort(),
        chatIdsBefore,
        "no chat was created or removed by recovery",
      );
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("conflicts with existing retained text and appends into one replacement record", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-recovery-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      const setup = await failedRowInTwoTabs(server);
      a = setup.a;
      b = setup.b;
      const { tokenB, chatId, itemId } = setup;

      b.send({ command: "chat/draft", projectId: server.project.projectId, chatId, text: "old" });
      await delay(100);
      await stopChat(a, server, chatId);
      await b.waitFor(frame => frame.t === "stop/ended" && frame.chatId === chatId, "B saw the stop");
      assert.equal(summariesFor(server, tokenB, chatId).length, 1, "B retained its own pre-stop draft");
      const previous = summariesFor(server, tokenB, chatId)[0]!;

      const conflictFrom = b.frames.length;
      b.send({ command: "failed/recover", projectId: server.project.projectId, chatId, itemId, recoveryId: "rS2" });
      const conflict = await b.waitFor(frame => frame.t === "failed-work-outcome", "retained conflict", conflictFrom);
      assert.equal(conflict.kind, "conflict");
      assert.equal(conflict.destination, "retained");
      const inspectedRevision = conflict.destinationRevision as number;
      assert.equal(summariesFor(server, tokenB, chatId).length, 1, "a conflict creates no record");

      const appendFrom = b.frames.length;
      b.send({
        command: "failed/recover",
        projectId: server.project.projectId,
        chatId,
        itemId,
        recoveryId: "rS3",
        resolution: "append",
        expectedRevision: inspectedRevision,
      });
      const appended = await b.waitFor(frame => frame.t === "failed-work-outcome", "retained append", appendFrom);
      assert.equal(appended.kind, "recovered");
      assert.equal(appended.destination, "retained");
      const replacement = runtimeOf(server).stoppedChats.stoppedRecord(tokenB, appended.recordId as string);
      assert.ok(replacement !== undefined);
      assert.deepEqual(replacement!.draft, { kind: "present", text: "old\nrefuse two", revision: inspectedRevision + 1 });
      assert.equal(summariesFor(server, tokenB, chatId).length, 1, "exactly one retained record for (B, origin chat)");
      assert.equal(runtimeOf(server).stoppedChats.stoppedRecord(tokenB, previous.recordId), undefined, "the replaced record is gone");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("discards a stopped chat's failed row and releases only the item", async function () {
    this.timeout(120_000);
    const server = await failedServer({ tmpPrefix: "acp-failed-recovery-" });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      const setup = await failedRowInTwoTabs(server);
      a = setup.a;
      b = setup.b;
      const { tokenB, chatId, itemId } = setup;
      await stopChat(a, server, chatId);
      await b.waitFor(frame => frame.t === "stop/ended" && frame.chatId === chatId, "B saw the stop");

      const fromB = b.frames.length;
      b.send({ command: "failed/discard", projectId: server.project.projectId, chatId, itemId, recoveryId: "rS4" });
      const discarded = await b.waitFor(frame => frame.t === "failed-work-outcome", "stopped discard", fromB);
      assert.equal(discarded.kind, "discarded");
      assert.equal(runtimeOf(server).failedWorkRows(chatId).length, 0, "the failed item is released");
      assert.equal(summariesFor(server, tokenB, chatId).length, 1, "the inherited retained record is untouched");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });
});
