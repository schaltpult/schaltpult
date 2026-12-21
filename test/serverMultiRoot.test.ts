// 47 (NAV-01): many roots in ONE project. Two live root chats each own their
// own spawned process and stream independently — even when both agents return
// the same raw `smoke-session` id. A same-agent launch while one is in flight is
// refused with a notice and zero additional spawns, and a background
// registration never steals another connection's focus.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { createWaitForMarker, createMarkerReader } from "./support/serverWaits.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { isTabNoticeFrame, messageOf, tabNoticeChatIdOf, tabNoticesIn } from "./support/tabNotices.js";
import { apiCall } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";
import { SMOKE_AGENT } from "./support/smokeAgents.js";

const RAW_SESSION = "smoke-session";


type SelectBody = { projectId: string; canonicalDir: string };

async function multiRootServer(options: { delayInitializeMs?: number } = {}) {
  let projectDir = "";
  let markerPath = "";
  const runtime = await startIsolatedStandalone({
    port: 0,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root, projectDir: makeProjectDir }) => {
      projectDir = await makeProjectDir();
      markerPath = join(root, "smoke-marker.log");
      const env: Record<string, string> = { SMOKE_MARKER: markerPath };
      if (options.delayInitializeMs !== undefined) env.SMOKE_DELAY_INITIALIZE_MS = String(options.delayInitializeMs);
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
    const call = <T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => apiCall<T>(origin, cookie, path, init);
    const selected = await call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: projectDir } });
    const markerLines = createMarkerReader(markerPath);
    const waitForMarker = createWaitForMarker(markerLines, 10_000);
    const chats = () => runtime.server.projects.get(selected.projectId)?.application()?.registry.all() ?? [];
    return { runtime, origin, cookie, projectId: selected.projectId, markerPath, markerLines, waitForMarker, chats, dispose: runtime.dispose };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

/** Launch one agent from this connection, answering its consent card. */
async function launch(client: WsClient, server: Awaited<ReturnType<typeof multiRootServer>>, name: string): Promise<{ chatId: string }> {
  const from = client.frames.length;
  client.send({ command: "welcome/click", projectId: server.projectId, name });
  const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", `${name} consent`, from);
  const acceptedFrom = client.frames.length;
  client.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
  const chat = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", `${name} show-chat`, acceptedFrom);
  return { chatId: chat.chatId as string };
}

const spawnCount = (lines: string[]): number => lines.filter(line => line === "agent-started").length;

describe("multi-root project (47, NAV-01)", () => {
  it("hosts two live roots with independent focus, streams and coincident raw session ids", async function () {
    this.timeout(60_000);
    const server = await multiRootServer();
    const clientA = await connectClient(server.origin, server.cookie);
    const clientB = await connectClient(server.origin, server.cookie);
    try {
      // A starts root one; B (no selection) starts a DIFFERENT agent root two.
      const chatOne = await launch(clientA, server, "one");
      const focusedBefore = clientA.frames.length;
      const chatTwo = await launch(clientB, server, "two");
      assert.notEqual(chatOne.chatId, chatTwo.chatId, "host-minted chat ids are distinct");

      // Background registration does not steal A's focus: A sees no frame of
      // root two at all (no presentation, no op/turn traffic). 48-01: the one
      // deliberate exception is the content-free attributed cross-tab notice.
      await delay(150);
      const noticesA = tabNoticesIn(clientA.frames, focusedBefore);
      assert.equal(noticesA.length, 1, "exactly one other-tab notice");
      assert.equal(messageOf(noticesA[0]!).code, "tab.created");
      assert.equal(tabNoticeChatIdOf(noticesA[0]!), chatTwo.chatId);
      assert.match(messageOf(noticesA[0]!).text ?? "", /^Created in another tab: .+\.$/);
      const contentA = clientA.frames.slice(focusedBefore).filter(frame => !isTabNoticeFrame(frame));
      assert.equal(
        contentA.some(frame => frame.chatId === chatTwo.chatId),
        false,
        "connection B's launch never reaches connection A",
      );
      assert.ok(
        clientA.frames.slice(focusedBefore).every(frame => frame.t !== "view" || frame.view !== "show-chat"),
        "connection A's view never changed",
      );

      await server.waitForMarker(lines => lines.filter(line => line === "initialize").length >= 2, "both agents initialized");
      assert.equal(server.chats().length, 2, "two live chats in one project");

      // Two independent prompts. Both agents answer session/new with the SAME
      // raw id; streams must stay isolated by chatId.
      const fromA = clientA.frames.length;
      const fromB = clientB.frames.length;
      clientA.send({ command: "chat/send", projectId: server.projectId, chatId: chatOne.chatId, text: "corpus:root-one" });
      clientB.send({ command: "chat/send", projectId: server.projectId, chatId: chatTwo.chatId, text: "corpus:root-two" });
      await server.waitForMarker(
        lines => lines.some(line => line.includes("root-one")) && lines.some(line => line.includes("root-two")),
        "both prompts started",
      );
      await clientA.waitFor(frame => JSON.stringify(frame).includes("after tool"), "root one turn", fromA);
      await clientB.waitFor(frame => JSON.stringify(frame).includes("after tool"), "root two turn", fromB);
      await delay(200);

      const sessions = server.chats().map(entry => entry.chat.state().sessionId);
      assert.deepEqual(sessions, [RAW_SESSION, RAW_SESSION], "both raw session ids coincide");
      assert.ok(!sessions.includes(chatOne.chatId) && !sessions.includes(chatTwo.chatId));

      const framesA = clientA.frames.slice(fromA);
      const framesB = clientB.frames.slice(fromB);
      assert.ok(framesA.some(frame => frame.t === "op" && frame.chatId === chatOne.chatId), "A received its root's ops");
      assert.equal(framesA.some(frame => frame.chatId === chatTwo.chatId), false, "A never sees root two's frames");
      assert.ok(framesB.some(frame => frame.t === "op" && frame.chatId === chatTwo.chatId), "B received its root's ops");
      assert.equal(framesB.some(frame => frame.chatId === chatOne.chatId), false, "B never sees root one's frames");
    } finally {
      clientA.ws.terminate();
      clientB.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses a same-agent launch while the first is in flight: notice, zero extra spawns", async function () {
    this.timeout(60_000);
    const server = await multiRootServer({ delayInitializeMs: 1500 });
    const clientA = await connectClient(server.origin, server.cookie);
    const clientB = await connectClient(server.origin, server.cookie);
    try {
      const from = clientA.frames.length;
      clientA.send({ command: "welcome/click", projectId: server.projectId, name: "one" });
      const consent = await clientA.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent", from);
      clientA.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
      // The agent process starts only after the guard is acquired, so this
      // marker proves the launch IS in flight (initialize is still delayed).
      await server.waitForMarker(lines => spawnCount(lines) >= 1, "first agent spawned");

      const noticeFrom = clientB.frames.length;
      clientB.send({ command: "welcome/click", projectId: server.projectId, name: "one" });
      const notice = await clientB.waitFor(frame => frame.t === "notice", "refusal notice", noticeFrom);
      assert.match(String(notice.text), /already starting/);

      await delay(400);
      assert.equal(spawnCount(await server.markerLines()), 1, "the refused launch never spawned a second process");
      assert.equal(server.chats().length, 1, "only one live chat");
    } finally {
      clientA.ws.terminate();
      clientB.ws.terminate();
      await server.dispose();
    }
  });

  it("shutdown retires every root", async function () {
    this.timeout(60_000);
    const server = await multiRootServer();
    const clientA = await connectClient(server.origin, server.cookie);
    const clientB = await connectClient(server.origin, server.cookie);
    try {
      await launch(clientA, server, "one");
      await launch(clientB, server, "two");
      await server.waitForMarker(lines => lines.filter(line => line === "initialize").length >= 2, "both agents initialized");
      assert.equal(server.chats().length, 2);

      const shutdown = await server.runtime.server.shutdown();
      assert.equal(shutdown.confirmed, true, `unconfirmed: ${shutdown.unconfirmed}`);
      assert.equal(shutdown.unconfirmed, 0);
      assert.equal(shutdown.projects, 1);
      assert.deepEqual(shutdown.failures, []);
      assert.ok(shutdown.initiated >= 2, "both live agents were owned");
      assert.equal(server.chats().length, 0, "the registry retired both roots");
    } finally {
      clientA.ws.terminate();
      clientB.ws.terminate();
      await server.dispose();
    }
  });
});
