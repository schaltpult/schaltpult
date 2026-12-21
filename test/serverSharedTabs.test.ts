// 48-09 (TAB-01/TAB-02): two connections on ONE project share the runtime,
// the process, the transcript, the interactions audit, the lifecycle and the
// queued count — while drafts and partial form values stay per connection.
//
// Every spawned server/agent is disposed in finally; a failed setup disposes
// before rethrowing (never leak a child).

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { createWaitForMarker, waitForChatReady as waitForChatReadyIn, createMarkerReader } from "./support/serverWaits.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { tabNoticesIn } from "./support/tabNotices.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";
import { SMOKE_AGENT } from "./support/smokeAgents.js";



type Project = { projectId: string; canonicalDir: string };

async function sharedServer(options: { delayNewMs?: number } = {}) {
  let markerPath = "";
  let projectDir = "";
  const runtime = await startIsolatedStandalone({
    port: 0,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root, projectDir: makeProjectDir }) => {
      markerPath = join(root, "smoke-marker.log");
      projectDir = await makeProjectDir();
      const env: Record<string, string> = { SMOKE_MARKER: markerPath };
      if (options.delayNewMs !== undefined) env.SMOKE_DELAY_NEW_MS = String(options.delayNewMs);
      const agentDefinition = (displayName: string) => ({ command: process.execPath, args: [SMOKE_AGENT], displayName, env });
      await writeFile(join(root, "agents.json"), JSON.stringify({ one: agentDefinition("Agent One"), two: agentDefinition("Agent Two") }));
    },
  });
  try {
    const url = new URL(runtime.url);
    const origin = url.origin;
    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ token: url.hash.slice(1) }),
    });
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const response = await fetch(`${origin}/api/projects/select`, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ directory: projectDir }),
    });
    assert.equal(response.status, 200);
    const project = (await response.json()) as Project;
    const markerLines = createMarkerReader(markerPath);
    const waitForMarker = createWaitForMarker(markerLines);
    const chats = () => runtime!.server.projects.get(project.projectId)?.application()?.registry.all() ?? [];
    const waitForChatReady = (chatId: string): Promise<void> => waitForChatReadyIn(chats, chatId);
    return { runtime, origin, cookie, project, markerLines, waitForMarker, chats, waitForChatReady, dispose: runtime.dispose };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

type Server = Awaited<ReturnType<typeof sharedServer>>;

const launch = (client: WsClient, server: Server, name: string): Promise<{ chatId: string }> =>
  launchViaConsent(client, server.project.projectId, name, { fromPresentedChat: true });

/** Bind this connection to the project's launcher without presenting a root. */
async function launcherTab(client: WsClient, server: Server): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "webview/ready", projectId: server.project.projectId });
  await client.waitFor(frame => frame.t === "overview", "roots snapshot", from);
}

const activate = (client: WsClient, server: Server, chatId: string): void =>
  client.send({ command: "overview/activate", projectId: server.project.projectId, chatId });

const rename = (client: WsClient, server: Server, chatId: string, title: string): void =>
  client.send({ command: "overview/rename", projectId: server.project.projectId, chatId, title });

type OverviewFrame = Frame & { snapshot: { cards: Array<Record<string, unknown>>; selection: unknown } };

const overviewCards = (frame: Frame): Array<Record<string, unknown>> =>
  (frame as OverviewFrame).snapshot?.cards ?? [];

const latestOverview = (client: WsClient, from = 0): OverviewFrame | undefined =>
  client.frames.slice(from).filter(frame => frame.t === "overview").at(-1) as OverviewFrame | undefined;

const cardOf = (client: WsClient, chatId: string, from = 0): Record<string, unknown> | undefined =>
  overviewCards(latestOverview(client, from) ?? {}).find(card => card.chatId === chatId);

const interactionsFrame = (client: WsClient, chatId: string, from: number, predicate?: (frame: Frame) => boolean): Promise<Frame> =>
  client.waitFor(frame => frame.t === "interactions" && frame.chatId === chatId && (predicate?.(frame) ?? true), "interactions frame", from);

const pendingOf = (frame: Frame): Array<Record<string, unknown>> => frame.interactions as Array<Record<string, unknown>>;
const settledOf = (frame: Frame): Array<Record<string, unknown>> => frame.settled as Array<Record<string, unknown>>;

const projection = (frame: Frame) => ({
  interactions: frame.interactions,
  settled: frame.settled,
  settledElicitations: frame.settledElicitations,
  autoApprove: frame.autoApprove,
  generation: frame.generation,
});

const opFrames = (client: WsClient, chatId: string, from: number): Array<Record<string, unknown>> =>
  client.frames.slice(from).filter(frame => frame.t === "op" && frame.chatId === chatId);

const lastTurn = (client: WsClient, chatId: string, from: number): Frame | undefined =>
  client.frames.slice(from).filter(frame => frame.t === "turn" && frame.chatId === chatId).at(-1);

describe("shared facts and per-tab ownership (48-09, TAB-01/TAB-02)", () => {
  it("two tabs share one runtime, transcript, interaction audit, lifecycle and queued count", async function () {
    this.timeout(90_000);
    const server = await sharedServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      await launcherTab(clientB, server);
      const root = await launch(clientA, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);

      // B presents the same root through the one presentation primitive.
      const presentFrom = clientB.frames.length;
      activate(clientB, server, root.chatId);
      await clientB.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId,
        "B presentation",
        presentFrom,
      );
      await interactionsFrame(clientB, root.chatId, presentFrom);

      await server.waitForMarker(lines => lines.includes("agent-started"), "agent started");
      assert.equal(server.chats().length, 1, "one registry entry for the root");

      const fromA = clientA.frames.length;
      const fromB = clientB.frames.length;
      clientA.send({ command: "chat/send", projectId: server.project.projectId, chatId: root.chatId, text: "please permission" });

      const permissionA = await interactionsFrame(
        clientA, root.chatId, fromA, frame => pendingOf(frame).some(card => card.kind === "permission"),
      );
      const permissionB = await interactionsFrame(
        clientB, root.chatId, fromB, frame => pendingOf(frame).some(card => card.kind === "permission"),
      );
      // Same pending ids, same request ids, same lifecycle generation.
      assert.deepEqual(projection(permissionB), projection(permissionA));
      const permissionCard = pendingOf(permissionA).find(card => card.kind === "permission")!;
      assert.equal(typeof permissionCard.interactionId, "string");
      assert.ok(
        typeof permissionCard.requestId === "string" || typeof permissionCard.requestId === "number",
        "the typed wire owner id rides the card",
      );

      // A answers once; both connections receive the same settled audit.
      clientA.send({
        command: "chat/permission-answer",
        projectId: server.project.projectId,
        chatId: root.chatId,
        interactionId: permissionCard.interactionId,
        requestId: permissionCard.requestId,
        generation: permissionA.generation,
        optionId: "allow",
      });
      const settledA = await interactionsFrame(clientA, root.chatId, fromA, frame => settledOf(frame).length === 1);
      const settledB = await interactionsFrame(clientB, root.chatId, fromB, frame => settledOf(frame).length === 1);
      assert.deepEqual(projection(settledB), projection(settledA));
      assert.deepEqual(settledOf(settledB), settledOf(settledA));
      await server.waitForMarker(lines => lines.includes("prompt-done"), "prompt done");

      // One process and one session/new for the one root behind two connections.
      const markers = await server.markerLines();
      assert.equal(markers.filter(line => line === "agent-started").length, 1, "one spawned process");
      assert.equal(markers.filter(line => line === "session-new").length, 1, "one session/new");

      // The transcript op sequence (item ids and revisions) is identical.
      const opsA = opFrames(clientA, root.chatId, fromA);
      const opsB = opFrames(clientB, root.chatId, fromB);
      assert.ok(opsA.length > 0, "the transcript streamed to both tabs");
      assert.deepEqual(opsB, opsA, "identical op sequence and revisions");

      // Lifecycle frames converge on the same shared state.
      const turnA = lastTurn(clientA, root.chatId, fromA);
      const turnB = lastTurn(clientB, root.chatId, fromB);
      assert.ok(turnA !== undefined && turnB !== undefined, "both tabs received the lifecycle");
      assert.deepEqual(turnB, turnA);

      // The shared queued count agrees in both snapshots.
      const cardA = cardOf(clientA, root.chatId, fromA);
      const cardB = cardOf(clientB, root.chatId, fromB);
      assert.ok(cardA !== undefined && cardB !== undefined);
      assert.equal(typeof cardA.queued, "number");
      assert.equal(cardB.queued, cardA.queued);
      assert.equal(cardB.primary, cardA.primary);
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });

  it("a first send in flight shows Creating session in every tab with no notice and no focus change", async function () {
    this.timeout(90_000);
    const server = await sharedServer({ delayNewMs: 1_500 });
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      await launcherTab(clientB, server);
      const root = await launch(clientA, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      await clientB.waitFor(
        frame => frame.t === "overview" && overviewCards(frame).some(card => card.chatId === root.chatId),
        "B sees the created root",
      );

      const fromA = clientA.frames.length;
      const fromB = clientB.frames.length;
      clientA.send({ command: "chat/send", projectId: server.project.projectId, chatId: root.chatId, text: "first send" });

      const creating = (frame: Frame): boolean =>
        frame.t === "overview" && overviewCards(frame).some(card => card.chatId === root.chatId && card.primary === "creating-session");
      const [creatingA, creatingB] = await Promise.all([
        clientA.waitFor(creating, "A creating-session", fromA),
        clientB.waitFor(creating, "B creating-session", fromB),
      ]);
      for (const frame of [creatingA, creatingB]) {
        const card = overviewCards(frame).find(candidate => candidate.chatId === root.chatId)!;
        assert.equal(card.primary, "creating-session", "the shared first-send fact reaches every tab");
        assert.equal(card.detail, "Preparing the first message");
      }

      // B's launcher view and focus stay put, and no cross-tab notice is minted for a send.
      const afterB = clientB.frames.slice(fromB);
      assert.deepEqual(afterB.filter(frame => frame.t === "view"), [], "no presentation change in this tab");
      assert.deepEqual(tabNoticesIn(afterB), [], "a first send is not other-tab news");
      assert.deepEqual(latestOverview(clientB, fromB)!.snapshot.selection, { t: "none" }, "selection unchanged");

      await server.waitForMarker(lines => lines.includes("session-new"), "session-new");
      await server.waitForMarker(lines => lines.includes("prompt-done"), "prompt done");
      assert.equal((await server.markerLines()).filter(line => line === "session-new").length, 1);
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });

  it("per-tab draft and partial form values never cross the wire and round-trip exactly", async function () {
    this.timeout(120_000);
    const server = await sharedServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      await launcherTab(clientB, server);
      const root = await launch(clientA, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      const presentFrom = clientB.frames.length;
      activate(clientB, server, root.chatId);
      await clientB.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId,
        "B presentation",
        presentFrom,
      );

      // TAB-02 encoding edge: combining mark, ZWJ emoji, astral-plane letter —
      // the exact JS string, never normalized.
      const DRAFT = `b-only-9f3a e\u0301 \u{1F469}\u{1F3FD}\u200D\u{1F4BB} \u{1D518}`;
      const PARTIAL_NOTE = "b-partial-7c1e";
      clientB.send({ command: "chat/draft", projectId: server.project.projectId, chatId: root.chatId, text: DRAFT });
      await delay(100);

      // A's rename and first send are shared news; B's private input is not.
      rename(clientA, server, root.chatId, "Shared plan");
      clientA.send({ command: "chat/send", projectId: server.project.projectId, chatId: root.chatId, text: "elicitation:" });
      const formFrame = await interactionsFrame(
        clientB, root.chatId, presentFrom,
        frame => pendingOf(frame).some(card => card.kind === "elicitation" && card.mode === "form"),
      );
      const form = pendingOf(formFrame).find(card => card.kind === "elicitation" && card.mode === "form")!;
      clientB.send({
        command: "chat/partial-form",
        projectId: server.project.projectId,
        chatId: root.chatId,
        interactionId: form.interactionId,
        values: { note: PARTIAL_NOTE, urgent: true },
      });
      await delay(100);

      // A second root gives B a real switch-away target.
      const other = await launch(clientA, server, "two");
      await server.waitForMarker(lines => lines.filter(line => line === "initialize").length >= 2, "second agent initialized");
      await clientB.waitFor(
        frame => frame.t === "overview" && overviewCards(frame).some(candidate => candidate.chatId === other.chatId),
        "B sees the second root",
      );

      const awayFrom = clientB.frames.length;
      activate(clientB, server, other.chatId);
      await clientB.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === other.chatId,
        "B switch away",
        awayFrom,
      );

      const backFrom = clientB.frames.length;
      activate(clientB, server, root.chatId);
      const returned = await clientB.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId,
        "B switch back",
        backFrom,
      );
      assert.equal(returned.draft, DRAFT, "the exact JS string round-trips (no Unicode normalization)");

      const restored = await clientB.waitFor(
        frame => frame.t === "interactions"
          && frame.chatId === root.chatId
          && (frame.partialForms as Record<string, unknown> | undefined)?.[String(form.interactionId)] !== undefined,
        "B partial values repushed",
        backFrom,
      );
      assert.deepEqual(
        (restored.partialForms as Record<string, Record<string, unknown>>)[String(form.interactionId)],
        { note: PARTIAL_NOTE, urgent: true },
        "B's own partial values come back verbatim",
      );

      // T-48-23 deny-list: the other connection never receives either value.
      const wireA = JSON.stringify(clientA.frames);
      assert.equal(wireA.includes(DRAFT), false, "A never receives B's draft");
      assert.equal(wireA.includes("b-only-9f3a"), false, "A never receives B's draft marker");
      assert.equal(wireA.includes(PARTIAL_NOTE), false, "A never receives B's partial form values");
      // The driving connection's own renames/sends never mutate B's partition.
      assert.equal(clientB.frames.includes(returned), true);
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });
});
