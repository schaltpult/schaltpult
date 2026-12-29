import assert from "node:assert/strict";
import {writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStandaloneFixture } from "./support/isolatedServer.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { tabNoticesIn } from "./support/tabNotices.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";
import { SMOKE_AGENT, smokeAgentDefinition } from "./support/smokeAgents.js";
import { tabHarness } from "./support/tabHarness.js";

async function sharedServer(options: { delayNewMs?: number } = {}) {
  const server = await startStandaloneFixture({
    port: 0,
    agents: (_paths, markerPath) => {
      const env: Record<string, string> = { SMOKE_MARKER: markerPath };
      if (options.delayNewMs !== undefined) env.SMOKE_DELAY_NEW_MS = String(options.delayNewMs);
      const agentDefinition = (displayName: string) => smokeAgentDefinition({ script: SMOKE_AGENT, displayName, env });
      return { one: agentDefinition("Agent One"), two: agentDefinition("Agent Two") };
    },
  });
  return {
    runtime: server.runtime,
    origin: server.origin,
    cookie: server.cookie,
    project: server.project,
    markerLines: server.markerLines,
    waitForMarker: server.waitForMarker,
    chats: server.chats,
    waitForChatReady: server.waitForChatReady,
    dispose: server.dispose,
  };
}

type Server = Awaited<ReturnType<typeof sharedServer>>;

const launch = (client: WsClient, server: Server, name: string): Promise<{ chatId: string }> =>
  launchViaConsent(client, server.project.projectId, name, { fromPresentedChat: true });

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
      const tabA = tabHarness({ client: clientA, projectId: server.project.projectId });
      const tabB = tabHarness({ client: clientB, projectId: server.project.projectId });
      await tabB.launcherTab();
      const root = await launch(clientA, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);

      // B presents the same root through the one presentation primitive.
      const presentFrom = clientB.frames.length;
      await tabB.present(root.chatId, { label: "B presentation" });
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
      const cardA = tabA.cardOf(root.chatId, fromA);
      const cardB = tabB.cardOf(root.chatId, fromB);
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
      const tabB = tabHarness({ client: clientB, projectId: server.project.projectId });
      await tabB.launcherTab();
      const root = await launch(clientA, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      await clientB.waitFor(
        frame => frame.t === "overview" && tabB.overviewCards(frame).some(card => card.chatId === root.chatId),
        "B sees the created root",
      );

      const fromA = clientA.frames.length;
      const fromB = clientB.frames.length;
      clientA.send({ command: "chat/send", projectId: server.project.projectId, chatId: root.chatId, text: "first send" });

      const creating = (frame: Frame): boolean =>
        frame.t === "overview" && tabB.overviewCards(frame).some(card => card.chatId === root.chatId && card.primary === "creating-session");
      const [creatingA, creatingB] = await Promise.all([
        clientA.waitFor(creating, "A creating-session", fromA),
        clientB.waitFor(creating, "B creating-session", fromB),
      ]);
      for (const frame of [creatingA, creatingB]) {
        const card = tabB.overviewCards(frame).find(candidate => candidate.chatId === root.chatId)!;
        assert.equal(card.primary, "creating-session", "the shared first-send fact reaches every tab");
        assert.equal(card.detail, "Preparing the first message");
      }

      // B's launcher view and focus stay put, and no cross-tab notice is minted for a send.
      const afterB = clientB.frames.slice(fromB);
      assert.deepEqual(afterB.filter(frame => frame.t === "view"), [], "no presentation change in this tab");
      assert.deepEqual(tabNoticesIn(afterB), [], "a first send is not other-tab news");
      assert.deepEqual(tabB.latestOverview(fromB)!.snapshot.selection, { t: "none" }, "selection unchanged");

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
      const tabA = tabHarness({ client: clientA, projectId: server.project.projectId });
      const tabB = tabHarness({ client: clientB, projectId: server.project.projectId });
      await tabB.launcherTab();
      const root = await launch(clientA, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      const presentFrom = clientB.frames.length;
      await tabB.present(root.chatId, { label: "B presentation" });

      // TAB-02 encoding edge: combining mark, ZWJ emoji, astral-plane letter —
      // the exact JS string, never normalized.
      const DRAFT = `b-only-9f3a e\u0301 \u{1F469}\u{1F3FD}\u200D\u{1F4BB} \u{1D518}`;
      const PARTIAL_NOTE = "b-partial-7c1e";
      clientB.send({ command: "chat/draft", projectId: server.project.projectId, chatId: root.chatId, text: DRAFT });
      await delay(100);

      // A's rename and first send are shared news; B's private input is not.
      tabA.rename(root.chatId, "Shared plan");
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
        frame => frame.t === "overview" && tabB.overviewCards(frame).some(candidate => candidate.chatId === other.chatId),
        "B sees the second root",
      );

      const awayFrom = clientB.frames.length;
      tabB.activate(other.chatId);
      await clientB.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === other.chatId,
        "B switch away",
        awayFrom,
      );

      const backFrom = clientB.frames.length;
      tabB.activate(root.chatId);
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
