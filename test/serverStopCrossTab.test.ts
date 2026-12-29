import assert from "node:assert/strict";
import {writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStandaloneFixture } from "./support/isolatedServer.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import { messageOf } from "./support/tabNotices.js";
import { delay } from "./support/ticks.js";
import { SMOKE_AGENT, smokeAgentDefinition } from "./support/smokeAgents.js";
import { tabHarness } from "./support/tabHarness.js";

async function sharedServer() {
  const server = await startStandaloneFixture({
    port: 0,
    agents: (_paths, markerPath) => ({
      one: smokeAgentDefinition({ script: SMOKE_AGENT, displayName: "Agent One", env: { SMOKE_MARKER: markerPath } }),
    }),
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

const launch = (client: WsClient, server: Server): Promise<{ chatId: string }> =>
  launchViaConsent(client, server.project.projectId, "one", { acceptGranted: true });

const stopFrames = (client: WsClient, chatId: string, from: number): Frame[] =>
  client.frames.slice(from).filter(frame =>
    typeof frame.t === "string" && frame.t.startsWith("stop/") && frame.chatId === chatId);

const kindOf = (frame: Frame): string | undefined => messageOf(frame).code;

describe("cross-tab stop (48-17, TAB-06)", () => {
  it("a shared running-turn stop is not renewed by another tab's draft, and each tab keeps its own retained text", async function () {
    this.timeout(120_000);
    const server = await sharedServer();
    const DRAFT_B = "b-private-stop-9f3a";
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      const tabA = tabHarness({ client: clientA, projectId: server.project.projectId });
      const tabB = tabHarness({ client: clientB, projectId: server.project.projectId });
      await tabB.launcherTab();
      const root = await launch(clientA, server);
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      await tabB.present(root.chatId, { label: "B presentation" });

      // A live turn with one pending permission: a stop must ask A.
      const sendFrom = clientA.frames.length;
      clientA.send({ command: "chat/send", projectId: server.project.projectId, chatId: root.chatId, text: "please permission" });
      await clientA.waitFor(
        frame => frame.t === "interactions" && frame.chatId === root.chatId
          && (frame.interactions as Array<Record<string, unknown>>).some(card => card.kind === "permission"),
        "A pending permission",
        sendFrom,
      );

      // B's private draft exists before A asks; it must not change A's decision.
      tabB.draft(root.chatId, DRAFT_B);
      await delay(150);

      const askA = clientA.frames.length;
      const askB = clientB.frames.length;
      clientA.send({ command: "chat/stop", projectId: server.project.projectId, chatId: root.chatId });
      const decisionA = await clientA.waitFor(frame => frame.t === "stop/decision" && frame.chatId === root.chatId, "A decision", askA);
      assert.equal(decisionA.status, "confirmation", "the running turn asks for a decision");
      const consequencesA = decisionA.consequences as string[];
      assert.ok(consequencesA.some(line => line.includes("turn is still running")), "A's consequences name the live turn");
      assert.equal(consequencesA.some(line => line.includes("unsent text")), false, "A's own draft is absent");

      // Retained policy: B's draft presence is not a shared consequence.
      clientB.send({ command: "chat/stop", projectId: server.project.projectId, chatId: root.chatId });
      const decisionB = await clientB.waitFor(frame => frame.t === "stop/decision" && frame.chatId === root.chatId, "B decision", askB);
      assert.equal(decisionB.status, "duplicate", "another tab's draft never renews the shared decision");
      const consequencesB = decisionB.consequences as string[];
      assert.ok(consequencesB.some(line => line.includes("unsent text")), "B's own draft is named in B's copy only");
      assert.equal(consequencesB.some(line => line.includes("turn is still running")), true, "shared consequences stay shared");

      // No frame either tab receives carries the other tab's draft text.
      assert.equal(JSON.stringify(clientA.frames).includes(DRAFT_B), false, "A never receives B's draft");
      assert.equal(JSON.stringify(clientB.frames).includes("private-stop"), false, "B receives only its own retained presence");

      const closeA = clientA.frames.length;
      const closeB = clientB.frames.length;
      clientA.send({ command: "chat/close-stop", projectId: server.project.projectId, chatId: root.chatId });
      const stoppedA = await clientA.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "A stopped", closeA);
      const stoppedB = await clientB.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "B stopped", closeB);
      const endedB = await clientB.waitFor(frame => frame.t === "stop/ended" && frame.chatId === root.chatId, "B ended", closeB);
      assert.equal(endedB.chatId, root.chatId);

      // Each tab retained its OWN presence under its own tab id.
      assert.deepEqual(stoppedA.draft, { kind: "absent" }, "A had no draft");
      assert.deepEqual(stoppedB.draft, { kind: "present" }, "B kept its own draft");
      const recordB = stoppedB.recordId;
      assert.ok(typeof recordB === "string" && recordB.length > 0, "B owns a retained-work record");

      // Exactly one attributed stop notice, and never to the stopping tab.
      const noticesB = tabB.notices().filter(frame => kindOf(frame) === "tab.stopped");
      const noticesA = tabA.notices(closeA).filter(frame => kindOf(frame) === "tab.stopped");
      assert.equal(noticesB.length, 1, "the viewing tab receives exactly one stopped notice");
      assert.equal(noticesA.length, 0, "the stopping tab receives no stopped notice");
      assert.match(messageOf(noticesB[0]!).text ?? "", /^Stopped in another tab: .+\.$/);

      // B's record is B's alone.
      const recoverFromA = clientA.frames.length;
      clientA.send({ command: "stop/recover", projectId: server.project.projectId, recordId: recordB });
      await delay(250);
      assert.deepEqual(
        clientA.frames.slice(recoverFromA).filter(frame => typeof frame.t === "string" && frame.t.startsWith("stop/")),
        [],
        "A cannot recover B's record",
      );
      const recoverB = clientB.frames.length;
      clientB.send({ command: "stop/recover", projectId: server.project.projectId, recordId: recordB });
      const recovered = await clientB.waitFor(frame => frame.t === "stop/recovered", "B recovered", recoverB);
      assert.equal(recovered.text, DRAFT_B, "B recovers exactly its own text");
      assert.equal(JSON.stringify(clientA.frames).includes(DRAFT_B), false, "the recovered text never crossed to A");
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });

  it("an idle draft-free tab stops immediately while another tab's draft-bearing decision pends", async function () {
    this.timeout(120_000);
    const server = await sharedServer();
    const DRAFT_B = "b-idle-private-c41d";
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      const tabA = tabHarness({ client: clientA, projectId: server.project.projectId });
      const tabB = tabHarness({ client: clientB, projectId: server.project.projectId });
      await tabB.launcherTab();
      const root = await launch(clientA, server);
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(root.chatId);
      await tabB.present(root.chatId, { label: "B presentation" });

      // B's draft alone creates a pending decision; the chat itself is idle.
      tabB.draft(root.chatId, DRAFT_B);
      await delay(150);
      const askB = clientB.frames.length;
      clientB.send({ command: "chat/stop", projectId: server.project.projectId, chatId: root.chatId });
      const decisionB = await clientB.waitFor(frame => frame.t === "stop/decision" && frame.chatId === root.chatId, "B decision", askB);
      assert.equal(decisionB.status, "confirmation");
      assert.ok((decisionB.consequences as string[]).some(line => line.includes("unsent text")));

      // A has no work of its own: it stops immediately, no confirmation.
      const stopA = clientA.frames.length;
      const stopB = clientB.frames.length;
      clientA.send({ command: "chat/stop", projectId: server.project.projectId, chatId: root.chatId });
      const stoppedA = await clientA.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "A stopped", stopA);
      assert.deepEqual(stoppedA.draft, { kind: "absent" });
      assert.deepEqual(stopFrames(clientA, root.chatId, stopA).filter(frame => frame.t === "stop/decision"), [], "no decision for a work-free tab");

      const stoppedB = await clientB.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "B stopped", stopB);
      await clientB.waitFor(frame => frame.t === "stop/ended" && frame.chatId === root.chatId, "B ended", stopB);
      assert.deepEqual(stoppedB.draft, { kind: "present" }, "B retains its draft privately");
      assert.equal(tabB.notices().filter(frame => kindOf(frame) === "tab.stopped").length, 1, "B is told once");
      assert.equal(tabA.notices().filter(frame => kindOf(frame) === "tab.stopped").length, 0, "A is not told");
      assert.equal(JSON.stringify(clientA.frames).includes(DRAFT_B), false, "A never sees B's draft");
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });

  it("a stale stop, confirm or captured cancel cannot touch a replacement root", async function () {
    this.timeout(150_000);
    const server = await sharedServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      const tabA = tabHarness({ client: clientA, projectId: server.project.projectId });
      const tabB = tabHarness({ client: clientB, projectId: server.project.projectId });
      await tabB.launcherTab();
      const retired = await launch(clientA, server);
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(retired.chatId);
      await tabB.present(retired.chatId, { label: "B presentation" });

      // A live turn supplies the captured cancel identity.
      const turnFrom = clientA.frames.length;
      clientA.send({ command: "chat/send", projectId: server.project.projectId, chatId: retired.chatId, text: "hold" });
      const turn = await clientA.waitFor(
        frame => frame.t === "turn" && frame.chatId === retired.chatId && frame.identity !== undefined && frame.identity !== null,
        "turn identity",
        turnFrom,
      );
      const identity = turn.identity as { generation: number; turnToken: number };

      // Prove the captured identity addresses a live cancel RPC once.
      const cancelFrom = clientA.frames.length;
      clientA.send({
        command: "chat/cancel-turn",
        projectId: server.project.projectId,
        chatId: retired.chatId,
        generation: identity.generation,
        turnToken: identity.turnToken,
      });
      await server.waitForMarker(lines => lines.filter(line => line === "session-cancel").length >= 1, "valid cancel reached the agent");
      await clientA.waitFor(frame => frame.t === "turn" && frame.chatId === retired.chatId, "cancel lifecycle", cancelFrom);

      const stopFrom = clientA.frames.length;
      clientA.send({ command: "chat/stop", projectId: server.project.projectId, chatId: retired.chatId });
      const first = await clientA.waitFor(
        frame => (frame.t === "stop/decision" || frame.t === "stop/stopped") && frame.chatId === retired.chatId,
        "stop answer",
        stopFrom,
      );
      if (first.t === "stop/decision") {
        clientA.send({ command: "chat/close-stop", projectId: server.project.projectId, chatId: retired.chatId });
      }
      await clientA.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === retired.chatId, "retired root stopped", stopFrom);

      // A replacement root now owns the project.
      const replacement = await launch(clientA, server);
      assert.notEqual(replacement.chatId, retired.chatId);
      await server.waitForMarker(lines => lines.filter(line => line === "initialize").length >= 2, "replacement initialized");
      await server.waitForChatReady(replacement.chatId);
      await delay(150);
      const cancelsBefore = (await server.markerLines()).filter(line => line === "session-cancel").length;

      // Replayed frames for the retired chat never re-enter the stop decision.
      const replayFromA = clientA.frames.length;
      const replayFromB = clientB.frames.length;
      clientA.send({ command: "chat/stop", projectId: server.project.projectId, chatId: retired.chatId });
      clientA.send({ command: "chat/close-stop", projectId: server.project.projectId, chatId: retired.chatId });
      clientA.send({
        command: "chat/cancel-turn",
        projectId: server.project.projectId,
        chatId: retired.chatId,
        generation: identity.generation,
        turnToken: identity.turnToken,
      });
      clientA.send({
        command: "chat/cancel-turn",
        projectId: server.project.projectId,
        chatId: replacement.chatId,
        generation: identity.generation,
        turnToken: identity.turnToken,
      });
      clientB.send({ command: "chat/stop", projectId: server.project.projectId, chatId: retired.chatId });
      await delay(400);

      assert.deepEqual(stopFrames(clientA, retired.chatId, replayFromA), [], "no stop frame answers a retired chat");
      assert.deepEqual(
        tabA.notices(replayFromA).filter(frame => kindOf(frame) === "tab.stopped"),
        [],
        "a replay mints no notice",
      );
      assert.deepEqual(
        tabB.notices(replayFromB).filter(frame => kindOf(frame) === "tab.stopped"),
        [],
        "B sees no stale attribution",
      );
      const cancelsAfter = (await server.markerLines()).filter(line => line === "session-cancel").length;
      assert.equal(cancelsAfter, cancelsBefore, "the retired cancel identity issued zero RPC");

      // The replacement root is untouched and still the only live chat.
      assert.deepEqual(server.chats().map(entry => entry.chatId), [replacement.chatId]);
      assert.equal(JSON.stringify(clientA.frames.slice(replayFromA)).includes(replacement.chatId), false, "nothing leaked toward the replacement");
      const sendReplacement = clientA.frames.length;
      clientA.send({ command: "chat/send", projectId: server.project.projectId, chatId: replacement.chatId, text: "replacement-alive" });
      await server.waitForMarker(lines => lines.some(line => line.includes("replacement-alive")), "replacement accepts a prompt");
      await clientA.waitFor(frame => frame.t === "turn" && frame.chatId === replacement.chatId, "replacement turn", sendReplacement);
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });
});
