// 51-08 (QUEUE-02, QUEUE-01, FAIL-01): shared queue controls and stop facts
// over the real standalone server. Any presenting tab removes or clears the
// chat-shared FIFO authoritatively, a delivering item can never be removed,
// turn cancel keeps the queue, and a stopped chat keeps reporting its failed
// work so the section stays reachable.
//
// Every spawned server/agent is disposed in finally; a failed setup disposes
// before rethrowing (AGENTS.md: never leak a child).

import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolatedStandalone, type IsolatedServer } from "./support/isolatedServer.js";
import { createWaitForMarker, waitForChatReady as waitForChatReadyIn, createMarkerReader } from "./support/serverWaits.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import { selectFreshProject } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";

const SMOKE_AGENT = join(process.cwd(), "test/browser/webapp/support/receiptSmokeAgent.ts");


type Project = { projectId: string; canonicalDir: string };

type QueueServer = {
  runtime: IsolatedServer;
  origin: string;
  cookie: string;
  project: Project;
  releasePath: string;
  release2Path: string;
  markerLines(): Promise<string[]>;
  waitForMarker(predicate: (lines: string[]) => boolean, label: string, timeoutMs?: number): Promise<void>;
  waitForChatReady(chatId: string): Promise<void>;
  selectProject(): Promise<Project>;
  agentDefinitionFor(name: string): { command: string; args: string[]; displayName: string; env: Record<string, string> };
  startRoot(name: string): Promise<{ chatId: string }>;
  dispose(): Promise<void>;
};

async function queueServer(): Promise<QueueServer> {
  let markerPath = "";
  let releasePath = "";
  let release2Path = "";
  let agentDefinitionFor: ((displayName: string) => { command: string; args: string[]; displayName: string; env: Record<string, string> }) | undefined;
  const runtime = await startIsolatedStandalone({
    port: 0,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root }) => {
      markerPath = join(root, "smoke-marker.log");
      releasePath = join(root, "smoke-release");
      release2Path = join(root, "smoke-release-2");
      const env: Record<string, string> = {
        SMOKE_MARKER: markerPath,
        SMOKE_RELEASE: releasePath,
        SMOKE_RELEASE_2: release2Path,
      };
      agentDefinitionFor = (displayName: string) => ({ command: process.execPath, args: [SMOKE_AGENT], displayName, env });
      await writeFile(join(root, "agents.json"), JSON.stringify({ one: agentDefinitionFor("Agent One"), two: agentDefinitionFor("Agent Two") }));
    },
  });
  try {
    const agentDefinition = agentDefinitionFor!;
    const url = new URL(runtime.url);
    const origin = url.origin;
    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ token: url.hash.slice(1) }),
    });
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const selectProject = (): Promise<Project> => selectFreshProject<Project>(origin, cookie, runtime.root);
    const project = await selectProject();
    const markerLines = createMarkerReader(markerPath);
    const waitForMarker = createWaitForMarker(markerLines);
    const chats = () => runtime.server.projects.get(project.projectId)?.application()?.registry.all() ?? [];
    const waitForChatReady = (chatId: string): Promise<void> => waitForChatReadyIn(chats, chatId);
    // A second live root of the same project, created host-side (an existing
    // grant means no second consent card).
    const startRoot = async (name: string): Promise<{ chatId: string }> => {
      const projectRuntime = runtime.server.projects.get(project.projectId)!;
      projectRuntime.consent.grant(name, agentDefinition(name));
      const started = await projectRuntime.application()!.service.startConversation(
        { name, agentDefinition: agentDefinition(name) },
        { cwdDir: projectRuntime.canonicalDir },
      );
      assert.equal(started.status, "started");
      return { chatId: (started as { chatId: string }).chatId };
    };
    return { runtime, origin, cookie, project, releasePath, release2Path, markerLines, waitForMarker, waitForChatReady, selectProject, agentDefinitionFor: agentDefinition, startRoot, dispose: runtime.dispose };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

type Server = Awaited<ReturnType<typeof queueServer>>;

const launch = (client: WsClient, server: Server, name: string): Promise<{ chatId: string }> =>
  launchViaConsent(client, server.project.projectId, name);

/** Bind this connection to the project's launcher and return its resume token. */
async function launcherTab(client: WsClient, server: Server, project = server.project): Promise<string> {
  const from = client.frames.length;
  client.send({ command: "webview/ready", projectId: project.projectId });
  const resume = await client.waitFor(frame => frame.t === "tab/resume", "tab/resume", from);
  await client.waitFor(frame => frame.t === "overview", "roots snapshot", from);
  return String(resume.token);
}

const activate = (client: WsClient, server: Server, chatId: string): void =>
  client.send({ command: "overview/activate", projectId: server.project.projectId, chatId });

async function present(client: WsClient, server: Server, chatId: string): Promise<void> {
  const from = client.frames.length;
  activate(client, server, chatId);
  await client.waitFor(
    frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
    "presentation",
    from,
  );
  await client.waitFor(frame => frame.t === "queued-prompts" && frame.chatId === chatId, "tail queue", from);
}

const sendPrompt = (client: WsClient, server: Server, chatId: string, text: string, actionId?: string): void =>
  client.send({
    command: "chat/send",
    projectId: server.project.projectId,
    chatId,
    text,
    ...(actionId !== undefined ? { actionId } : {}),
  });

type QueueItemView = { id: string; preview: string; truncated: boolean; attachments: number; state?: "delivering" };
const itemsOf = (frame: Frame): QueueItemView[] => (frame.items as QueueItemView[] | undefined) ?? [];
const previews = (frame: Frame): string[] => itemsOf(frame).map(item => item.preview);
const rowsOf = (frame: Frame): Array<Record<string, unknown>> => (frame.rows as Array<Record<string, unknown>> | undefined) ?? [];

/** A positive marker: a later overview frame proves any earlier frame has landed. */
async function marker(client: WsClient, server: Server, chatId: string, label: string): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "overview/activate", projectId: server.project.projectId, chatId });
  await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, `marker show-chat (${label})`, from);
}

const queueFrames = (client: WsClient, chatId: string, from: number): Frame[] =>
  client.frames.slice(from).filter(frame => frame.t === "queued-prompts" && frame.chatId === chatId && frame.live === true);

describe("51-08 shared queue controls over the real server (QUEUE-02, D-13)", () => {
  it("lets any presenting tab remove and clear queued work, and every tab sees the same result", async function () {
    this.timeout(120_000);
    const server = await queueServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      b = await connectClient(server.origin, server.cookie);
      await launcherTab(b, server);
      await present(b, server, root.chatId);

      const holdFrom = a.frames.length;
      sendPrompt(a, server, root.chatId, "hold one", "queue-hold-1");
      await a.waitFor(frame => frame.t === "receipt" && frame.actionId === "queue-hold-1" && frame.outcome === "accepted", "hold accepted", holdFrom);
      await server.waitForMarker(lines => lines.includes("prompt-start:hold one"), "gated prompt delivered");

      const queuedFromA = a.frames.length;
      const queuedFromB = b.frames.length;
      sendPrompt(a, server, root.chatId, "q a", "queue-q-a");
      sendPrompt(a, server, root.chatId, "q b", "queue-q-b");
      sendPrompt(a, server, root.chatId, "q c", "queue-q-c");
      const fullA = await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.count === 3,
        "A queue count 3",
        queuedFromA,
      );
      const fullB = await b.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.count === 3,
        "B queue count 3",
        queuedFromB,
      );
      assert.deepEqual(previews(fullA), ["q a", "q b", "q c"]);
      assert.deepEqual(previews(fullB), ["q a", "q b", "q c"]);
      const removedId = itemsOf(fullB)[1]!.id;

      // Tab B removes tab A's item: both tabs get the authoritative result.
      const removeFromA = a.frames.length;
      const removeFromB = b.frames.length;
      b.send({ command: "chat/queue-remove", projectId: server.project.projectId, chatId: root.chatId, id: removedId });
      for (const [client, from, label] of [[a, removeFromA, "A"], [b, removeFromB, "B"]] as const) {
        const frame = await client.waitFor(
          candidate => candidate.t === "queued-prompts" && candidate.chatId === root.chatId && candidate.lastDelta === "removed",
          `${label} removal`,
          from,
        );
        assert.equal(frame.live, true);
        assert.equal(frame.count, 2);
        assert.deepEqual(previews(frame), ["q a", "q c"]);
      }

      // Repeating the same remove changes nothing and announces nothing.
      const repeatFromA = a.frames.length;
      const repeatFromB = b.frames.length;
      b.send({ command: "chat/queue-remove", projectId: server.project.projectId, chatId: root.chatId, id: removedId });
      await marker(b, server, root.chatId, "repeat remove");
      assert.deepEqual(queueFrames(a, root.chatId, repeatFromA), [], "A sees no second removal");
      assert.deepEqual(queueFrames(b, root.chatId, repeatFromB), [], "B sees no second removal");

      // Clear from B: empty queue afterwards, and releasing the held turn
      // delivers only the turn that was already running.
      const clearFromA = a.frames.length;
      const clearFromB = b.frames.length;
      b.send({ command: "chat/queue-clear", projectId: server.project.projectId, chatId: root.chatId });
      const clearedA = await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.lastDelta === "cleared",
        "A cleared",
        clearFromA,
      );
      const clearedB = await b.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.lastDelta === "cleared",
        "B cleared",
        clearFromB,
      );
      assert.equal(clearedA.count, 0);
      assert.equal(clearedB.count, 0);

      await writeFile(server.releasePath, "");
      await server.waitForMarker(lines => lines.includes("prompt-held"), "held turn settled");
      await delay(300);
      const promptStarts = (await server.markerLines()).filter(line => line.startsWith("prompt-start:"));
      assert.deepEqual(promptStarts, ["prompt-start:hold one"], "cleared items are never delivered");

      // A forged chat id is a silent no-op for both tabs.
      const forgedFromA = a.frames.length;
      const forgedFromB = b.frames.length;
      b.send({ command: "chat/queue-remove", projectId: server.project.projectId, chatId: "chat-forged", id: removedId });
      await marker(b, server, root.chatId, "forged chat");
      assert.deepEqual(queueFrames(a, root.chatId, forgedFromA), [], "A sees nothing for a forged chat");
      assert.deepEqual(queueFrames(b, root.chatId, forgedFromB), [], "B sees nothing for a forged chat");

      // A claim for another project is refused before dispatch.
      const otherProject = await server.selectProject();
      const foreignFromA = a.frames.length;
      const foreignFromB = b.frames.length;
      b.send({ command: "chat/queue-clear", projectId: otherProject.projectId, chatId: root.chatId });
      await marker(b, server, root.chatId, "foreign project");
      assert.deepEqual(queueFrames(a, root.chatId, foreignFromA), [], "A sees nothing for another project");
      assert.deepEqual(queueFrames(b, root.chatId, foreignFromB), [], "B sees nothing for another project");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("queued submissions never raise Sending… (queue-steer §5.4, §11.13)", () => {
  it("a queued browser submission while a turn is held keeps its accepted receipt and raises no Sending", async function () {
    this.timeout(120_000);
    const server = await queueServer();
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      sendPrompt(a, server, root.chatId, "hold one", "hold-no-sending");
      await a.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "hold-no-sending" && frame.outcome === "accepted",
        "hold accepted",
      );
      await server.waitForMarker(lines => lines.includes("prompt-start:hold one"), "held turn delivered");

      const from = a.frames.length;
      sendPrompt(a, server, root.chatId, "queued no sending", "queued-no-sending");
      const accepted = await a.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "queued-no-sending" && frame.outcome === "accepted",
        "queued accepted",
        from,
      );
      assert.equal(accepted.outcome, "accepted", "the queued receipt stays accepted until delivery");
      const queued = await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.count === 1,
        "queued projection push",
        from,
      );
      assert.equal(itemsOf(queued)[0]!.preview, "queued no sending");
      assert.equal(queued.live, true, "the membership change is live");
      await delay(300);
      const frames = a.frames.slice(from);
      assert.equal(
        frames.some(frame => frame.t === "message/set"
          && (frame.message as { code?: string } | undefined)?.code === "delivery.sending"),
        false,
        "a queued submission never raises Sending…",
      );
      const receipts = frames.filter(frame => frame.t === "receipt" && frame.actionId === "queued-no-sending");
      assert.equal(receipts.length, 1, "only the accepted receipt so far");
      assert.equal(receipts[0]!.outcome, "accepted");

      await writeFile(server.releasePath, "");
      await server.waitForMarker(lines => lines.includes("prompt-held"), "held turn released");
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("queued-message full text on demand over the real server", () => {
  it("answers chat/queue-show only on the requesting connection, with present text or absent for forged ids", async function () {
    this.timeout(120_000);
    const server = await queueServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      b = await connectClient(server.origin, server.cookie);
      await launcherTab(b, server);
      await present(b, server, root.chatId);

      sendPrompt(a, server, root.chatId, "hold one", "show-hold-1");
      await a.waitFor(frame => frame.t === "receipt" && frame.actionId === "show-hold-1" && frame.outcome === "accepted", "hold accepted");
      await server.waitForMarker(lines => lines.includes("prompt-start:hold one"), "gated prompt delivered");

      const fullText = `${"Q".repeat(280)}TAIL-ONLY-FULL`;
      const queuedFromA = a.frames.length;
      const queuedFromB = b.frames.length;
      sendPrompt(a, server, root.chatId, fullText, "show-long");
      const queuedA = await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.count === 1,
        "A queue count 1",
        queuedFromA,
      );
      await b.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.count === 1,
        "B queue count 1",
        queuedFromB,
      );
      const item = itemsOf(queuedA)[0]!;
      assert.equal(item.preview.length, 280);
      assert.equal(item.truncated, true);
      assert.ok(!JSON.stringify(queuedA).includes("TAIL-ONLY-FULL"), "full tail never rides queued-prompts");

      await marker(b, server, root.chatId, "queue settled");
      const showFromA = a.frames.length;
      const showFromB = b.frames.length;
      b.send({ command: "chat/queue-show", projectId: server.project.projectId, chatId: root.chatId, id: item.id });
      const answer = await b.waitFor(
        frame => frame.t === "queued-prompt-text" && frame.chatId === root.chatId && frame.id === item.id,
        "B full text answer",
        showFromB,
      );
      assert.deepEqual(
        { status: answer.status, text: answer.text },
        { status: "present", text: fullText },
        "present answer carries the exact full text",
      );
      await delay(150);
      assert.deepEqual(a.frames.slice(showFromA).filter(frame => frame.t === "queued-prompt-text"), [],
        "the full text is never broadcast to the other connection");
      assert.deepEqual(
        [...a.frames.slice(showFromA), ...b.frames.slice(showFromB)].filter(frame => frame.t === "queued-prompts"),
        [],
        "queue-show never pushes queued-prompts",
      );

      const forgedFromA = a.frames.length;
      const forgedFromB = b.frames.length;
      b.send({ command: "chat/queue-show", projectId: server.project.projectId, chatId: root.chatId, id: "q-forged" });
      const absent = await b.waitFor(
        frame => frame.t === "queued-prompt-text" && frame.chatId === root.chatId && frame.id === "q-forged",
        "B forged answer",
        forgedFromB,
      );
      assert.equal(absent.status, "absent");
      assert.equal("text" in absent, false, "absent carries no text field");
      await delay(150);
      assert.deepEqual(a.frames.slice(forgedFromA).filter(frame => frame.t === "queued-prompt-text"), [],
        "forged answers also stay on the requesting connection");

      await writeFile(server.releasePath, "");
      await server.waitForMarker(lines => lines.includes("prompt-held"), "held turn settled");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("51-08 delivering guard and stop clearance over the real server (QUEUE-02, D-12)", () => {
  it("never removes the delivering item and clears only the still-queued rows", async function () {
    this.timeout(120_000);
    const server = await queueServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      b = await connectClient(server.origin, server.cookie);
      await launcherTab(b, server);
      await present(b, server, root.chatId);

      sendPrompt(a, server, root.chatId, "hold one", "deliver-hold-1");
      await a.waitFor(frame => frame.t === "receipt" && frame.actionId === "deliver-hold-1" && frame.outcome === "accepted", "hold accepted");
      await server.waitForMarker(lines => lines.includes("prompt-start:hold one"), "gated prompt delivered");

      const queuedFrom = a.frames.length;
      sendPrompt(a, server, root.chatId, "hold2 two", "deliver-hold-2");
      sendPrompt(a, server, root.chatId, "q x", "deliver-q-x");
      const queued = await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.count === 2,
        "two queued",
        queuedFrom,
      );
      assert.deepEqual(previews(queued), ["hold2 two", "q x"]);

      await writeFile(server.releasePath, "");
      await server.waitForMarker(lines => lines.includes("prompt-start:hold2 two"), "queued delivery in flight");
      const delivering = await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.live === true
          && itemsOf(frame).some(item => item.state === "delivering"),
        "delivering projection",
        queuedFrom,
      );
      const deliveringItem = itemsOf(delivering).find(item => item.state === "delivering")!;
      assert.equal(deliveringItem.preview, "hold2 two");
      assert.equal(delivering.count, 1, "only the still-queued row is counted beside the handoff row");

      // Removing the delivering id is a no-op: it already left the queue.
      const removeFromA = a.frames.length;
      const removeFromB = b.frames.length;
      b.send({ command: "chat/queue-remove", projectId: server.project.projectId, chatId: root.chatId, id: deliveringItem.id });
      await delay(400);
      // The hand-over itself may still report "delivered" here.
      const removals = (client: WsClient, from: number) =>
        queueFrames(client, root.chatId, from).filter(frame => frame.lastDelta !== "delivered");
      assert.deepEqual(removals(a, removeFromA), [], "A sees no removal of the delivering row");
      assert.deepEqual(removals(b, removeFromB), [], "B sees no removal of the delivering row");

      // Clear removes the still-queued row and never the delivering one.
      const clearFromA = a.frames.length;
      const clearFromB = b.frames.length;
      b.send({ command: "chat/queue-clear", projectId: server.project.projectId, chatId: root.chatId });
      for (const [client, from, label] of [[a, clearFromA, "A"], [b, clearFromB, "B"]] as const) {
        const frame = await client.waitFor(
          candidate => candidate.t === "queued-prompts" && candidate.chatId === root.chatId && candidate.lastDelta === "cleared",
          `${label} clear`,
          from,
        );
        assert.equal(frame.count, 0);
        assert.deepEqual(itemsOf(frame), []);
      }

      await writeFile(server.release2Path, "");
      await server.waitForMarker(lines => lines.filter(line => line === "prompt-held").length >= 2, "both holds settled");
      const starts = (await server.markerLines()).filter(line => line.startsWith("prompt-start:"));
      assert.ok(starts.includes("prompt-start:hold2 two"), "the delivering item still delivered");
      assert.equal(starts.includes("prompt-start:q x"), false, "the cleared item never delivered");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps the queue on a turn cancel and reports the stop clearance once per tab", async function () {
    this.timeout(120_000);
    const server = await queueServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      b = await connectClient(server.origin, server.cookie);
      await launcherTab(b, server);
      await present(b, server, root.chatId);

      // One failed row the stop must preserve, produced by a direct refusal.
      const failFrom = a.frames.length;
      sendPrompt(a, server, root.chatId, "refuse one", "stop-refuse-1");
      await a.waitFor(frame => frame.t === "receipt" && frame.actionId === "stop-refuse-1" && frame.outcome === "accepted", "refusal accepted");
      await writeFile(server.releasePath, "");
      await a.waitFor(frame => frame.t === "failed-work" && frame.chatId === root.chatId && rowsOf(frame).length === 1, "failed row", failFrom);
      await rm(server.releasePath, { force: true });

      // A running turn with two still-queued rows.
      sendPrompt(a, server, root.chatId, "hold one", "stop-hold-1");
      await server.waitForMarker(lines => lines.includes("prompt-start:hold one"), "gated prompt delivered");
      const queueFrom = a.frames.length;
      sendPrompt(a, server, root.chatId, "q a", "stop-q-a");
      sendPrompt(a, server, root.chatId, "q b", "stop-q-b");
      await a.waitFor(frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.count === 2, "two queued", queueFrom);

      // A turn cancel keeps the queue and produces no queue notice.
      const turn = [...a.frames].reverse().find(frame =>
        frame.t === "turn" && frame.chatId === root.chatId && frame.identity !== null && frame.identity !== undefined);
      assert.ok(turn !== undefined, "the live turn carries its captured identity");
      const identity = turn.identity as { generation: number; turnToken: number };
      const cancelFrom = a.frames.length;
      a.send({
        command: "chat/cancel-turn",
        projectId: server.project.projectId,
        chatId: root.chatId,
        generation: identity.generation,
        turnToken: identity.turnToken,
      });
      await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId
          && frame.lastDelta === "paused" && frame.paused === true && frame.count === 2,
        "turn cancel pauses the queue",
        cancelFrom,
      );
      await delay(200);
      assert.equal(queueFrames(a, root.chatId, cancelFrom).length, 1, "a turn cancel sends one paused projection");
      assert.equal(queueFrames(a, root.chatId, cancelFrom)[0]!.live, true);

      // Stop asks because of the turn and the queue; the confirm reports the
      // count once per tab and preserves the failed row.
      const askFrom = a.frames.length;
      a.send({ command: "chat/stop", projectId: server.project.projectId, chatId: root.chatId });
      await a.waitFor(frame => frame.t === "stop/decision" && frame.chatId === root.chatId, "stop decision", askFrom);

      const stopFromA = a.frames.length;
      const stopFromB = b.frames.length;
      a.send({ command: "chat/close-stop", projectId: server.project.projectId, chatId: root.chatId });
      const stoppedA = await a.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "A stopped", stopFromA);
      const endedB = await b.waitFor(frame => frame.t === "stop/ended" && frame.chatId === root.chatId, "B ended", stopFromB);
      const stoppedB = await b.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "B stopped", stopFromB);
      for (const [frame, label] of [[stoppedA, "A stop/stopped"], [endedB, "B stop/ended"], [stoppedB, "B stop/stopped"]] as const) {
        assert.equal(frame.clearedQueued, 2, `${label} reports both still-queued rows`);
        assert.equal(frame.failedWork, true, `${label} reports the preserved failed work`);
      }
      const stopFrames = JSON.stringify([...a.frames.slice(stopFromA), ...b.frames.slice(stopFromB)]);
      assert.equal(stopFrames.includes("Queued messages cleared: this chat was closed."), false, "no aggregated transcript notice");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("51-08 failed work after chat stop (FAIL-01, D-06, A-P1)", () => {
  it("keeps the stopping and ended-root tabs on the stopped surface with the failed rows reachable", async function () {
    this.timeout(120_000);
    const server = await queueServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let resumed: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const root = await launch(a, server, "one");
      await server.startRoot("two");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      b = await connectClient(server.origin, server.cookie);
      const token = await launcherTab(b, server);
      await present(b, server, root.chatId);

      const failFrom = a.frames.length;
      sendPrompt(a, server, root.chatId, "refuse one", "stopped-refuse-1");
      await a.waitFor(frame => frame.t === "receipt" && frame.actionId === "stopped-refuse-1" && frame.outcome === "accepted", "refusal accepted");
      await writeFile(server.releasePath, "");
      const failedRow = await a.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === root.chatId && rowsOf(frame).length === 1,
        "failed row",
        failFrom,
      );
      const itemId = String(rowsOf(failedRow)[0]!.itemId);
      await rm(server.releasePath, { force: true });

      const stopFromA = a.frames.length;
      const stopFromB = b.frames.length;
      a.send({ command: "chat/stop", projectId: server.project.projectId, chatId: root.chatId });
      const stoppedA = await a.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "A stopped", stopFromA);
      assert.equal(stoppedA.failedWork, true, "the stop names the preserved failed work");
      const postStop = await a.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === root.chatId && rowsOf(frame).length === 1,
        "A rows after the stop",
        stopFromA,
      );
      assert.equal(String(rowsOf(postStop)[0]!.itemId), itemId, "the same row stays reachable");
      // A-P1: the stopping tab does NOT auto-present the surviving successor.
      const showFramesA = a.frames.slice(stopFromA).filter(frame => frame.t === "view" && frame.view === "show-chat");
      assert.deepEqual(showFramesA, [], "the stopping tab stays on the stopped surface");

      const endedB = await b.waitFor(frame => frame.t === "stop/ended" && frame.chatId === root.chatId, "B ended", stopFromB);
      assert.equal(endedB.failedWork, true);
      await b.waitFor(frame => frame.t === "failed-work" && frame.chatId === root.chatId && rowsOf(frame).length === 1, "B rows", stopFromB);

      // A tab that was viewing the chat and resumes still lands on the
      // stopped surface with the failed rows.
      b.ws.terminate();
      b = undefined;
      await delay(200);
      resumed = await connectClient(server.origin, server.cookie);
      const resumeFrom = resumed.frames.length;
      resumed.send({ command: "webview/ready", projectId: server.project.projectId, resumeToken: token });
      const resume = await resumed.waitFor(frame => frame.t === "tab/resume", "resume", resumeFrom);
      assert.equal(resume.status, "resumed");
      await resumed.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "resumed stopped surface", resumeFrom);
      await resumed.waitFor(
        frame => frame.t === "failed-work" && frame.chatId === root.chatId && rowsOf(frame).length === 1,
        "resumed failed rows",
        resumeFrom,
      );

      const recoveredFrom = a.frames.length;
      a.send({
        command: "failed/recover",
        projectId: server.project.projectId,
        chatId: root.chatId,
        itemId,
        recoveryId: "stopped-recover-1",
      });
      const recovered = await a.waitFor(frame => frame.t === "failed-work-outcome", "recovery outcome", recoveredFrom);
      assert.equal(recovered.kind, "recovered");
      assert.equal(recovered.destination, "retained", "a stopped chat recovers into retained work");

    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      resumed?.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps the shipped successor navigation when the stopped chat has no failed rows", async function () {
    this.timeout(120_000);
    const server = await queueServer();
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const root = await launch(a, server, "one");
      const successor = await server.startRoot("two");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);

      const stopFrom = a.frames.length;
      a.send({ command: "chat/stop", projectId: server.project.projectId, chatId: root.chatId });
      const stopped = await a.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped", stopFrom);
      assert.equal(stopped.failedWork, false);
      assert.equal(stopped.clearedQueued, 0);
      const show = await a.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === successor.chatId,
        "successor presentation",
        stopFrom,
      );
      assert.equal(show.chatId, successor.chatId);
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("chat/queue-resume over the real server (queue-steer §5.5)", () => {
  it("Send queued clears a Stop pause; the idle head drains and delivery continues", async function () {
    this.timeout(120_000);
    const server = await queueServer();
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.project.projectId });
      await a.waitFor(frame => frame.t === "tab/resume", "tab/resume", readyFrom);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      sendPrompt(a, server, root.chatId, "hold one", "resume-hold-1");
      await a.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "resume-hold-1" && frame.outcome === "accepted",
        "hold accepted",
      );
      await server.waitForMarker(lines => lines.includes("prompt-start:hold one"), "held prompt delivered");
      sendPrompt(a, server, root.chatId, "q a", "resume-q-a");
      await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId
          && frame.lastDelta === "enqueued" && frame.count === 1,
        "one queued",
      );
      const turn = [...a.frames].reverse().find(frame =>
        frame.t === "turn" && frame.chatId === root.chatId && frame.identity !== null && frame.identity !== undefined);
      assert.ok(turn !== undefined, "the live turn carries its captured identity");
      const identity = turn.identity as { generation: number; turnToken: number };
      const pausedFrom = a.frames.length;
      a.send({
        command: "chat/cancel-turn",
        projectId: server.project.projectId,
        chatId: root.chatId,
        generation: identity.generation,
        turnToken: identity.turnToken,
      });
      const paused = await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId
          && frame.lastDelta === "paused" && frame.paused === true,
        "paused projection",
        pausedFrom,
      );
      assert.equal(paused.count, 1, "the queued row stays");

      const resumedFrom = a.frames.length;
      a.send({ command: "chat/queue-resume", projectId: server.project.projectId, chatId: root.chatId });
      const resumed = await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.lastDelta === "resumed",
        "resumed projection",
        resumedFrom,
      );
      assert.equal(resumed.paused, undefined, "Send queued clears the pause");
      assert.equal(resumed.count, 1);

      // The turn is still active; release the held turn so the resumed head drains.
      await writeFile(server.releasePath, "");
      await server.waitForMarker(lines => lines.includes("prompt-start:q a"), "resumed head delivered");
      await server.waitForMarker(lines => lines.includes("prompt-sent"), "resumed head finished");
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("tab resume with queued records never re-raises Sending… (queue-steer §5.4)", () => {
  it("postReceipts excludes queued accepted records from the Sending claim", async function () {
    this.timeout(120_000);
    const server = await queueServer();
    let a: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.project.projectId });
      const resume = await a.waitFor(frame => frame.t === "tab/resume", "tab/resume", readyFrom);
      const token = String(resume.token);
      const root = await launch(a, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      sendPrompt(a, server, root.chatId, "hold one", "receipt-hold-1");
      await a.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "receipt-hold-1" && frame.outcome === "accepted",
        "hold accepted",
      );
      await server.waitForMarker(lines => lines.includes("prompt-start:hold one"), "held prompt delivered");
      sendPrompt(a, server, root.chatId, "queued record", "receipt-queued-1");
      await a.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "receipt-queued-1" && frame.outcome === "accepted",
        "queued accepted",
      );
      await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId && frame.live === true && frame.count === 1,
        "live queue push",
      );

      // Settle the direct turn via Stop so only the queued accepted record remains.
      const turn = [...a.frames].reverse().find(frame =>
        frame.t === "turn" && frame.chatId === root.chatId && frame.identity !== null && frame.identity !== undefined);
      assert.ok(turn !== undefined, "the live turn carries its captured identity");
      const identity = turn.identity as { generation: number; turnToken: number };
      a.send({
        command: "chat/cancel-turn",
        projectId: server.project.projectId,
        chatId: root.chatId,
        generation: identity.generation,
        turnToken: identity.turnToken,
      });
      await writeFile(server.releasePath, "");
      await a.waitFor(
        frame => frame.t === "receipt" && frame.actionId === "receipt-hold-1" && frame.outcome === "sent",
        "direct hold settled sent",
      );
      await a.waitFor(
        frame => frame.t === "queued-prompts" && frame.chatId === root.chatId
          && frame.lastDelta === "paused" && frame.paused === true,
        "queue paused with the queued record",
      );

      a.ws.terminate();
      a = undefined;
      await delay(200);
      c = await connectClient(server.origin, server.cookie);
      const from = c.frames.length;
      c.send({
        command: "webview/ready",
        projectId: server.project.projectId,
        resumeToken: token,
        mountedChatId: root.chatId,
      });
      await c.waitFor(frame => frame.t === "tab/resume", "resumed tab", from);
      const receipts = await c.waitFor(frame => frame.t === "receipts", "receipts push", from);
      assert.ok(
        (receipts.receipts as Array<{ actionId?: string }>).some(entry => entry.actionId === "receipt-queued-1"),
        "the queued record still rides the receipts push",
      );
      await delay(350);
      const frames = c.frames.slice(from);
      assert.equal(
        frames.some(frame => frame.t === "message/set"
          && (frame.message as { code?: string } | undefined)?.code === "delivery.sending"),
        false,
        "a queued accepted record never re-raises Sending… on resume",
      );
    } finally {
      a?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });
});
