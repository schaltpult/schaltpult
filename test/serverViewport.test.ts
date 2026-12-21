// 48-12 (TAB-02): the viewport is a per-connection, per-chat fact. One tab's
// scroll position is stored for the NAMED chat, replayed only to that tab on
// re-presentation, and never broadcast — another tab keeps its own anchor.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { createWaitForMarker, waitForChatReady as waitForChatReadyIn, createMarkerReader } from "./support/serverWaits.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";
import { SMOKE_AGENT } from "./support/smokeAgents.js";



type Project = { projectId: string; canonicalDir: string };

async function viewportServer() {
  let markerPath = "";
  let projectDir = "";
  const runtime = await startIsolatedStandalone({
    port: 0,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root, projectDir: makeProjectDir }) => {
      markerPath = join(root, "smoke-marker.log");
      projectDir = await makeProjectDir();
      const env: Record<string, string> = { SMOKE_MARKER: markerPath };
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
    const chats = () => runtime.server.projects.get(project.projectId)?.application()?.registry.all() ?? [];
    const waitForChatReady = (chatId: string): Promise<void> => waitForChatReadyIn(chats, chatId);
    return { runtime, origin, cookie, project, markerLines, waitForMarker, waitForChatReady, dispose: runtime.dispose };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

type Server = Awaited<ReturnType<typeof viewportServer>>;

const launch = (client: WsClient, server: Server, name: string): Promise<{ chatId: string }> =>
  launchViaConsent(client, server.project.projectId, name, { fromPresentedChat: true });

async function activate(client: WsClient, server: Server, chatId: string): Promise<Frame> {
  const from = client.frames.length;
  client.send({ command: "overview/activate", projectId: server.project.projectId, chatId });
  return client.waitFor(
    frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
    `show-chat for ${chatId}`,
    from,
  );
}

const anchorFor = (client: WsClient, server: Server, chatId: string, anchorItemId?: string, pinned = false): void =>
  client.send({
    command: "chat/anchor",
    projectId: server.project.projectId,
    chatId,
    ...(anchorItemId !== undefined ? { anchorItemId } : {}),
    pinned,
  });

describe("per-connection viewport (48-12, TAB-02)", () => {
  it("replays a tab's own anchor on re-presentation and never broadcasts it", async function () {
    this.timeout(120_000);
    const server = await viewportServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);
      clientB = await connectClient(server.origin, server.cookie);
      const r1 = await launch(clientA, server, "one");
      await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
      await server.waitForChatReady(r1.chatId);
      const r2 = await launch(clientA, server, "two");
      await server.waitForChatReady(r2.chatId);

      await activate(clientA, server, r1.chatId);
      await activate(clientB, server, r1.chatId);
      await delay(300); // let B's own presentation frames settle
      const fromB = clientB.frames.length;

      // A's report is stored for R1 and reaches nobody else.
      anchorFor(clientA, server, r1.chatId, "item-3", false);
      await delay(300);
      assert.deepEqual(clientB.frames.slice(fromB).filter(frame => frame.t === "view"), [], "B sees no frame from A's anchor");

      // An identical repeat is inert for both connections.
      const beforeA = clientA.frames.length;
      const beforeB = clientB.frames.length;
      anchorFor(clientA, server, r1.chatId, "item-3", false);
      await delay(300);
      assert.deepEqual(clientA.frames.slice(beforeA), [], "the repeated anchor produces no frame for A");
      assert.deepEqual(clientB.frames.slice(beforeB), [], "the repeated anchor produces no frame for B");

      // Switching away and back re-presents R1 with this tab's saved anchor.
      await activate(clientA, server, r2.chatId);
      const restored = await activate(clientA, server, r1.chatId);
      assert.equal(restored.anchorItemId, "item-3");
      assert.equal(restored.pinned, false);

      // B's own anchor for R1 is independent of A's.
      anchorFor(clientB, server, r1.chatId, "item-9", true);
      await activate(clientB, server, r2.chatId);
      const restoredB = await activate(clientB, server, r1.chatId);
      assert.equal(restoredB.anchorItemId, "item-9");
      assert.equal(restoredB.pinned, true);

      // A's saved value survives B's writes.
      const restoredAgain = await activate(clientA, server, r1.chatId);
      assert.equal(restoredAgain.anchorItemId, "item-3");
      assert.equal(restoredAgain.pinned, false);
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });
});
