// 48-13 (READ-01/READ-02): the browser read acknowledgment over the wire.
// Presentation is not an operation: an append marks a root unseen for every
// connection, only an authorized revision-scoped roots/ack clears this
// connection's state, and a late ack never clears newer content.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { waitForChatReady as waitForChatReadyIn, createMarkerReader } from "./support/serverWaits.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { selectProjectId } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";
import { SMOKE_AGENT } from "./support/smokeAgents.js";


type Card = { chatId: string; unread: boolean };
type Overview = { snapshot: { cards: Card[] } };
type Unseen = { chatId: string; firstUnseen: { itemId: string; revision: number } | null };


async function ackServer() {
  let projectDir = "";
  let otherDir = "";
  let markerPath = "";
  const runtime = await startIsolatedStandalone({
    port: 0,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root, projectDir: makeProjectDir }) => {
      projectDir = await makeProjectDir("project-");
      otherDir = await makeProjectDir("other-");
      markerPath = join(root, "smoke-marker.log");
      const agentDefinition = { command: process.execPath, args: [SMOKE_AGENT], displayName: "Agent One", env: { SMOKE_MARKER: markerPath } };
      await writeFile(join(root, "agents.json"), JSON.stringify({ one: agentDefinition }));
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
    const select = (directory: string): Promise<string> => selectProjectId(origin, cookie, directory);
    const projectId = await select(projectDir);
    const otherProjectId = await select(otherDir);
    const markerLines = createMarkerReader(markerPath);
    const waitForMarker = async (predicate: (lines: string[]) => boolean, label: string, timeoutMs = 10_000): Promise<void> => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (predicate(await markerLines())) return;
        await delay(25);
      }
      throw new Error(`timed out waiting for ${label}`);
    };
    const chats = () => runtime.server.projects.get(projectId)?.application()?.registry.all() ?? [];
    const waitForChatReady = (chatId: string): Promise<void> => waitForChatReadyIn(chats, chatId);
    return { origin, cookie, projectId, otherProjectId, markerLines, waitForMarker, waitForChatReady, dispose: runtime.dispose };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

async function launch(client: WsClient, server: Awaited<ReturnType<typeof ackServer>>): Promise<{ chatId: string }> {
  const from = client.frames.length;
  client.send({ command: "welcome/click", projectId: server.projectId, name: "one" });
  const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent", from);
  const acceptedFrom = client.frames.length;
  client.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
  const chat = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "show-chat", acceptedFrom);
  await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
  const chatId = chat.chatId as string;
  await server.waitForChatReady(chatId);
  return { chatId };
}

function activate(client: WsClient, projectId: string, chatId: string): void {
  client.send({ command: "overview/activate", projectId, chatId });
}

const isOverview = (frame: Frame): frame is Frame & Overview => frame.t === "overview";
const isUnseen = (frame: Frame): frame is Frame & Unseen => frame.t === "unseen";
const cardOf = (frame: Frame & Overview, chatId: string): Card | undefined =>
  frame.snapshot.cards.find(card => card.chatId === chatId);

const unreadOf = (client: WsClient, chatId: string, from = 0): boolean => {
  const frames = client.frames.slice(from).filter(isOverview);
  const last = frames.at(-1);
  return last !== undefined && cardOf(last, chatId)?.unread === true;
};

const appendRevisions = (client: WsClient, chatId: string, from: number): Array<{ rev: number; id: string }> =>
  client.frames.slice(from).flatMap(frame => {
    if (frame.t !== "op" || frame.chatId !== chatId) return [];
    const op = frame.op as { kind?: string; item?: { id?: unknown } } | undefined;
    return op?.kind === "append" && typeof op.item?.id === "string" && typeof frame.rev === "number"
      ? [{ rev: frame.rev, id: op.item.id }]
      : [];
  });

/** Start a case from a clean read state: ack everything recorded so far. */
async function clearUnread(client: WsClient, server: Awaited<ReturnType<typeof ackServer>>, chatId: string): Promise<void> {
  const revisions = appendRevisions(client, chatId, 0).map(entry => entry.rev);
  const revision = Math.max(0, ...revisions);
  const from = client.frames.length;
  client.send({ command: "roots/ack", projectId: server.projectId, chatId, revision });
  await client.waitFor(frame => isUnseen(frame) && (frame as Unseen).firstUnseen === null, "clean read state", from);
  await client.waitFor(frame => isOverview(frame) && cardOf(frame, chatId)?.unread === false, "clean unread card", from);
}

async function prompt(client: WsClient, server: Awaited<ReturnType<typeof ackServer>>, chatId: string, text: string,
  /** `interactions` for a prompt whose turn stays open on an unanswered request. */
  settled: "idle" | "interactions" = "idle"): Promise<void> {
  const from = client.frames.length;
  const started = (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length;
  client.send({ command: "chat/send", projectId: server.projectId, chatId, text });
  await server.waitForMarker(lines => lines.filter(line => line.startsWith("prompt-start:")).length > started, `prompt ${text}`);
  // The settled turn projection AFTER running is the settled signal for every
  // prompt branch (the smoke agent's corpus/bulk branches return before their
  // done marker). Session setup posts idle projections before the turn starts.
  const isTurn = (frame: Frame, phase: string): boolean => frame.t === "turn" && frame.chatId === chatId && frame.phase === phase;
  await client.waitFor(frame => isTurn(frame, "running"), `turn running ${text}`, from, 20_000);
  const running = client.frames.findIndex((frame, index) => index >= from && isTurn(frame, "running"));
  await client.waitFor(
    frame => settled === "idle" ? isTurn(frame, "idle") : frame.t === "interactions" && frame.chatId === chatId,
    `turn settled ${text}`, running + 1, 20_000);
  await delay(100);
}

describe("server read acknowledgment (48-13, READ-01/READ-02)", () => {
  it("records unseen on every append for every connection and clears only the acking tab at its revision", async function () {
    this.timeout(60_000);
    const server = await ackServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      const root = await launch(clientA, server);
      const bShowFrom = clientB.frames.length;
      activate(clientB, server.projectId, root.chatId);
      await clientB.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId, "B shows the root", bShowFrom);
      await clearUnread(clientA, server, root.chatId);

      const fromA = clientA.frames.length;
      const fromB = clientB.frames.length;
      await prompt(clientA, server, root.chatId, "corpus:ack-clear");

      assert.equal(unreadOf(clientA, root.chatId, fromA), true, "the appending tab's card is unread");
      assert.equal(unreadOf(clientB, root.chatId, fromB), true, "the covered tab's card is unread");
      const unseen = await clientA.waitFor(isUnseen, "A unseen frame", fromA) as Frame & Unseen;
      assert.equal(unseen.chatId, root.chatId);
      assert.ok(unseen.firstUnseen !== null && unseen.firstUnseen.revision > 0);

      const appends = appendRevisions(clientA, root.chatId, fromA);
      assert.ok(appends.length > 1, "the turn appended several items");
      const latest = Math.max(...appends.map(entry => entry.rev));
      const bBeforeAck = clientB.frames.length;
      const aAckFrom = clientA.frames.length;

      clientA.send({ command: "roots/ack", projectId: server.projectId, chatId: root.chatId, revision: latest });
      await clientA.waitFor(frame => isUnseen(frame) && (frame as Unseen).firstUnseen === null, "A unseen cleared", aAckFrom);
      await clientA.waitFor(frame => isOverview(frame) && cardOf(frame, root.chatId)?.unread === false, "A card cleared", aAckFrom);

      await delay(250);
      assert.deepEqual(clientB.frames.slice(bBeforeAck), [], "A's ack produces no frame for the other connection");
      assert.equal(unreadOf(clientB, root.chatId, fromB), true, "B's card and read state are unchanged");
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });

  it("a late ack clears only up to its revision and leaves the next append as first unseen", async function () {
    this.timeout(60_000);
    const server = await ackServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      const root = await launch(client, server);
      const firstFrom = client.frames.length;
      await prompt(client, server, root.chatId, "corpus:first");
      const firstAppends = appendRevisions(client, root.chatId, firstFrom);
      assert.ok(firstAppends.length > 1);
      const heldRevision = Math.max(...firstAppends.map(entry => entry.rev));

      const secondFrom = client.frames.length;
      await prompt(client, server, root.chatId, "corpus:second");
      const newer = appendRevisions(client, root.chatId, secondFrom)
        .filter(entry => entry.rev > heldRevision)
        .sort((left, right) => left.rev - right.rev);
      assert.ok(newer.length >= 3, "three newer appends exist after the held revision");
      const firstNewer = newer[0];

      const ackFrom = client.frames.length;
      client.send({ command: "roots/ack", projectId: server.projectId, chatId: root.chatId, revision: heldRevision });
      const unseen = await client.waitFor(isUnseen, "late ack unseen frame", ackFrom) as Frame & Unseen;
      assert.deepEqual(
        unseen.firstUnseen,
        { itemId: firstNewer.id, revision: firstNewer.rev },
        "the marker moves to the first append after the acked revision",
      );
      assert.equal(unreadOf(client, root.chatId), true, "the card stays unread");
      const markers = client.frames.slice(ackFrom).filter(isUnseen).map(frame => (frame as Unseen).firstUnseen);
      assert.ok(
        markers.every(marker => marker === null || marker.revision > heldRevision),
        "the ack never claims a marker at or before the held revision",
      );
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("presentation and reload are not reads: show-chat carries the marker and unread survives", async function () {
    this.timeout(60_000);
    const server = await ackServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      const root = await launch(client, server);
      await clearUnread(client, server, root.chatId);
      const turnFrom = client.frames.length;
      await prompt(client, server, root.chatId, "corpus:present");
      const unseen = client.frames.slice(turnFrom).filter(isUnseen).at(-1) as (Frame & Unseen) | undefined;
      assert.ok(unseen?.firstUnseen !== null && unseen?.firstUnseen !== undefined, "the turn recorded an unseen marker");
      const marker = unseen.firstUnseen;

      const activateFrom = client.frames.length;
      activate(client, server.projectId, root.chatId);
      const view = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId, "re-presentation", activateFrom);
      assert.equal(view.showUnseenMarker, true, "show-chat carries showUnseenMarker");
      const snapshot = await client.waitFor(frame => frame.t === "snapshot" && frame.chatId === root.chatId, "presentation snapshot", activateFrom);
      assert.equal(snapshot.firstUnseenItemId, marker.itemId, "the snapshot carries this connection's first-unseen item");
      assert.equal(unreadOf(client, root.chatId), true, "presentation leaves the card unread");

      const restoreFrom = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.projectId, restoreChatId: root.chatId });
      const restored = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId, "restore", restoreFrom);
      assert.equal(restored.showUnseenMarker, true);
      const restoredSnapshot = await client.waitFor(frame => frame.t === "snapshot" && frame.chatId === root.chatId, "restore snapshot", restoreFrom);
      assert.equal(restoredSnapshot.firstUnseenItemId, marker.itemId);
      assert.equal(unreadOf(client, root.chatId), true, "reload leaves the card unread");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses an ack the connection may not make, without touching read state", async function () {
    this.timeout(60_000);
    const server = await ackServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      const root = await launch(clientA, server);
      // B binds the project (roots facts) without presenting anything; a
      // readiness would auto-present the latest live chat.
      const bindFrom = clientB.frames.length;
      clientB.send({ command: "diagnostics/read", projectId: server.projectId });
      await clientB.waitFor(frame => isOverview(frame) && cardOf(frame, root.chatId) !== undefined, "B roots snapshot", bindFrom);
      const turnFrom = clientA.frames.length;
      await prompt(clientA, server, root.chatId, "corpus:refuse");
      const appends = appendRevisions(clientA, root.chatId, 0);
      const latest = Math.max(...appends.map(entry => entry.rev));

      const fromA = clientA.frames.length;
      const fromB = clientB.frames.length;
      // A connection that never presented the root.
      clientB.send({ command: "roots/ack", projectId: server.projectId, chatId: root.chatId, revision: latest });
      // An ack beyond the live revision, a bad revision, an unexpected key, an
      // unknown chat and another project — all refused by authority.
      clientA.send({ command: "roots/ack", projectId: server.projectId, chatId: root.chatId, revision: latest + 1000 });
      clientA.send({ command: "roots/ack", projectId: server.projectId, chatId: root.chatId, revision: -1 });
      clientA.send({ command: "roots/ack", projectId: server.projectId, chatId: root.chatId, revision: 1.5 });
      clientA.send({ command: "roots/ack", projectId: server.projectId, chatId: root.chatId, revision: latest, extra: true });
      clientA.send({ command: "roots/ack", projectId: server.projectId, chatId: "not-live", revision: latest });
      clientA.send({ command: "roots/ack", projectId: server.otherProjectId, chatId: root.chatId, revision: latest });

      await delay(300);
      assert.deepEqual(clientA.frames.slice(fromA).filter(isUnseen), [], "no refused ack reaches the wire");
      assert.deepEqual(clientB.frames.slice(fromB).filter(isUnseen), [], "the other connection receives no unseen frame");
      assert.equal(unreadOf(clientA, root.chatId), true, "A's card stays unread");
      assert.equal(unreadOf(clientB, root.chatId), true, "B's card stays unread");

      // The valid ack from the presenting connection is the only one accepted.
      const acceptedFrom = clientA.frames.length;
      clientA.send({ command: "roots/ack", projectId: server.projectId, chatId: root.chatId, revision: latest });
      await clientA.waitFor(frame => isUnseen(frame), "accepted ack", acceptedFrom);
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });

  it("child activity never creates a root unseen entry and an ack never mutates child state", async function () {
    this.timeout(60_000);
    const server = await ackServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      const root = await launch(client, server);
      const turnFrom = client.frames.length;
      await prompt(client, server, root.chatId, "child-permission", "interactions");
      const unseenFrames = client.frames.slice(turnFrom).filter(isUnseen) as Array<Frame & Unseen>;
      assert.ok(unseenFrames.every(frame => frame.chatId === root.chatId), "unseen frames name only the root");
      assert.equal(client.frames.slice(turnFrom).some(frame => frame.chatId === "smoke-child"), false, "no child read frames");

      const appends = appendRevisions(client, root.chatId, turnFrom);
      const latest = Math.max(...appends.map(entry => entry.rev));
      const ackFrom = client.frames.length;
      client.send({ command: "roots/ack", projectId: server.projectId, chatId: root.chatId, revision: latest });
      await client.waitFor(frame => isUnseen(frame), "root ack", ackFrom);
      assert.equal(
        client.frames.slice(ackFrom).some(frame => frame.chatId === "smoke-child"),
        false,
        "an ack performs no child read-state mutation",
      );
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("coalesces the high-frequency aggregate seams into few root publishes", async function () {
    this.timeout(60_000);
    const server = await ackServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      const root = await launch(client, server);
      const burstFrom = client.frames.length;
      await prompt(client, server, root.chatId, "bulk:");
      const ops = client.frames.slice(burstFrom).filter(frame => frame.t === "op" && frame.chatId === root.chatId);
      const overviews = client.frames.slice(burstFrom).filter(isOverview);
      assert.ok(ops.length >= 100, `the burst appended ${ops.length} items`);
      assert.ok(
        overviews.length * 10 <= ops.length,
        `publishes are coalesced: ${overviews.length} overview frames for ${ops.length} appends`,
      );
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });
});
