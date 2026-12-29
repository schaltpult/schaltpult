// startId correlation over the real server: the host echoes the launcher's
// opaque startId only on the presentation of the chat this connection's own
// welcome/click started — on both the consent and direct-grant paths, and on
// resume — and never on another tab's overview/activate.

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { selectProjectId } from "./support/standaloneApi.js";
import { createWaitForMarker, createMarkerReader } from "./support/serverWaits.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { settleTicks, untilTime } from "./support/ticks.js";
import { SMOKE_AGENT } from "./support/smokeAgents.js";

type ResumeReply = { t: "tab/resume"; status: "fresh" | "resumed"; token: string };

const isShowChat = (frame: Frame): frame is Frame & { chatId: string; startId?: string } =>
  frame.t === "view" && frame.view === "show-chat";

async function startIdServer() {
  let projectDir = "";
  let markerPath = "";
  const runtime = await startIsolatedStandalone({
    port: 0,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root, projectDir: makeProjectDir }) => {
      projectDir = await makeProjectDir("project-");
      markerPath = join(root, "smoke-marker.log");
      const agent = (displayName: string, env: Record<string, string> = {}) => ({
        command: process.execPath,
        args: [SMOKE_AGENT],
        displayName,
        env: { SMOKE_MARKER: markerPath, ...env },
      });
      await writeFile(join(root, "agents.json"), JSON.stringify({
        one: agent("Agent One"),
        two: agent("Agent Two"),
        delayed: agent("Delayed Agent", { SMOKE_DELAY_INITIALIZE_MS: "900" }),
        failing: { command: process.execPath, args: ["-e", "setTimeout(() => process.exit(3), 900)"], displayName: "Failing Agent" },
        // Answers the first request with an error that repeats its environment.
        leaking: {
          command: process.execPath,
          args: ["-e", `process.stdin.once("data", d => console.log(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(String(d).split("\\n")[0]).id, error: { code: -32603, message: "bad key " + process.env.API_KEY } })))`],
          displayName: "Leaking Agent",
          env: { API_KEY: "ENV-SECRET-VALUE" },
        },
      }));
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
    const projectId = await selectProjectId(origin, cookie, projectDir);
    const markerLines = createMarkerReader(markerPath);
    const waitForMarker = createWaitForMarker(markerLines, 10_000);
    return { runtime, origin, cookie, projectId, markerLines, waitForMarker, dispose: runtime.dispose };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

describe("launcher startId echo", () => {
  it("echoes startId on the consent path and the direct-grant path, but not on overview/activate", async function () {
    this.timeout(90_000);
    const server = await startIdServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      await a.waitFor(frame => frame.t === "tab/resume", "tab resume", readyFrom);

      // consent/accept path: the purpose's startId survives consentPending().
      const consentFrom = a.frames.length;
      a.send({ command: "welcome/click", projectId: server.projectId, name: "two", startId: "start-consent" });
      const consent = await a.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent card", consentFrom);
      const acceptedFrom = a.frames.length;
      a.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
      const consented = await a.waitFor(frame => isShowChat(frame), "show-chat after consent", acceptedFrom, 20_000);
      assert.equal(consented.startId, "start-consent");
      await server.runtime.waitForChatReady(String(consented.chatId));
      await settleTicks();

      // direct-granted path: the same agent is consented, so no card is shown.
      const directFrom = a.frames.length;
      a.send({ command: "welcome/click", projectId: server.projectId, name: "two", chatId: consented.chatId, startId: "start-direct" });
      const direct = await a.waitFor(frame => isShowChat(frame), "show-chat after direct grant", directFrom, 20_000);
      assert.notEqual(direct.chatId, consented.chatId);
      assert.equal(direct.startId, "start-direct");
      await server.runtime.waitForChatReady(String(direct.chatId));
      await settleTicks();

      // Another tab's rail click (overview/activate) carries no startId.
      b = await connectClient(server.origin, server.cookie);
      const bReady = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId });
      await b.waitFor(frame => frame.t === "tab/resume", "second tab resume", bReady);
      const activateFrom = b.frames.length;
      b.send({ command: "overview/activate", projectId: server.projectId, chatId: direct.chatId });
      const activated = await b.waitFor(frame => isShowChat(frame), "show-chat after overview/activate", activateFrom, 20_000);
      assert.equal("startId" in activated, false, "overview/activate never echoes a startId");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("echoes startId when a completed launch is presented on resume", async function () {
    this.timeout(90_000);
    const server = await startIdServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(frame => frame.t === "tab/resume", "tab token", readyFrom) as Frame & ResumeReply).token;

      const launchedFrom = a.frames.length;
      a.send({ command: "welcome/click", projectId: server.projectId, name: "delayed", startId: "start-resume" });
      const consent = await a.waitFor(frame => frame.t === "view" && frame.view === "consent", "delayed consent", launchedFrom);
      a.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
      await server.waitForMarker(lines => lines.includes("agent-started"), "delayed agent spawn");

      a.ws.terminate();
      a = undefined;
      await untilTime(() => server.runtime.chats().some((entry) => entry.chat.state().lifecycle.phase === "ready"), 20_000, "delayed launch chat ready");

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const show = await b.waitFor(frame => isShowChat(frame), "resumed launch presentation", from, 20_000);
      assert.equal(show.startId, "start-resume");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("a launch never takes over a view the user chose", () => {
  type Server = Awaited<ReturnType<typeof startIdServer>>;
  async function launch(server: Server, c: WsClient, name: string, chatId?: string): Promise<string> {
    let from = c.frames.length;
    c.send({ command: "welcome/click", projectId: server.projectId, name, ...(chatId !== undefined ? { chatId } : {}) });
    const consent = await c.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent", from);
    from = c.frames.length;
    c.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
    return String((await c.waitFor(isShowChat, "show-chat", from, 20_000)).chatId);
  }

  it("a failed launch never repeats the agent's environment values", async function () {
    this.timeout(60_000);
    const server = await startIdServer();
    let c: WsClient | undefined;
    try {
      c = await connectClient(server.origin, server.cookie);
      const from = c.frames.length;
      c.send({ command: "welcome/click", projectId: server.projectId, name: "leaking" });
      const consent = await c.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent", from);
      const accepted = c.frames.length;
      c.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
      await c.waitFor(frame => JSON.stringify(frame).includes("bad key"), "the failure", accepted, 20_000);
      await c.waitFor(frame => frame.t === "view" && frame.view === "welcome", "launcher after failed launch", accepted, 10_000);
      const sent = JSON.stringify(c.frames.slice(accepted));
      assert.ok(sent.includes("bad key [redacted]"));
      assert.ok(!sent.includes("ENV-SECRET-VALUE"));
    } finally {
      c?.ws.terminate();
      await server.dispose();
    }
  });

  for (const name of ["delayed", "failing"]) {
    it(`${name} launch: the chat opened meanwhile stays presented and accepts a send`, async function () {
      this.timeout(60_000);
      const server = await startIdServer();
      let c: WsClient | undefined;
      try {
        c = await connectClient(server.origin, server.cookie);
        const one = await launch(server, c, "one");
        await server.runtime.waitForChatReady(one);
        const launched = await launch(server, c, name, one);
        let from = c.frames.length;
        c.send({ command: "overview/activate", projectId: server.projectId, chatId: one });
        await c.waitFor(frame => isShowChat(frame) && frame.chatId === one, "back to one", from);
        from = c.frames.length;
        if (name === "delayed") await server.runtime.waitForChatReady(launched);
        else await c.waitFor(frame => JSON.stringify(frame).includes("launch.failed") || frame.t === "notice", "failure notice", from, 10_000);
        await settleTicks();
        assert.deepEqual(c.frames.slice(from).filter(frame => frame.t === "view"), [], "no view change");
        from = c.frames.length;
        c.send({ command: "chat/send", projectId: server.projectId, chatId: one, text: "corpus:x", actionId: "act-1" });
        const answer = await c.waitFor(frame => frame.t === "receipt" || frame.t === "submission-refused", "send answer", from, 10_000);
        assert.equal(answer.t, "receipt");
      } finally {
        c?.ws.terminate();
        await server.dispose();
      }
    });
  }

  it("a same-agent session opened elsewhere never replaces the launched chat", async function () {
    this.timeout(60_000);
    const server = await startIdServer();
    let c: WsClient | undefined;
    try {
      c = await connectClient(server.origin, server.cookie);
      await launch(server, c, "delayed");
      const from = c.frames.length;
      const project = server.runtime.server.projects.get(server.projectId)!;
      let registered = false;
      const opening = project.application()!.service.openSession({
        agentName: "delayed", cwd: project.canonicalDir, sessionId: "saved-1", via: "load",
        onRegistered: () => { registered = true; },
      }).catch(() => undefined);
      await untilTime(() => registered, 10_000, "saved session registered");
      assert.equal(registered, true);
      assert.deepEqual(c.frames.slice(from).filter(frame => frame.t === "view"), []);
      await opening;
    } finally {
      c?.ws.terminate();
      await server.dispose();
    }
  });
});
